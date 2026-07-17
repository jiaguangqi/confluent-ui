import { IconDotsVertical, IconDownload, IconEdit, IconExternalLink, IconEye, IconFileImport, IconPlus, IconPower, IconRefresh, IconRouter, IconSearch, IconServer, IconTrash, IconUsersGroup, IconWifi } from "@tabler/icons-react";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { apiRequest, ApiError } from "../platform/api";
import { NodePlanModal } from "../platform/NodePlanModal";
import type { NodeGroupRecord, OperationPlan, Workflow } from "../platform/types";
import { Button, EmptyState, ErrorState, Field, Loading, Modal, Status } from "../platform/ui";
import { v2Request } from "./api";
import { useV2Resource } from "./hooks";
import { NodeImportModal } from "./NodeImportModal";
import { downloadCsv, nodeImportTemplateCsv } from "./nodeImport";
import type { NodeRuntimeStatus, PxeRootCredentialStatus, ResourceGroup, ResourceNode, ResourceRole } from "./types";

type Props = { csrfToken: string; go: (page: string) => void; notify: (tone: "success" | "error" | "info", message: string) => void; initialSearch?: string };
type NodeOperationAction = "power_on" | "power_off" | "power_reset" | "boot_pxe" | "boot_disk" | "reinstall_prepare" | "reinstall";

const nodeOperationOptions: Array<{ value: NodeOperationAction; label: string }> = [
  { value: "power_on", label: "开机" },
  { value: "power_off", label: "关机" },
  { value: "power_reset", label: "重启" },
  { value: "boot_pxe", label: "设置 PXE 启动并重启" },
  { value: "boot_disk", label: "恢复本地磁盘启动" },
  { value: "reinstall_prepare", label: "准备 PXE 重装（手动启动）" },
  { value: "reinstall", label: "BMC 自动重装系统" }
];

function isReinstallAction(action: string | undefined) {
  return action === "reinstall" || action === "reinstall_prepare";
}

function RuntimeSignal({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  const reachable = value === "on" || value === "reachable";
  const unavailable = value === "off" || value === "unreachable";
  const text = value === "on" ? "开机" : value === "off" ? "关机" : value === "reachable" ? "可通" : value === "unreachable" ? "不通" : value === "unconfigured" ? "未配置" : "待探测";
  const description = `${label}：${text}`;
  return <span className={`v2-runtime-signal ${reachable ? "is-ok" : unavailable ? "is-down" : "is-unknown"}`} role="img" aria-label={description} title={description}>{icon}</span>;
}

function runtimeText(value: string | undefined) {
  return value === "on" ? "开机" : value === "off" ? "关机" : value === "reachable" ? "可通" : value === "unreachable" ? "不通" : value === "unconfigured" ? "未配置" : "待探测";
}

function formatCheckedAt(value: string | undefined) {
  if (!value) return "尚未检查";
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(value));
}

function RowActionMenu({ menu, node, close, openNodeOperation, openBmc, go }: {
  menu: { nodeId: string; top: number; left: number };
  node: ResourceNode;
  close: () => void;
  openNodeOperation: (node: ResourceNode, action: NodeOperationAction) => void;
  openBmc: (node: ResourceNode) => void;
  go: (page: string) => void;
}) {
  return createPortal(<div className="v2-row-menu-portal" role="menu" style={{ top: menu.top, left: menu.left }} onClick={(event) => event.stopPropagation()}>
    <button role="menuitem" onClick={() => { close(); openNodeOperation(node, "power_reset"); }}>重启节点</button>
    <button role="menuitem" onClick={() => { close(); openNodeOperation(node, "boot_pxe"); }}>PXE 启动</button>
    <button role="menuitem" onClick={() => { close(); openNodeOperation(node, "boot_disk"); }}>本地盘启动</button>
    <button role="menuitem" onClick={() => { close(); openNodeOperation(node, node.bmcReady ? "reinstall" : "reinstall_prepare"); }}>重装系统</button>
    <button role="menuitem" disabled={!node.bmcAddress} title={node.bmcAddress ? "在新窗口打开服务器 BMC" : "尚未配置 BMC/IPMI 地址"} onClick={() => { close(); openBmc(node); }}><IconExternalLink size={14} />打开 BMC</button>
    <button role="menuitem" onClick={() => { close(); go("operations"); }}>进入批量运维</button>
  </div>, document.body);
}

export function ResourcePage({ csrfToken, go, notify, initialSearch = "" }: Props) {
  const [tab, setTab] = useState<"nodes" | "groups" | "roles">("nodes");
  const [query, setQuery] = useState(initialSearch);
  const [syncing, setSyncing] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<ResourceNode | ResourceGroup | ResourceRole | null>(null);
  const [nodeEdit, setNodeEdit] = useState<ResourceNode | null>(null);
  const [groupEdit, setGroupEdit] = useState<ResourceGroup | null>(null);
  const [groupOpen, setGroupOpen] = useState(false);
  const [roleEdit, setRoleEdit] = useState<ResourceRole | null>(null);
  const [roleOpen, setRoleOpen] = useState(false);
  const [rowMenu, setRowMenu] = useState<{ nodeId: string; top: number; left: number } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [nodeCreateOpen, setNodeCreateOpen] = useState(false);
  const [nodeCreateLoading, setNodeCreateLoading] = useState(false);
  const [nodeCreateWorkflows, setNodeCreateWorkflows] = useState<Workflow[]>([]);
  const [nodeCreateGroups, setNodeCreateGroups] = useState<NodeGroupRecord[]>([]);
  const [nodeCreateConflicts, setNodeCreateConflicts] = useState<string[]>([]);
  const [nodeOperation, setNodeOperation] = useState<{ node: ResourceNode; action: NodeOperationAction } | null>(null);
  const [operationProfile, setOperationProfile] = useState("");
  const [operationPlan, setOperationPlan] = useState<OperationPlan | null>(null);
  const [operationConfirm, setOperationConfirm] = useState("");
  const [operationBusy, setOperationBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ type: "group" | "role"; id: string; name: string } | null>(null);
  const nodes = useV2Resource<ResourceNode[]>("/api/v2/resources/nodes");
  const groups = useV2Resource<ResourceGroup[]>("/api/v2/resources/groups");
  const roles = useV2Resource<ResourceRole[]>("/api/v2/resources/roles");
  const runtime = useV2Resource<NodeRuntimeStatus[]>("/api/v2/resources/node-status");
  const pxeRootCredential = useV2Resource<PxeRootCredentialStatus>("/api/v2/service-configs/confluent/pxe-root-credential");
  const runtimeByNode = useMemo(() => new Map((Array.isArray(runtime.data) ? runtime.data : []).map((status) => [status.nodeId, status])), [runtime.data]);
  const filteredNodes = useMemo(() => (nodes.data || []).filter((node) => [node.name, node.purpose, node.plannedIp, node.pxeMac, node.bmcAddress, node.groups.join(",")].join(" ").toLowerCase().includes(query.toLowerCase())), [nodes.data, query]);
  const filteredGroups = useMemo(() => (groups.data || []).filter((group) => [group.name, group.description, group.members.join(",")].join(" ").toLowerCase().includes(query.toLowerCase())), [groups.data, query]);
  const filteredRoles = useMemo(() => (roles.data || []).filter((role) => [role.name, role.slug, role.description].join(" ").toLowerCase().includes(query.toLowerCase())), [roles.data, query]);
  useEffect(() => { setQuery(initialSearch); }, [initialSearch]);
  useEffect(() => {
    if (!rowMenu) return;
    const close = () => setRowMenu(null);
    const keydown = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("click", close); window.addEventListener("scroll", close, true); window.addEventListener("resize", close); window.addEventListener("keydown", keydown);
    return () => { window.removeEventListener("click", close); window.removeEventListener("scroll", close, true); window.removeEventListener("resize", close); window.removeEventListener("keydown", keydown); };
  }, [rowMenu]);

  async function sync(announce = true) {
    setSyncing(true);
    try {
      const result = await v2Request<{ nodes: number; groups: number; memberships: number }>("/api/v2/resources/sync", { method: "POST", csrfToken });
      nodes.refresh(); groups.refresh(); roles.refresh(); runtime.refresh();
      if (announce) notify("success", `已同步 ${result.nodes} 个节点、${result.groups} 个节点组和 ${result.memberships} 条成员关系`);
    } catch (error) {
      if (announce) notify("error", error instanceof Error ? error.message : "资源同步失败");
      else throw error;
    } finally { setSyncing(false); }
  }

  async function checkRuntimeStatus() {
    setCheckingStatus(true);
    try {
      const result = await v2Request<NodeRuntimeStatus[]>("/api/v2/resources/node-status?refresh=1");
      runtime.setData(result);
      notify("success", `已检查 ${result.length} 个节点的电源、系统网络和 IPMI 网络状态`);
    } catch (error) { notify("error", error instanceof Error ? error.message : "节点运行状态检查失败"); }
    finally { setCheckingStatus(false); }
  }

  async function openNodeCreate() {
    setNodeCreateLoading(true);
    setNodeCreateConflicts([]);
    try {
      const [workflowPayload, groupPayload] = await Promise.all([
        apiRequest<{ success: true; workflows: Workflow[] }>("/api/v2/platform/workflows"),
        apiRequest<{ success: true; groups: NodeGroupRecord[] }>("/api/v2/platform/node-groups")
      ]);
      let workflows = workflowPayload.workflows;
      if (!workflows.length) {
        const created = await apiRequest<{ success: true; workflow: Workflow }>("/api/v2/platform/workflows", {
          method: "POST", csrfToken, body: JSON.stringify({ name: "节点管理", type: "add_nodes" })
        });
        workflows = [created.workflow];
      }
      setNodeCreateWorkflows(workflows);
      setNodeCreateGroups(groupPayload.groups);
      setNodeCreateOpen(true);
    } catch (error) { notify("error", error instanceof Error ? error.message : "新增节点表单加载失败"); }
    finally { setNodeCreateLoading(false); }
  }

  async function saveNewNode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const nodeGroups = form.getAll("nodeGroups").map(String);
    if (!nodeGroups.length) { notify("error", "请至少选择一个节点组"); return; }
    setSaving(true); setNodeCreateConflicts([]);
    let created = false;
    try {
      await apiRequest("/api/v2/platform/node-plans", { method: "POST", csrfToken, body: JSON.stringify({
        workflowId: form.get("workflowId"), hostname: form.get("hostname"), purpose: form.get("purpose"), nodeGroups,
        ipAddress: form.get("ipAddress"), pxeMac: form.get("pxeMac"), bmcAddress: form.get("bmcAddress"),
        bmcMethod: form.get("bmcMethod"), bmcUser: form.get("bmcUser"), bmcPassword: form.get("bmcPassword"),
        bmcPrivilege: form.get("bmcPrivilege"),
        bootMode: form.get("bootMode"), hardware: {
          bios: form.get("hardwareBios") === "on", raid: form.get("hardwareRaid") === "on",
          bmc: form.get("hardwareBmc") === "on", pxe: form.get("hardwarePxe") === "on"
        }
      }) });
      created = true;
      await sync(false);
      setNodeCreateOpen(false);
      notify("success", "节点已新增并同步到资源列表");
    } catch (error) {
      if (error instanceof ApiError && error.code === "CREATE_ONLY_CONFLICT" && error.details && typeof error.details === "object") {
        const conflicts = (error.details as { conflicts?: Array<{ message?: string }> }).conflicts;
        setNodeCreateConflicts(Array.isArray(conflicts) ? conflicts.map((item) => String(item.message || "")).filter(Boolean).slice(0, 20) : []);
      }
      notify("error", created ? `节点已写入 Confluent，但资源列表同步失败：${error instanceof Error ? error.message : "服务异常"}` : error instanceof Error ? error.message : "新增节点失败");
    } finally { setSaving(false); }
  }

  async function saveNode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!nodeEdit) return; setSaving(true);
    const form = new FormData(event.currentTarget);
    const bmcUser = String(form.get("bmcUser") || "");
    const bmcPassword = String(form.get("bmcPassword") || "");
    let planningSaved = false;
    try {
      if (Boolean(bmcUser) !== Boolean(bmcPassword)) throw new Error("更新 IPMI 凭据时必须同时填写用户和密码。");
      await v2Request(`/api/v2/resources/nodes/${nodeEdit.id}`, { method: "PUT", csrfToken, body: JSON.stringify({
        purpose: form.get("purpose"), roleId: form.get("roleId"), groups: form.getAll("groups"), plannedIp: form.get("plannedIp"), pxeMac: form.get("pxeMac"),
        bmcAddress: form.get("bmcAddress"), osProfile: form.get("osProfile"), bootMode: form.get("bootMode")
      }) });
      planningSaved = true;
      if (bmcUser && bmcPassword) {
        await v2Request(`/api/v2/resources/nodes/${nodeEdit.id}/bmc-credentials`, { method: "POST", csrfToken, body: JSON.stringify({ username: bmcUser, password: bmcPassword, method: form.get("bmcMethod"), privilege: form.get("bmcPrivilege") }) });
      }
      const credentialNames = bmcUser ? "IPMI 凭据" : "";
      setNodeEdit(null); nodes.refresh(); groups.refresh(); runtime.refresh(); notify("success", credentialNames ? `${nodeEdit.name} 的规划、${credentialNames}已保存` : `${nodeEdit.name} 的节点规划已保存`);
    } catch (error) { notify("error", planningSaved ? `规划已保存，但受保护凭据写入失败：${error instanceof Error ? error.message : "服务异常"}` : error instanceof Error ? error.message : "节点规划保存失败"); if (planningSaved) nodes.refresh(); }
    finally { setSaving(false); }
  }

  async function saveGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); const form = new FormData(event.currentTarget);
    try {
      await v2Request(groupEdit ? `/api/v2/resources/groups/${groupEdit.id}` : "/api/v2/resources/groups", {
        method: groupEdit ? "PUT" : "POST", csrfToken,
        body: JSON.stringify({ name: form.get("name"), description: form.get("description"), memberExpression: form.get("memberExpression") })
      });
      setGroupOpen(false); setGroupEdit(null); groups.refresh(); notify("success", groupEdit ? "节点组已更新" : "节点组已创建");
    } catch (error) { notify("error", error instanceof Error ? error.message : "节点组保存失败"); }
    finally { setSaving(false); }
  }

  async function saveRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); const form = new FormData(event.currentTarget);
    try {
      await v2Request(roleEdit ? `/api/v2/resources/roles/${roleEdit.id}` : "/api/v2/resources/roles", {
        method: roleEdit ? "PUT" : "POST", csrfToken,
        body: JSON.stringify({ slug: form.get("slug"), name: form.get("name"), description: form.get("description") })
      });
      setRoleOpen(false); setRoleEdit(null); roles.refresh(); notify("success", roleEdit ? "节点角色已更新" : "节点角色已创建");
    } catch (error) { notify("error", error instanceof Error ? error.message : "节点角色保存失败"); }
    finally { setSaving(false); }
  }

  async function confirmDelete() {
    if (!deleteTarget) return; setSaving(true);
    try {
      await v2Request(`/api/v2/resources/${deleteTarget.type === "group" ? "groups" : "roles"}/${deleteTarget.id}`, { method: "DELETE", csrfToken });
      if (deleteTarget.type === "group") groups.refresh(); else roles.refresh();
      notify("success", `${deleteTarget.name} 已删除`); setDeleteTarget(null);
    } catch (error) { notify("error", error instanceof Error ? error.message : "删除失败"); }
    finally { setSaving(false); }
  }

  function openCreate() {
    if (tab === "nodes") { void openNodeCreate(); return; }
    if (tab === "groups") { setGroupEdit(null); setGroupOpen(true); return; }
    setRoleEdit(null); setRoleOpen(true);
  }

  function openNodeOperation(node: ResourceNode, action: NodeOperationAction) {
    setRowMenu(null);
    setNodeOperation({ node, action });
    setOperationProfile(node.osProfile);
    setOperationPlan(null);
    setOperationConfirm("");
  }

  function closeNodeOperation() {
    if (operationBusy) return;
    setNodeOperation(null);
    setOperationPlan(null);
    setOperationConfirm("");
  }

  async function previewNodeOperation() {
    if (!nodeOperation) return;
    if (isReinstallAction(nodeOperation.action) && !operationProfile.trim()) {
      notify("error", "请先为节点选择系统模板，再执行重装。");
      return;
    }
    setOperationBusy(true); setOperationPlan(null); setOperationConfirm("");
    try {
      const payload = await apiRequest<{ success: true; plan: OperationPlan }>("/api/v2/platform/operations/preview", {
        method: "POST", csrfToken, body: JSON.stringify({
          action: nodeOperation.action, target: nodeOperation.node.name,
          profileName: isReinstallAction(nodeOperation.action) ? operationProfile.trim() : undefined
        })
      });
      setOperationPlan(payload.plan);
      notify("success", `${nodeOperation.node.name} 的操作预览已生成`);
    } catch (error) { notify("error", error instanceof Error ? error.message : "节点操作预览失败"); }
    finally { setOperationBusy(false); }
  }

  async function executeNodeOperation() {
    if (!nodeOperation || !operationPlan || operationConfirm !== operationPlan.confirmText) return;
    setOperationBusy(true);
    try {
      await apiRequest("/api/v2/platform/operations/execute", {
        method: "POST", csrfToken, body: JSON.stringify({
          action: nodeOperation.action, target: nodeOperation.node.name,
          profileName: isReinstallAction(nodeOperation.action) ? operationProfile.trim() : undefined,
          execute: true, confirmText: operationConfirm
        })
      });
      notify("success", nodeOperation.action === "reinstall_prepare" ? "PXE 重装准备任务已提交；任务成功后请将虚拟机设置为网络启动并重启" : `${operationPlan.label} 已提交任务中心`);
      setNodeOperation(null); setOperationPlan(null); setOperationConfirm("");
    } catch (error) { notify("error", error instanceof Error ? error.message : "节点操作执行失败"); }
    finally { setOperationBusy(false); }
  }

  function openBmc(node: ResourceNode) {
    setRowMenu(null);
    if (!node.bmcAddress) { notify("error", `${node.name} 尚未配置 BMC/IPMI 地址`); return; }
    const opened = window.open(`https://${node.bmcAddress}`, "_blank", "noopener,noreferrer");
    if (!opened) notify("error", "浏览器阻止了新窗口，请允许弹出窗口后重试。");
  }

  if (nodes.loading || groups.loading || roles.loading) return <Loading label="正在加载集群资源" />;
  const error = nodes.error || groups.error || roles.error;
  if (error) return <ErrorState message={error} retry={() => { nodes.refresh(); groups.refresh(); roles.refresh(); }} />;
  return <div className="v2-resource-page">
    <div className="v2-page-heading"><div><h1>资源管理</h1><span>统一管理节点资产、节点组与业务角色</span></div><div className="v2-heading-actions">{tab === "nodes" && <><Button onClick={() => { downloadCsv(nodeImportTemplateCsv(), "confluent-node-import-template.csv"); notify("success", "批量导入模板已下载，填写完成后可直接上传校验"); }} icon={<IconDownload size={15} />}>下载导入模板</Button><Button onClick={() => setImportOpen(true)} icon={<IconFileImport size={15} />}>批量导入</Button></>}<Button onClick={() => { void sync(); }} loading={syncing} icon={<IconRefresh size={15} />} title="从 Confluent 读取节点、节点组和成员关系，增量更新到平台数据库">同步节点数据</Button>{tab === "nodes" && <Button onClick={() => { void checkRuntimeStatus(); }} loading={checkingStatus} icon={<IconRefresh size={15} />} title="立即读取 Confluent 电源状态，并探测 OS IP 和 IPMI IP 网络连通性">检查运行状态</Button>}<Button variant="primary" onClick={openCreate} loading={tab === "nodes" && nodeCreateLoading} icon={<IconPlus size={15} />}>{tab === "nodes" ? "新增节点" : tab === "groups" ? "新增节点组" : "新增节点角色"}</Button></div></div>
    <div className="v2-resource-toolbar"><div className="v2-tabs"><button className={tab === "nodes" ? "active" : ""} onClick={() => setTab("nodes")}>节点 <span>{nodes.data?.length || 0}</span></button><button className={tab === "groups" ? "active" : ""} onClick={() => setTab("groups")}>节点组 <span>{groups.data?.length || 0}</span></button><button className={tab === "roles" ? "active" : ""} onClick={() => setTab("roles")}>节点角色 <span>{roles.data?.length || 0}</span></button></div><label><IconSearch size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索节点、IP、MAC、BMC 或节点组" /></label></div>
    <section className="v2-panel v2-resource-table">
      {tab === "nodes" && (filteredNodes.length ? <table className="v2-node-table"><thead><tr><th>节点</th><th>运行状态</th><th>节点角色</th><th>节点组</th><th>OS IP</th><th>PXE MAC</th><th>IPMI IP</th><th>系统模板</th><th className="v2-operation-column">操作</th></tr></thead><tbody>{filteredNodes.map((node) => { const status = runtimeByNode.get(node.id); return <tr key={node.id}><td><button className="v2-node-name" onClick={() => setDetail(node)}><strong>{node.name}</strong><small>{node.purpose || "未设置用途"}</small></button></td><td><div className="v2-runtime-status" title={`检查时间：${formatCheckedAt(status?.checkedAt)}`}><RuntimeSignal icon={<IconPower size={13} />} label="电源" value={status?.power || "unknown"} /><RuntimeSignal icon={<IconWifi size={13} />} label="系统网络" value={status?.osNetwork || "unknown"} /><RuntimeSignal icon={<IconRouter size={13} />} label="IPMI 网络" value={status?.bmcNetwork || "unknown"} /></div></td><td>{node.role?.name || "未分配"}</td><td className="v2-node-groups" title={node.groups.join(", ")}>{node.groups.length ? node.groups.join(", ") : "未分组"}</td><td>{node.plannedIp || "未配置"}</td><td><code>{node.pxeMac || "未采集"}</code></td><td>{node.bmcAddress || "未配置"}<small className={node.bmcReady ? "v2-ready" : "v2-missing"}>{node.bmcReady ? "凭据已配置" : "凭据缺失"}</small></td><td className="v2-profile-cell" title={node.osProfile}>{node.osProfile || "未分配"}</td><td className="v2-operation-column"><div className="v2-node-actions"><button onClick={() => setDetail(node)} title={`查看 ${node.name} 详情`} aria-label={`查看 ${node.name} 详情`}><IconEye size={16} /></button><button onClick={() => setNodeEdit(node)} title={`编辑 ${node.name}`} aria-label={`编辑 ${node.name}`}><IconEdit size={16} /></button><button onClick={() => openNodeOperation(node, status?.power === "on" ? "power_off" : "power_on")} title={`${node.name} 电源操作`} aria-label={`${node.name} 电源操作`}><IconPower size={16} /></button><div className="v2-row-menu"><button onClick={(event) => { event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect(); const menuHeight = 230; const top = rect.bottom + menuHeight > window.innerHeight ? Math.max(8, rect.top - menuHeight - 4) : rect.bottom + 4; setRowMenu((value) => value?.nodeId === node.id ? null : { nodeId: node.id, top, left: Math.max(8, Math.min(window.innerWidth - 176, rect.right - 168)) }); }} title={`${node.name} 更多操作`} aria-label={`${node.name} 更多操作`} aria-expanded={rowMenu?.nodeId === node.id}><IconDotsVertical size={16} /></button>{rowMenu?.nodeId === node.id && <RowActionMenu menu={rowMenu} node={node} close={() => setRowMenu(null)} openNodeOperation={openNodeOperation} openBmc={openBmc} go={go} />}</div></div></td></tr>; })}</tbody></table> : <EmptyState title="没有匹配的节点" description="调整搜索条件，或直接新增节点。" action={<Button variant="primary" onClick={() => { void openNodeCreate(); }}>新增节点</Button>} />)}
      {tab === "groups" && (filteredGroups.length ? <table><thead><tr><th>节点组</th><th>用途</th><th>节点数</th><th>包含节点</th><th>来源</th><th>同步状态</th><th>操作</th></tr></thead><tbody>{filteredGroups.map((group) => <tr key={group.id}><td><strong>{group.name}</strong></td><td>{group.description || "未说明"}</td><td>{group.members.length}</td><td className="v2-members">{group.members.join(", ") || "空组"}</td><td>{group.source === "confluent" ? "Confluent" : "平台"}</td><td><Status tone={group.syncStatus === "synced" ? "success" : "warning"}>{group.syncStatus === "synced" ? "已同步" : "待同步"}</Status></td><td><div className="v2-row-actions"><Button variant="ghost" onClick={() => setDetail(group)}>详情</Button><button disabled={group.source === "confluent"} onClick={() => { setGroupEdit(group); setGroupOpen(true); }} title={group.source === "confluent" ? "Confluent 来源组需在成员属性中调整" : `编辑 ${group.name}`}><IconEdit size={15} /></button><button disabled={group.source === "confluent"} onClick={() => setDeleteTarget({ type: "group", id: group.id, name: group.name })} title={group.source === "confluent" ? "Confluent 来源组不能仅从平台删除" : `删除 ${group.name}`}><IconTrash size={15} /></button></div></td></tr>)}</tbody></table> : <EmptyState title="没有匹配的节点组" description="同步 Confluent 后会保留真实节点组与成员关系。" action={<Button variant="primary" onClick={openCreate}>新增节点组</Button>} />)}
      {tab === "roles" && (filteredRoles.length ? <table><thead><tr><th>业务角色</th><th>标识</th><th>用途</th><th>已分配节点</th><th>操作</th></tr></thead><tbody>{filteredRoles.map((role) => <tr key={role.id}><td><strong>{role.name}</strong></td><td><code>{role.slug}</code></td><td>{role.description || "未说明"}</td><td>{role.nodeCount}</td><td><div className="v2-row-actions"><Button variant="ghost" onClick={() => setDetail(role)}>详情</Button><button onClick={() => { setRoleEdit(role); setRoleOpen(true); }} title={`编辑 ${role.name}`}><IconEdit size={15} /></button><button onClick={() => setDeleteTarget({ type: "role", id: role.id, name: role.name })} title={`删除 ${role.name}`}><IconTrash size={15} /></button></div></td></tr>)}</tbody></table> : <EmptyState title="没有匹配的节点角色" description="节点角色用于复用安装模板和验收规则。" action={<Button variant="primary" onClick={openCreate}>新增节点角色</Button>} />)}
    </section>
    <Modal title={detail && "name" in detail ? detail.name : "资源详情"} description="当前数据来自 PostgreSQL 资源视图，并与 Confluent 保持增量同步。" open={Boolean(detail)} onClose={() => setDetail(null)} footer={<Button variant="primary" onClick={() => setDetail(null)}>关闭</Button>}>
      {detail && "lifecycleState" in detail && (() => { const status = runtimeByNode.get(detail.id); return <dl className="v2-detail-grid"><div><dt>数据同步</dt><dd>{detail.syncStatus === "synced" ? "已同步" : "待同步"}</dd></div><div><dt>电源状态</dt><dd>{runtimeText(status?.power)}</dd></div><div><dt>系统网络</dt><dd>{runtimeText(status?.osNetwork)}</dd></div><div><dt>IPMI 网络</dt><dd>{runtimeText(status?.bmcNetwork)}</dd></div><div><dt>检查时间</dt><dd>{formatCheckedAt(status?.checkedAt)}</dd></div><div><dt>节点角色</dt><dd>{detail.role?.name || "未分配"}</dd></div><div><dt>节点组</dt><dd>{detail.groups.join(", ") || "未分组"}</dd></div><div><dt>OS IP</dt><dd>{detail.plannedIp || "未配置"}</dd></div><div><dt>PXE MAC</dt><dd><code>{detail.pxeMac || "未采集"}</code></dd></div><div><dt>BMC/IPMI</dt><dd>{detail.bmcAddress || "未配置"}</dd></div><div><dt>BMC 凭据</dt><dd>{detail.bmcReady ? "已配置" : "缺失"}</dd></div><div><dt>系统模板</dt><dd>{detail.osProfile || "未分配"}</dd></div></dl>; })()}
      {detail && "members" in detail && <div className="v2-detail-list"><IconUsersGroup size={22} /><strong>{detail.members.length} 个成员</strong><p>{detail.members.join(", ") || "当前为空组"}</p></div>}
      {detail && "nodeCount" in detail && <div className="v2-detail-list"><IconServer size={22} /><strong>{detail.nodeCount} 个已分配节点</strong><p>{detail.description || "尚未填写角色用途。"}</p></div>}
    </Modal>
    <Modal title={nodeEdit ? `编辑 ${nodeEdit.name}` : "编辑节点"} description="调整节点规划、装机网络、带外管理和部署归属；PXE root 密码统一在服务配置中维护。" open={Boolean(nodeEdit)} onClose={() => !saving && setNodeEdit(null)} width="980px" footer={<><Button onClick={() => setNodeEdit(null)} disabled={saving}>取消</Button><Button form="v2-node-form" type="submit" variant="primary" loading={saving}>保存节点</Button></>}>
      {nodeEdit && <form id="v2-node-form" className="v2-node-edit-form" onSubmit={saveNode}>
        <section className="v2-node-edit-section">
          <header><IconServer size={17} /><div><strong>基础规划</strong><span>定义节点用途、业务角色和固件启动方式</span></div></header>
          <div className="v2-node-edit-grid v2-node-edit-grid--three">
            <Field label="节点用途"><input name="purpose" defaultValue={nodeEdit.purpose} placeholder="例如 GPU 计算节点" /></Field>
            <Field label="节点角色"><select name="roleId" defaultValue={nodeEdit.role?.id || ""}><option value="">未分配</option>{roles.data?.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}</select></Field>
            <Field label="启动模式"><select name="bootMode" defaultValue="uefi"><option value="uefi">UEFI</option><option value="legacy">Legacy BIOS</option></select></Field>
          </div>
        </section>
        <section className="v2-node-edit-section">
          <header><IconWifi size={17} /><div><strong>装机网络</strong><span>PXE MAC 用于绑定规划节点和无人值守安装</span></div></header>
          <div className="v2-node-edit-grid v2-node-edit-grid--three">
            <Field label="OS IP"><input name="plannedIp" defaultValue={nodeEdit.plannedIp} placeholder="192.0.2.250" /></Field>
            <Field label="PXE MAC"><input name="pxeMac" defaultValue={nodeEdit.pxeMac} placeholder="02:00:00:00:01:01" /></Field>
            <Field label="系统安装模板"><input name="osProfile" defaultValue={nodeEdit.osProfile} placeholder="rhel-9-x86_64-default" /></Field>
          </div>
        </section>
        <section className="v2-node-edit-section">
          <header><IconRouter size={17} /><div><strong>带外管理</strong><span>不同品牌默认凭据可能不同；留空用户和密码表示保持现有受保护凭据</span></div></header>
          <div className="v2-node-edit-grid v2-node-edit-grid--three">
            <Field label="BMC/IPMI IP"><input name="bmcAddress" defaultValue={nodeEdit.bmcAddress} placeholder="198.51.100.250" /></Field>
            <Field label="管理协议"><select name="bmcMethod" defaultValue="ipmi"><option value="ipmi">IPMI</option><option value="redfish">Redfish</option></select></Field>
            <Field label="IPMI 权限"><select name="bmcPrivilege" defaultValue="operator"><option value="user">User</option><option value="operator">Operator</option><option value="administrator">Administrator</option></select></Field>
          </div>
          <div className="v2-node-edit-grid v2-node-edit-grid--two">
            <Field label="IPMI 用户"><input name="bmcUser" autoComplete="off" placeholder={nodeEdit.bmcReady ? "留空保持现有用户" : "例如 ADMIN"} /></Field>
            <Field label="IPMI 密码"><input name="bmcPassword" type="password" autoComplete="new-password" placeholder={nodeEdit.bmcReady ? "留空保持现有密码" : "请输入 IPMI 密码"} /></Field>
          </div>
          <p className="v2-node-edit-security">凭据仅通过 HTTPS 写入 Confluent 受保护属性，不会回显或保存到 PostgreSQL。</p>
        </section>
        <section className="v2-node-edit-section v2-node-edit-section--groups">
          <header><IconUsersGroup size={17} /><div><strong>部署归属</strong><span>一个节点可以同时属于多个自定义节点组</span></div></header>
          <fieldset className="v2-group-field"><legend className="v2-sr-only">所属节点组</legend><div className="v2-group-picker">{groups.data?.map((group) => <label key={group.id}><input type="checkbox" name="groups" value={group.name} defaultChecked={nodeEdit.groups.includes(group.name)} /><span>{group.name}</span></label>)}</div></fieldset>
        </section>
      </form>}
    </Modal>
    <NodePlanModal open={nodeCreateOpen} value={null} workflows={nodeCreateWorkflows} groups={nodeCreateGroups} saving={saving} conflicts={nodeCreateConflicts} showWorkflow={false} formId="resource-node-create-form" onClose={() => { if (!saving) { setNodeCreateOpen(false); setNodeCreateConflicts([]); } }} onSubmit={saveNewNode} />
    <NodeImportModal open={importOpen} csrfToken={csrfToken} onClose={() => setImportOpen(false)} onImported={() => { void sync(); }} notify={notify} />
    <Modal title={nodeOperation ? `${nodeOperation.node.name} 节点操作` : "节点操作"} description="先检查 PXE 安装条件并生成命令预览，确认目标无误后才会提交到任务中心。" open={Boolean(nodeOperation)} onClose={closeNodeOperation} width="720px" footer={<><Button onClick={closeNodeOperation} disabled={operationBusy}>取消</Button>{operationPlan ? <Button variant={operationPlan.risk === "critical" ? "danger" : "primary"} loading={operationBusy} disabled={operationConfirm !== operationPlan.confirmText} onClick={executeNodeOperation}>确认并执行</Button> : <Button variant="primary" loading={operationBusy} disabled={Boolean(nodeOperation && isReinstallAction(nodeOperation.action) && !pxeRootCredential.data?.configured)} title={nodeOperation && isReinstallAction(nodeOperation.action) && !pxeRootCredential.data?.configured ? "请先在服务配置中设置统一的 PXE 安装 root 密码" : undefined} onClick={previewNodeOperation}>生成执行预览</Button>}</>}>
      {nodeOperation && <div className="v2-node-operation"><div className="v2-form-grid"><Field label="操作类型"><select value={nodeOperation.action} onChange={(event) => { setNodeOperation({ ...nodeOperation, action: event.target.value as NodeOperationAction }); setOperationPlan(null); setOperationConfirm(""); }} disabled={operationBusy}>{nodeOperationOptions.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field><Field label="目标节点"><input value={nodeOperation.node.name} readOnly /></Field>{isReinstallAction(nodeOperation.action) && <Field label="系统安装模板" hint="使用该 Confluent Profile 执行无人值守重装。"><input value={operationProfile} onChange={(event) => { setOperationProfile(event.target.value); setOperationPlan(null); setOperationConfirm(""); }} placeholder="rhel-9-x86_64-default" /></Field>}</div>{isReinstallAction(nodeOperation.action) && <div className={`v2-root-readiness ${pxeRootCredential.data?.configured ? "is-ready" : "is-missing"}`}><div><strong>统一的 PXE 安装 root 密码</strong><span>{pxeRootCredential.loading ? "正在读取 Confluent everything 组配置。" : pxeRootCredential.data?.configured ? "已在服务配置中设置，everything 组内节点统一继承；密码不会回显明文。" : "尚未在服务配置中设置，重装预检将阻止执行。"}</span></div>{!pxeRootCredential.data?.configured && <Button type="button" onClick={() => { closeNodeOperation(); go("services"); }}>前往服务配置</Button>}</div>}{nodeOperation.action === "reinstall_prepare" && <div className="v2-operation-guidance"><strong>适用于 VMware 或无可用 BMC 的节点</strong><span>这里只准备 Confluent PXE 部署状态，不会自动重启。任务成功后，请手动将虚拟机设置为网络启动并重启。</span></div>}{nodeOperation.action === "reinstall" && <div className="v2-operation-guidance"><strong>适用于已配置可用 BMC/IPMI 的物理节点</strong><span>Confluent 会通过 BMC 设置网络启动并发起重装；预检无法读取电源状态时将阻止执行。</span></div>}{operationPlan && <div className="v2-operation-preview"><header><strong>执行影响预览</strong><Status tone={operationPlan.risk === "critical" ? "danger" : "warning"}>{operationPlan.risk === "critical" ? "高危操作" : "重要操作"}</Status></header><dl><div><dt>操作</dt><dd>{operationPlan.label}</dd></div><div><dt>目标</dt><dd>{operationPlan.target}</dd></div><div><dt>节点数</dt><dd>{operationPlan.nodeCount}</dd></div><div><dt>命令</dt><dd><code>{operationPlan.commandPreview}</code></dd></div></dl><Field label={`输入节点名 ${operationPlan.confirmText} 以确认`} hint="执行任务会写入审计记录；关机、重启和重装操作不可撤销。"><input value={operationConfirm} onChange={(event) => setOperationConfirm(event.target.value)} autoComplete="off" /></Field></div>}</div>}
    </Modal>
    <Modal title={groupEdit ? `编辑节点组 ${groupEdit.name}` : "新增节点组"} description="组名只允许小写字母和数字，不能与任何节点主机名冲突。" open={groupOpen} onClose={() => !saving && setGroupOpen(false)} footer={<><Button onClick={() => setGroupOpen(false)} disabled={saving}>取消</Button><Button form="v2-group-form" type="submit" variant="primary" loading={saving}>保存节点组</Button></>}>
      {groupOpen && <form id="v2-group-form" className="v2-form-grid" onSubmit={saveGroup}><Field label="节点组名"><input name="name" defaultValue={groupEdit?.name || ""} required pattern="[a-z0-9]+" placeholder="bc01" /></Field><Field label="组用途"><input name="description" defaultValue={groupEdit?.description || ""} placeholder="1 号刀箱 CPU 节点" /></Field><div className="v2-form-span"><Field label="成员表达式" hint="可填写 gpu[001-016]，也可以留空后从节点编辑中多选。"><input name="memberExpression" defaultValue={groupEdit?.memberExpression || ""} placeholder="bc01n[01-16]" /></Field></div></form>}
    </Modal>
    <Modal title={roleEdit ? `编辑节点角色 ${roleEdit.name}` : "新增节点角色"} description="角色用于复用默认安装模板、脚本策略和验收规则，不等同于节点组。" open={roleOpen} onClose={() => !saving && setRoleOpen(false)} footer={<><Button onClick={() => setRoleOpen(false)} disabled={saving}>取消</Button><Button form="v2-role-form" type="submit" variant="primary" loading={saving}>保存节点角色</Button></>}>
      {roleOpen && <form id="v2-role-form" className="v2-form-grid" onSubmit={saveRole}><Field label="角色名称"><input name="name" defaultValue={roleEdit?.name || ""} required placeholder="GPU 计算节点" /></Field><Field label="角色标识"><input name="slug" defaultValue={roleEdit?.slug || ""} required pattern="[a-z0-9][a-z0-9-]*" placeholder="gpu-compute" /></Field><div className="v2-form-span"><Field label="用途说明"><input name="description" defaultValue={roleEdit?.description || ""} placeholder="用于 GPU 训练与推理" /></Field></div></form>}
    </Modal>
    <Modal title="确认删除" description="删除操作不可撤销；已被节点引用的对象会由后端阻止删除。" open={Boolean(deleteTarget)} onClose={() => !saving && setDeleteTarget(null)} footer={<><Button onClick={() => setDeleteTarget(null)} disabled={saving}>取消</Button><Button variant="danger" onClick={confirmDelete} loading={saving}>确认删除</Button></>}><p className="v2-delete-copy">确定删除 <strong>{deleteTarget?.name}</strong> 吗？数据库会先检查节点和角色关联。</p></Modal>
  </div>;
}
