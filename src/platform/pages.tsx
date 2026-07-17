import {
  Activity, AlertTriangle, ArrowLeft, Boxes, CheckCircle2, ChevronDown, ChevronRight, ChevronUp, CircleDot, ClipboardCheck,
  Copy, Database, Eye, FileCode2, Folder, FolderPlus, FolderSearch, HardDrive, History, Home, Info, Layers3, LayoutGrid, List, Network,
  PackageCheck, Pencil, Plus, RefreshCw, Rocket, Search, Server, Settings2, ShieldCheck, Trash2, Unlink, Upload, Wrench
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type DependencyList, type FormEvent, type ReactNode } from "react";
import { apiRequest, ApiError } from "./api";
import type {
  ActualNode, DashboardData, ImageRecord, InstallerType, InstallTemplate, Job, JobEvent, NodeGroupRecord, NodePlan, OperationPlan,
  Overview, ProfileDiagnostic, ScriptPolicy, ScriptRecord, ScriptVersion, Workflow
} from "./types";
import { NodePlanModal } from "./NodePlanModal";
import { ScriptPolicyModal, type ScriptPolicyPayload } from "./ScriptPolicyModal";
import { Button, EmptyState, ErrorState, Field, Loading, Modal, Status } from "./ui";

export type PageKey = "workbench" | "nodes" | "deployment" | "automation" | "operations";
type Notice = (tone: "success" | "error" | "info", message: string) => void;
type CommonProps = { csrfToken: string; go: (page: PageKey) => void; notify: Notice; globalSearch?: string };
type ConflictIssue = { row?: number; message: string };
type MaterializeScriptPreview = { slug: string; stage: string; checksum: string; targetMode?: "all" | "nodes"; nodes?: string[]; scopes?: string[] };
type MaterializePreview = { message: string; manifest: { sourceProfile: string; deploymentProfile: string; installerType: InstallerType; timezone: string; partitioning: string; packages: string[]; services: string[]; syncFiles: string[]; targetNodes?: string[]; scripts: MaterializeScriptPreview[] } };
type IsoCandidate = { path: string; name: string; size: number; modifiedAt: string };
type IsoBrowserEntry = { path: string; name: string; type: "directory" | "iso"; size: number; modifiedAt: string };
type IsoBrowserListing = { success: true; directory: string; parent: string | null; entries: IsoBrowserEntry[]; libraryPath: string; browserRoots: string[] };
type IsoPreflight = { ready: boolean; isoPath: string; isoName: string; isoSize: number; detectedDistribution: string; detectedCategory: string; targetDirectory: string; availableBytes: number; requiredBytes: number; errors: string[]; warnings: string[]; confirmText: string };
type IsoImportState = { jobId: string; status: "queued" | "running" | "completed" | "failed"; progress: number; message: string; profiles: string[]; startedAt?: string; finishedAt?: string };
type ActiveIsoImportJob = { id: string; status: IsoImportState["status"]; isoPath: string; customName: string; progress: number; message: string };

function installerName(type: InstallerType | "unknown") {
  return { kickstart:"Kickstart",autoinstall:"Ubuntu Autoinstall",autoyast:"AutoYaST",preseed:"Debian Preseed",weasel:"VMware Kickstart",unknown:"未知安装器" }[type];
}

function installerPublisherReady(type: InstallerType) {
  return type === "kickstart" || type === "autoinstall" || type === "weasel";
}

function installerDefaults(type: InstallerType) {
  if (type === "autoinstall") return { partitioning:'layout:\n  name: lvm\n  match:\n    path: "%%INSTALLDISK%%"',packages:"openssh-server\nchrony\nrsyslog\ncurl" };
  if (type === "autoyast") return { partitioning:'<partitioning config:type="list">\n</partitioning>',packages:"openssh\nchrony\nrsyslog\ncurl" };
  if (type === "preseed") return { partitioning:"d-i partman-auto/method string lvm",packages:"openssh-server\nchrony\nrsyslog\ncurl" };
  return { partitioning:"clearpart --all --initlabel\nignoredisk --only-use %%INSTALLDISK%%\nautopart --nohome",packages:"@^minimal-environment\nbind-utils\nchrony\nrsyslog\ncurl" };
}

function readConflictMessages(error: unknown) {
  if (!(error instanceof ApiError) || !error.details || typeof error.details !== "object") return [];
  const conflicts = (error.details as { conflicts?: ConflictIssue[] }).conflicts;
  return Array.isArray(conflicts) ? conflicts.map((item) => item.message).filter(Boolean).slice(0, 20) : [];
}

function readImportIssues(error: unknown) {
  if (!(error instanceof ApiError) || !error.details || typeof error.details !== "object") return [];
  const payload = error.details as { conflicts?: ConflictIssue[]; errors?: ConflictIssue[] };
  const issues = Array.isArray(payload.conflicts) ? payload.conflicts : Array.isArray(payload.errors) ? payload.errors : [];
  return issues.filter((item) => Number.isFinite(item.row) && item.message).slice(0, 100) as Array<{ row: number; message: string }>;
}

function useApiResource<T>(path: string, dependencies: DependencyList = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    apiRequest<T>(path).then((payload) => { if (active) setData(payload); }).catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : "请求失败"); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, revision, ...dependencies]);
  return { data, error, loading, refresh, setData };
}

function PageHeader({ eyebrow, title, description, actions }: { eyebrow?: string; title: string; description: string; actions?: ReactNode }) {
  return <div className="p-page-header"><div>{eyebrow && <span>{eyebrow}</span>}<h1>{title}</h1><p>{description}</p></div>{actions && <div className="p-page-header__actions">{actions}</div>}</div>;
}

function Section({ title, description, actions, children, className = "" }: { title: string; description?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={`p-section ${className}`}><header><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{actions && <div>{actions}</div>}</header>{children}</section>;
}

function formatTime(value: string) {
  if (!value) return "--";
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B","KiB","MiB","GiB","TiB"];
  const index = Math.min(units.length - 1,Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** index).toFixed(index > 2 ? 1 : 0)} ${units[index]}`;
}

function workflowLabel(type: Workflow["type"]) {
  return { new_cluster: "新建集群", add_nodes: "扩容节点", reinstall_upgrade: "重装/升级" }[type];
}

function jobTone(status: string): "success" | "warning" | "danger" | "info" | "neutral" {
  if (status === "completed") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "info";
  return "warning";
}

export function WorkbenchPage({ go }: CommonProps) {
  const dashboard = useApiResource<{ success: true } & DashboardData>("/api/v2/platform/dashboard");
  const overview = useApiResource<Overview>("/api/v2/confluent/overview");
  if (dashboard.loading || overview.loading) return <Loading label="正在汇总集群状态与部署计划" />;
  if (dashboard.error || overview.error) return <ErrorState message={dashboard.error || overview.error} retry={() => { dashboard.refresh(); overview.refresh(); }} />;
  const summary = dashboard.data?.summary;
  const nodeCount = overview.data?.nodes.length || 0;
  const profileCount = overview.data?.profiles.length || 0;
  const warningCount = overview.data?.nodes.filter((node) => node.status === "警告").length || 0;
  const latestWorkflow = dashboard.data?.workflows[0];
  return <div className="p-page">
    <PageHeader eyebrow="集群控制台" title="集群工作台" description="集中查看部署准备度、待处理问题和正在执行的集群任务。" actions={<><Button onClick={() => { dashboard.refresh(); overview.refresh(); }} icon={<RefreshCw size={16} />}>同步状态</Button><Button variant="primary" onClick={() => go("deployment")} icon={<Rocket size={16} />}>新建部署任务</Button></>} />
    <div className="p-attention-band">
      <div className="p-attention-band__icon"><CircleDot size={20} /></div>
      <div><span>当前建议</span><strong>{latestWorkflow ? `继续“${latestWorkflow.name}”的第 ${latestWorkflow.currentStage} 阶段` : "先创建一个部署工作流并导入节点规划"}</strong><p>{warningCount ? `${warningCount} 个节点的硬件状态需要处理，不建议直接开始批量部署。` : "当前没有从 Confluent 读取到新的硬件阻塞。"}</p></div>
      <Button variant="primary" onClick={() => go("deployment")}>进入部署工作台<ChevronRight size={16} /></Button>
    </div>
    <div className="p-metrics">
      <button onClick={() => go("nodes")}><Server size={18} /><span>Confluent 节点</span><strong>{nodeCount}</strong><small>真实节点状态</small></button>
      <button onClick={() => go("deployment")}><ClipboardCheck size={18} /><span>规划节点</span><strong>{summary?.nodePlans || 0}</strong><small>{summary?.workflows || 0} 个部署工作流</small></button>
      <button onClick={() => go("deployment")}><PackageCheck size={18} /><span>安装模板</span><strong>{summary?.templates || 0}</strong><small>镜像、分区与软件包</small></button>
      <button onClick={() => go("automation")}><FileCode2 size={18} /><span>已发布脚本</span><strong>{summary?.scripts || 0}</strong><small>前置与后置自动化</small></button>
      <button onClick={() => go("operations")}><Activity size={18} /><span>进行中任务</span><strong>{summary?.activeJobs || 0}</strong><small>批量操作与部署</small></button>
    </div>
    <div className="p-two-columns">
      <Section title="部署进度" description="按业务阶段继续，而不是记忆零散命令。">
        {dashboard.data?.workflows.length ? <div className="p-workflow-list">{dashboard.data.workflows.map((workflow) => <button key={workflow.id} onClick={() => go("deployment")}><span className="p-workflow-list__type">{workflowLabel(workflow.type)}</span><strong>{workflow.name}</strong><small>第 {workflow.currentStage}/6 阶段</small><div><i style={{ width: `${workflow.currentStage / 6 * 100}%` }} /></div><ChevronRight size={17} /></button>)}</div> : <EmptyState title="还没有部署工作流" description="创建新建集群、扩容或重装工作流后，系统会持续记录业务阶段。" action={<Button variant="primary" onClick={() => go("deployment")}>创建工作流</Button>} />}
      </Section>
      <Section title="最近任务" description="查看真实批量操作的执行结果。">
        {dashboard.data?.jobs.length ? <div className="p-job-list">{dashboard.data.jobs.map((job) => <button key={job.id} onClick={() => go("operations")}><Status tone={jobTone(job.status)}>{job.status}</Status><div><strong>{job.name}</strong><small>{job.target.expression || "未记录目标"} · {formatTime(job.createdAt)}</small></div><span>{job.progress}%</span></button>)}</div> : <EmptyState title="暂无后台任务" description="部署、电源、命令和脚本操作会在这里留下状态与审计记录。" />}
      </Section>
    </div>
    <Section title="部署准备检查" description="开始 PXE 装机前，依次补齐真实节点、部署 Profile、节点规划、安装模板和脚本基线。" actions={<Button onClick={() => go("deployment")}>打开系统部署</Button>}>
      <div className="p-readiness-table">
        <button onClick={() => go("nodes")}><span>1</span><div><strong>节点资产</strong><small>Confluent 已纳管的真实节点</small></div><b>{nodeCount}</b><Status tone={nodeCount ? "success" : "warning"}>{nodeCount ? "已读取" : "待发现"}</Status><ChevronRight size={16} /></button>
        <button onClick={() => go("deployment")}><span>2</span><div><strong>部署镜像</strong><small>osdeploy 可用的 Confluent Profile</small></div><b>{profileCount}</b><Status tone={profileCount ? "success" : "danger"}>{profileCount ? "可用" : "缺失"}</Status><ChevronRight size={16} /></button>
        <button onClick={() => go("deployment")}><span>3</span><div><strong>节点规划</strong><small>主机名、IP、PXE MAC 与 BMC 凭据</small></div><b>{summary?.nodePlans || 0}</b><Status tone={summary?.nodePlans ? "info" : "warning"}>{summary?.nodePlans ? "已规划" : "待录入"}</Status><ChevronRight size={16} /></button>
        <button onClick={() => go("deployment")}><span>4</span><div><strong>安装模板</strong><small>分区、时区、软件包和基础服务</small></div><b>{summary?.templates || 0}</b><Status tone={summary?.templates ? "info" : "warning"}>{summary?.templates ? "已配置" : "待创建"}</Status><ChevronRight size={16} /></button>
        <button onClick={() => go("automation")}><span>5</span><div><strong>安装后脚本</strong><small>主机基线、NTP、日志与集群软件</small></div><b>{summary?.scripts || 0}</b><Status tone={summary?.scripts ? "info" : "neutral"}>{summary?.scripts ? "已发布" : "可选"}</Status><ChevronRight size={16} /></button>
      </div>
    </Section>
    {overview.data?.warnings.length ? <div className="p-warning-list">{overview.data.warnings.map((warning) => <div key={warning}><AlertTriangle size={16} /><span>{warning}</span></div>)}</div> : null}
  </div>;
}

export function NodesPage({ csrfToken, notify, go, globalSearch = "" }: CommonProps) {
  const [tab, setTab] = useState<"actual" | "plans" | "groups">("actual");
  const [query, setQuery] = useState(globalSearch);
  const [detail, setDetail] = useState<ActualNode | null>(null);
  const [nodeEditor, setNodeEditor] = useState<NodePlan | "new" | null>(null);
  const [groupEditor, setGroupEditor] = useState<NodeGroupRecord | "new" | null>(null);
  const [groupDeleteTarget, setGroupDeleteTarget] = useState<NodeGroupRecord | null>(null);
  const [provisionNode, setProvisionNode] = useState<NodePlan | null>(null);
  const [saving, setSaving] = useState(false);
  const [nodeConflicts, setNodeConflicts] = useState<string[]>([]);
  const overview = useApiResource<Overview>("/api/v2/confluent/overview");
  const plans = useApiResource<{ success: true; nodes: NodePlan[] }>("/api/v2/platform/node-plans");
  const groups = useApiResource<{ success: true; groups: NodeGroupRecord[] }>("/api/v2/platform/node-groups");
  const workflows = useApiResource<{ success: true; workflows: Workflow[] }>("/api/v2/platform/workflows");
  useEffect(() => { if (globalSearch) setQuery(globalSearch); }, [globalSearch]);
  const actualRows = useMemo(() => (overview.data?.nodes || []).filter((node) => [node.name, node.ip, node.bmc, node.groups, node.role].join(" ").toLowerCase().includes(query.toLowerCase())), [overview.data, query]);
  const planRows = useMemo(() => (plans.data?.nodes || []).filter((node) => [node.hostname, node.ipAddress, node.pxeMac, node.bmcAddress, node.nodeGroup].join(" ").toLowerCase().includes(query.toLowerCase())), [plans.data, query]);

  async function saveNode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!form.getAll("nodeGroups").length) { notify("error", "请至少选择一个节点组"); return; }
    setNodeConflicts([]);
    setSaving(true);
    const body = {
      workflowId: String(form.get("workflowId") || ""), hostname: String(form.get("hostname") || ""), purpose: String(form.get("purpose") || ""), nodeGroups: form.getAll("nodeGroups").map(String),
      ipAddress: String(form.get("ipAddress") || ""), pxeMac: String(form.get("pxeMac") || ""), bmcAddress: String(form.get("bmcAddress") || ""), bootMode: String(form.get("bootMode") || "uefi"), bmcPrivilege: String(form.get("bmcPrivilege") || "operator"), bmcMethod: String(form.get("bmcMethod") || "ipmi"),
      bmcUser: String(form.get("bmcUser") || ""), bmcPassword: String(form.get("bmcPassword") || ""), rootPassword: String(form.get("rootPassword") || ""), rootPasswordConfirm: String(form.get("rootPasswordConfirm") || ""),
      hardware: { bios: form.get("hardwareBios") === "on", raid: form.get("hardwareRaid") === "on", bmc: form.get("hardwareBmc") === "on", pxe: form.get("hardwarePxe") === "on" }
    };
    try {
      await apiRequest(nodeEditor === "new" ? "/api/v2/platform/node-plans" : `/api/v2/platform/node-plans/${nodeEditor?.id}`, { method: nodeEditor === "new" ? "POST" : "PUT", body: JSON.stringify(body), csrfToken });
      notify("success", nodeEditor === "new" ? "节点规划与 IPMI 凭据已写入" : "节点规划已更新"); setNodeConflicts([]); setNodeEditor(null); plans.refresh(); overview.refresh(); groups.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.code === "CREATE_ONLY_CONFLICT") setNodeConflicts(readConflictMessages(error));
      notify("error", error instanceof Error ? error.message : "保存失败");
    } finally { setSaving(false); }
  }

  async function saveGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); const form = new FormData(event.currentTarget);
    const body = { name: String(form.get("name") || ""), purpose: String(form.get("purpose") || ""), memberExpression: String(form.get("memberExpression") || "") };
    try {
      const current = groupEditor === "new" ? null : groupEditor;
      const payload = await apiRequest<{ success: true; message: string }>(current ? `/api/v2/platform/node-groups/${current.id}` : "/api/v2/platform/node-groups", { method: current ? "PUT" : "POST", csrfToken, body: JSON.stringify(body) });
      notify("success", payload.message || (current ? "节点组已更新" : "节点组已创建")); setGroupEditor(null); groups.refresh(); plans.refresh(); overview.refresh();
    } catch (error) { notify("error", error instanceof Error ? error.message : "节点组保存失败"); } finally { setSaving(false); }
  }

  async function deleteGroup() {
    if (!groupDeleteTarget) return; setSaving(true);
    try { await apiRequest(`/api/v2/platform/node-groups/${groupDeleteTarget.id}`, { method: "DELETE", csrfToken }); groups.refresh(); notify("success", "节点组已删除"); setGroupDeleteTarget(null); }
    catch (error) { notify("error", error instanceof Error ? error.message : "节点组删除失败"); }
    finally { setSaving(false); }
  }

  if (overview.loading || plans.loading || workflows.loading || groups.loading) return <Loading label="正在读取节点与规划数据" />;
  if (overview.error || plans.error || workflows.error || groups.error) return <ErrorState message={overview.error || plans.error || workflows.error || groups.error} retry={() => { overview.refresh(); plans.refresh(); workflows.refresh(); groups.refresh(); }} />;
  return <div className="p-page">
    <PageHeader eyebrow="资产、规划与节点组" title="节点管理" description="核对 Confluent 实际节点，并维护 PXE MAC、业务 IP、BMC 凭据和节点组规划。" actions={<><Button onClick={() => { overview.refresh(); plans.refresh(); }} icon={<RefreshCw size={16} />}>刷新</Button><Button variant="primary" onClick={() => workflows.data?.workflows.length ? setNodeEditor("new") : go("deployment")} icon={<Plus size={16} />}>{workflows.data?.workflows.length ? "新增规划节点" : "先创建部署任务"}</Button></>} />
    <div className="p-toolbar"><div className="p-tabs"><button className={tab === "actual" ? "active" : ""} onClick={() => setTab("actual")}>实际节点 <span>{overview.data?.nodes.length || 0}</span></button><button className={tab === "plans" ? "active" : ""} onClick={() => setTab("plans")}>规划节点 <span>{plans.data?.nodes.length || 0}</span></button><button className={tab === "groups" ? "active" : ""} onClick={() => setTab("groups")}>节点组 <span>{groups.data?.groups.length || 0}</span></button></div><label className="p-search"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索主机名、IP、MAC、BMC 或节点组" /></label></div>
    <Section title={tab === "actual" ? "Confluent 实际节点" : tab === "plans" ? "PXE 节点规划" : "节点组管理"} description={tab === "actual" ? "状态来自 Confluent CLI，只展示真实返回结果。" : tab === "plans" ? "PXE MAC 是规划与安装绑定的唯一身份标识。" : "管理员维护可复用组名、用途和节点范围；节点可同时加入多个组。"} actions={tab === "groups" ? <Button variant="primary" onClick={() => setGroupEditor("new")} icon={<Plus size={16} />}>新增节点组</Button> : undefined}>
      {tab === "actual" && (actualRows.length ? <div className="p-table-wrap"><table><thead><tr><th>节点</th><th>状态</th><th>IP 地址</th><th>角色</th><th>节点组</th><th>BMC</th><th>OS Profile</th><th>操作</th></tr></thead><tbody>{actualRows.map((node) => <tr key={node.name}><td><strong>{node.name}</strong></td><td><Status tone={node.status === "在线" ? "success" : node.status === "离线" ? "neutral" : "warning"}>{node.status}</Status></td><td>{node.ip}</td><td>{node.role}</td><td>{node.groups || "未分组"}</td><td>{node.bmc}</td><td>{node.profile}</td><td><Button variant="ghost" onClick={() => setDetail(node)}>查看详情</Button></td></tr>)}</tbody></table></div> : <EmptyState title="没有匹配的实际节点" description="请调整搜索条件，或先在 Confluent 中发现并定义节点。" />)}
      {tab === "plans" && (planRows.length ? <div className="p-table-wrap"><table><thead><tr><th>主机名</th><th>用途</th><th>节点组</th><th>规划 IP</th><th>PXE MAC</th><th>BMC/IPMI</th><th>启动模式</th><th>硬件检查</th><th>操作</th></tr></thead><tbody>{planRows.map((node) => { const ready = ["bios", "raid", "bmc", "pxe"].every((key) => node.hardware[key] === true); return <tr key={node.id}><td><strong>{node.hostname}</strong></td><td>{node.purpose || "未设置"}</td><td><div className="p-tags">{node.nodeGroups.map((group) => <span key={group}>{group}</span>)}</div></td><td>{node.ipAddress}</td><td><code>{node.pxeMac}</code></td><td><div><strong>{node.bmcAddress || "未设置"}</strong><small className={node.bmcCredentialConfigured ? "p-safe" : "p-blocked"}>{node.bmcCredentialConfigured ? " 凭据已配置" : " 凭据不完整"}</small></div></td><td>{node.bootMode.toUpperCase()}</td><td><Status tone={ready ? "success" : "warning"}>{ready ? "已就绪" : "待检查"}</Status></td><td><div className="p-row-actions"><Button variant="ghost" onClick={() => setNodeEditor(node)}>编辑</Button><Button variant="ghost" onClick={() => setProvisionNode(node)}>配置安装</Button></div></td></tr>; })}</tbody></table></div> : <EmptyState title="还没有节点规划" description="可以逐台新增，也可以在部署工作台下载 CSV 模板后批量导入。" action={<Button variant="primary" onClick={() => workflows.data?.workflows.length ? setNodeEditor("new") : go("deployment")}>新增规划节点</Button>} />)}
      {tab === "groups" && (groups.data?.groups.length ? <div className="p-table-wrap"><table><thead><tr><th>节点组</th><th>组用途</th><th>包含节点 / 范围</th><th>规划节点</th><th>状态</th><th>操作</th></tr></thead><tbody>{groups.data.groups.filter((group) => [group.name, group.purpose, group.memberExpression, group.assignedNodes.join(",")].join(" ").toLowerCase().includes(query.toLowerCase())).map((group) => <tr key={group.id}><td><strong>{group.name}</strong></td><td>{group.purpose || "未说明"}</td><td><code>{group.memberExpression || group.assignedNodes.join(",") || "未设置"}</code></td><td>{group.assignedNodes.length} 台</td><td><Status tone={group.assignedNodes.length ? "info" : "neutral"}>{group.assignedNodes.length ? "使用中" : "可删除"}</Status></td><td><div className="p-row-actions"><Button variant="ghost" onClick={() => setGroupEditor(group)}>编辑</Button><Button variant="ghost" disabled={group.assignedNodes.length > 0} onClick={() => setGroupDeleteTarget(group)}>删除</Button></div></td></tr>)}</tbody></table></div> : <EmptyState title="还没有节点组" description="创建 cpu、gpu、机柜或刀箱等自定义组后，可在新增节点时多选。" action={<Button variant="primary" onClick={() => setGroupEditor("new")}>创建节点组</Button>} />)}
    </Section>
    <Modal title={detail?.name || "节点详情"} description="来自 Confluent 的实时节点属性摘要" open={Boolean(detail)} onClose={() => setDetail(null)} footer={<>{detail?.bmc && detail.bmc !== "未配置" && <Button onClick={() => window.open(`https://${detail.bmc}`, "_blank", "noopener,noreferrer")}>打开 BMC Console</Button>}<Button variant="primary" onClick={() => setDetail(null)}>关闭</Button></>}>
      {detail && <dl className="p-detail-grid"><div><dt>节点状态</dt><dd><Status tone={detail.status === "在线" ? "success" : "warning"}>{detail.status}</Status></dd></div><div><dt>IP 地址</dt><dd>{detail.ip}</dd></div><div><dt>BMC 地址</dt><dd>{detail.bmc}</dd></div><div><dt>节点组</dt><dd>{detail.groups || "未设置"}</dd></div><div><dt>硬件型号</dt><dd>{detail.model}</dd></div><div><dt>位置</dt><dd>{detail.location}</dd></div><div><dt>部署 Profile</dt><dd>{detail.profile}</dd></div><div><dt>后端说明</dt><dd>{detail.backendNote}</dd></div></dl>}
    </Modal>
    <NodePlanModal open={Boolean(nodeEditor)} value={nodeEditor === "new" ? null : nodeEditor} workflows={workflows.data?.workflows || []} groups={groups.data?.groups || []} saving={saving} conflicts={nodeConflicts} onClose={() => { setNodeConflicts([]); setNodeEditor(null); }} onSubmit={saveNode} />
    <NodeGroupModal open={Boolean(groupEditor)} value={groupEditor === "new" ? null : groupEditor} saving={saving} onClose={() => setGroupEditor(null)} onSubmit={saveGroup} />
    <ProvisionNodeModal node={provisionNode} profiles={overview.data?.profiles || []} csrfToken={csrfToken} notify={notify} onClose={() => setProvisionNode(null)} onSuccess={() => { setProvisionNode(null); overview.refresh(); }} />
    <Modal title="确认删除节点组" description="已分配给节点的组会由后端阻止删除；空组删除后不会在重启时自动恢复。" open={Boolean(groupDeleteTarget)} onClose={() => !saving && setGroupDeleteTarget(null)} footer={<><Button onClick={() => setGroupDeleteTarget(null)} disabled={saving}>取消</Button><Button variant="danger" onClick={deleteGroup} loading={saving}>确认删除</Button></>}><p className="v2-delete-copy">确定删除节点组 <strong>{groupDeleteTarget?.name}</strong> 吗？</p></Modal>
  </div>;
}

function NodeGroupModal({ open, value, saving, onClose, onSubmit }: { open: boolean; value: NodeGroupRecord | null; saving: boolean; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  return <Modal title={value ? `编辑节点组 ${value.name}` : "新增节点组"} description="组名只能包含小写字母和数字，且不能与任何节点主机名同名。" open={open} onClose={onClose} footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant="primary" form="node-group-form" type="submit" loading={saving}>保存节点组</Button></>}>
    <form id="node-group-form" className="p-form-stack" onSubmit={onSubmit}>
      <Field label="节点组名" hint="例如 cpu、gpu、hpc、bc01；不允许空格、连字符或其他符号。"><input name="name" defaultValue={value?.name || ""} pattern="[a-z0-9]+" maxLength={63} required /></Field>
      <Field label="组用途"><input name="purpose" defaultValue={value?.purpose || ""} placeholder="例如 blade center 1 号刀箱" /></Field>
      <Field label="包含节点 / Confluent 节点范围" hint="可填写逗号分隔节点或范围，如 bc01n[01-16],login01。"><input name="memberExpression" defaultValue={value?.memberExpression || ""} placeholder="bc01n[01-16]" /></Field>
      {value?.assignedNodes.length ? <div className="p-inline-note"><Layers3 size={17} /><span>当前有 {value.assignedNodes.length} 个规划节点使用此组；改名会联动节点、脚本策略和 Confluent 组属性，删除仍受保护。</span></div> : null}
    </form>
  </Modal>;
}

function ProvisionNodeModal({ node, profiles, csrfToken, notify, onClose, onSuccess }: { node: NodePlan | null; profiles: string[]; csrfToken: string; notify: Notice; onClose: () => void; onSuccess: () => void }) {
  const [profile, setProfile] = useState("");
  const [gateway, setGateway] = useState("");
  const [ntpServers, setNtpServers] = useState("ntp.example.com");
  const [rootPassword, setRootPassword] = useState("");
  const [rootPasswordConfirm, setRootPasswordConfirm] = useState("");
  const [configureBmc, setConfigureBmc] = useState(true);
  const [bmcMethod, setBmcMethod] = useState("redfish");
  const [bmcUser, setBmcUser] = useState("");
  const [bmcPassword, setBmcPassword] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [previewed, setPreviewed] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (node) { setProfile(profiles[0] || ""); setConfigureBmc(Boolean(node.bmcAddress)); setConfirmText(""); setPreviewed(false); setWarnings([]); setRootPassword(""); setRootPasswordConfirm(""); setBmcUser(""); setBmcPassword(""); } }, [node, profiles]);
  const body = useCallback((execute: boolean) => node ? { nodeName: node.hostname, hostname: node.hostname, mac: node.pxeMac, ip: node.ipAddress, gateway, profile, groups: node.nodeGroup || "everything", netMethod: "static", ntpServers, sshTrustNodes: "everything", rootPassword, rootPasswordConfirm, bmcAddress: configureBmc ? node.bmcAddress : "", bmcMethod: configureBmc ? bmcMethod : "", bmcPrivilege: node.bmcPrivilege || "operator", bmcUser: configureBmc ? bmcUser : "", bmcPassword: configureBmc ? bmcPassword : "", allowUpdate: true, execute, confirmText } : {}, [node, gateway, profile, ntpServers, rootPassword, rootPasswordConfirm, configureBmc, bmcMethod, bmcUser, bmcPassword, confirmText]);
  async function preview() {
    setBusy(true);
    try { const payload = await apiRequest<{ success: true; warnings: string[] }>("/api/confluent/pxe/validate-node", { method: "POST", csrfToken, body: JSON.stringify(body(false)) }); setWarnings(payload.warnings || []); setPreviewed(true); notify("success", "节点属性已通过 Confluent 写入预检"); }
    catch (error) { setPreviewed(false); notify("error", error instanceof Error ? error.message : "预检失败"); } finally { setBusy(false); }
  }
  async function execute() {
    if (!node) return; setBusy(true);
    try { await apiRequest("/api/confluent/pxe/define-node", { method: "POST", csrfToken, body: JSON.stringify(body(true)) }); notify("success", `${node.hostname} 的节点属性和受保护凭据已写入 Confluent`); onSuccess(); }
    catch (error) { notify("error", error instanceof Error ? error.message : "Confluent 写入失败"); } finally { setBusy(false); }
  }
  return <Modal title={node ? `写入 Confluent：${node.hostname}` : "写入 Confluent"} description="规划数据与 root/BMC 凭据将通过 Confluent 受保护属性写入；密码不会进入平台数据库或响应。" open={Boolean(node)} onClose={onClose} width="860px" footer={<><Button onClick={onClose} disabled={busy}>取消</Button>{previewed ? <Button variant="primary" disabled={confirmText !== node?.hostname} loading={busy} onClick={execute}>确认写入 Confluent</Button> : <Button variant="primary" loading={busy} onClick={preview}>预检写入内容</Button>}</>}>
    {node && <div className="p-form-stack"><div className="p-detail-grid"><div><dt>主机名</dt><dd>{node.hostname}</dd></div><div><dt>规划 IP</dt><dd>{node.ipAddress}</dd></div><div><dt>PXE MAC</dt><dd><code>{node.pxeMac}</code></dd></div><div><dt>BMC/IPMI</dt><dd>{node.bmcAddress || "未配置"}</dd></div></div><div className="p-form-grid"><Field label="安装 Profile"><select value={profile} onChange={(event) => { setProfile(event.target.value); setPreviewed(false); }}><option value="">请选择</option>{profiles.map((item) => <option key={item}>{item}</option>)}</select></Field><Field label="网关（可选）"><input value={gateway} onChange={(event) => { setGateway(event.target.value); setPreviewed(false); }} placeholder="192.0.2.26" /></Field><Field label="NTP 服务器"><input value={ntpServers} onChange={(event) => { setNtpServers(event.target.value); setPreviewed(false); }} /></Field><Field label="root 密码" hint="至少 12 位，仅通过 HTTPS 提交到 Confluent。"><input type="password" value={rootPassword} onChange={(event) => { setRootPassword(event.target.value); setPreviewed(false); }} autoComplete="new-password" /></Field><Field label="确认 root 密码"><input type="password" value={rootPasswordConfirm} onChange={(event) => { setRootPasswordConfirm(event.target.value); setPreviewed(false); }} autoComplete="new-password" /></Field><div className="p-form-span"><label className="p-toggle"><input type="checkbox" checked={configureBmc} onChange={(event) => { setConfigureBmc(event.target.checked); setPreviewed(false); }} /><span />配置 BMC/IPMI 管理凭据</label></div>{configureBmc && <><Field label="BMC 协议"><select value={bmcMethod} onChange={(event) => { setBmcMethod(event.target.value); setPreviewed(false); }}><option value="redfish">Redfish</option><option value="ipmi">IPMI</option></select></Field><Field label="BMC 用户名"><input value={bmcUser} onChange={(event) => { setBmcUser(event.target.value); setPreviewed(false); }} autoComplete="off" /></Field><Field label="BMC 密码"><input type="password" value={bmcPassword} onChange={(event) => { setBmcPassword(event.target.value); setPreviewed(false); }} autoComplete="new-password" /></Field></>}</div>{warnings.length > 0 && <div className="p-warning-list">{warnings.map((warning) => <div key={warning}><AlertTriangle size={16} /><span>{warning}</span></div>)}</div>}{previewed && <Field label={`输入节点名 ${node.hostname} 确认写入`}><input value={confirmText} onChange={(event) => setConfirmText(event.target.value)} /></Field>}</div>}
  </Modal>;
}

const stages = [
  { title: "节点规划", subtitle: "主机、IP 与 PXE MAC" }, { title: "硬件就绪", subtitle: "BIOS、RAID 与 BMC" },
  { title: "安装配置", subtitle: "镜像、分区与脚本" }, { title: "小批测试", subtitle: "验证安装与网络" },
  { title: "分批部署", subtitle: "控制并发与进度" }, { title: "安装验收", subtitle: "基线检查与交付" }
];

function inferProfileMetadata(profileName: string) {
  const normalized = profileName.toLowerCase();
  const osFamily = normalized.includes("rocky") ? "rocky" : normalized.includes("alma") ? "alma" : normalized.includes("ubuntu") ? "ubuntu" : normalized.includes("sles") || normalized.includes("suse") ? "sles" : "rhel";
  const familyLabel = { rhel: "RHEL", rocky: "Rocky Linux", alma: "AlmaLinux", ubuntu: "Ubuntu", sles: "SLES" }[osFamily];
  const version = normalized.match(/\d+(?:[._-]\d+)?/)?.[0].replace(/[_-]/g, ".") || "";
  const arch = normalized.includes("aarch64") || normalized.includes("arm64") ? "aarch64" : "x86_64";
  return { name: `${familyLabel} ${version} ${arch}`, osFamily, version, arch, sourcePath: `/var/lib/confluent/public/os/${profileName}` };
}

export function DeploymentPage({ csrfToken, notify, go, initialView = "workflow" }: CommonProps & { initialView?: "workflow" | "images" | "templates" }) {
  const [view, setView] = useState<"workflow" | "images" | "templates">(initialView);
  const repositoryOnly = initialView !== "workflow";
  const [workflowModal, setWorkflowModal] = useState(false);
  const [nodeEditor, setNodeEditor] = useState(false);
  const [imageModal, setImageModal] = useState<{ mode: "create"; profileName: string } | { mode: "edit"; image: ImageRecord } | null>(null);
  const [isoImportOpen,setIsoImportOpen] = useState(false);
  const [templateModal, setTemplateModal] = useState<InstallTemplate | "new" | null>(null);
  const [templateClone, setTemplateClone] = useState<InstallTemplate | null>(null);
  const [templateCloneName, setTemplateCloneName] = useState("");
  const [templateView, setTemplateView] = useState<"list" | "cards">(() => {
    if (typeof window === "undefined") return "list";
    return window.localStorage.getItem("confluent-template-view") === "cards" ? "cards" : "list";
  });
  const [templateImageFilter, setTemplateImageFilter] = useState("all");
  const [importOpen, setImportOpen] = useState(false);
  const [csvContent, setCsvContent] = useState("");
  const [importPreview, setImportPreview] = useState<{ count: number; confirmText: string; missingGroups: string[]; preview: Array<Record<string, unknown>> } | null>(null);
  const [importConflicts, setImportConflicts] = useState<Array<{ row: number; message: string }>>([]);
  const [nodeConflicts, setNodeConflicts] = useState<string[]>([]);
  const [importConfirm, setImportConfirm] = useState("");
  const [materializeTemplate, setMaterializeTemplate] = useState<InstallTemplate | null>(null);
  const [materializePreview, setMaterializePreview] = useState<MaterializePreview | null>(null);
  const [materializeConfirm, setMaterializeConfirm] = useState("");
  const [profileDetail, setProfileDetail] = useState<ProfileDiagnostic | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ type: "image"; value: ImageRecord } | { type: "template"; value: InstallTemplate } | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const workflows = useApiResource<{ success: true; workflows: Workflow[] }>("/api/v2/platform/workflows");
  const [activeId, setActiveId] = useState("");
  const activeWorkflow = workflows.data?.workflows.find((item) => item.id === activeId) || workflows.data?.workflows[0];
  const nodesPath = activeWorkflow ? `/api/v2/platform/node-plans?workflowId=${encodeURIComponent(activeWorkflow.id)}` : "/api/v2/platform/node-plans?workflowId=none";
  const nodes = useApiResource<{ success: true; nodes: NodePlan[] }>(nodesPath, [activeWorkflow?.id]);
  const images = useApiResource<{ success: true; images: ImageRecord[] }>("/api/v2/platform/images");
  const templates = useApiResource<{ success: true; templates: InstallTemplate[] }>("/api/v2/platform/templates");
  const overview = useApiResource<Overview>("/api/v2/confluent/overview");
  const jobs = useApiResource<{ success: true; jobs: Job[] }>("/api/v2/platform/jobs");
  const groups = useApiResource<{ success: true; groups: NodeGroupRecord[] }>("/api/v2/platform/node-groups");

  useEffect(() => {
    window.localStorage.setItem("confluent-template-view",templateView);
  },[templateView]);

  async function createWorkflow(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); const form = new FormData(event.currentTarget);
    try {
      const payload = await apiRequest<{ success: true; workflow: Workflow }>("/api/v2/platform/workflows", { method: "POST", csrfToken, body: JSON.stringify({ name: form.get("name"), type: form.get("type") }) });
      setActiveId(payload.workflow.id); setWorkflowModal(false); workflows.refresh(); notify("success", "部署工作流已创建");
    } catch (error) { notify("error", error instanceof Error ? error.message : "创建失败"); } finally { setSaving(false); }
  }

  async function createNode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!activeWorkflow) return; const form = new FormData(event.currentTarget);
    const nodeGroups = form.getAll("nodeGroups").map(String); if (!nodeGroups.length) { notify("error", "请至少选择一个节点组"); return; }
    setNodeConflicts([]);
    setSaving(true);
    const body = { workflowId: activeWorkflow.id, hostname: form.get("hostname"), purpose: form.get("purpose"), nodeGroups, ipAddress: form.get("ipAddress"), pxeMac: form.get("pxeMac"), bmcAddress: form.get("bmcAddress"), bmcMethod: form.get("bmcMethod"), bmcUser: form.get("bmcUser"), bmcPassword: form.get("bmcPassword"), bmcPrivilege: form.get("bmcPrivilege"), rootPassword: form.get("rootPassword"), rootPasswordConfirm: form.get("rootPasswordConfirm"), bootMode: form.get("bootMode"), hardware: {} };
    try { await apiRequest("/api/v2/platform/node-plans", { method: "POST", csrfToken, body: JSON.stringify(body) }); setNodeConflicts([]); setNodeEditor(false); nodes.refresh(); notify("success", "节点规划和 IPMI 凭据已写入"); }
    catch (error) {
      if (error instanceof ApiError && error.code === "CREATE_ONLY_CONFLICT") setNodeConflicts(readConflictMessages(error));
      notify("error", error instanceof Error ? error.message : "保存失败");
    } finally { setSaving(false); }
  }

  async function updateWorkflow(patch: Partial<Workflow>) {
    if (!activeWorkflow) return;
    try { await apiRequest(`/api/v2/platform/workflows/${activeWorkflow.id}`, { method: "PUT", csrfToken, body: JSON.stringify(patch) }); workflows.refresh(); notify("success", "部署阶段已更新"); }
    catch (error) { notify("error", error instanceof Error ? error.message : "更新失败"); }
  }

  async function nextStage() {
    if (!activeWorkflow) return;
    if (activeWorkflow.currentStage === 1 && !nodes.data?.nodes.length) { notify("error", "至少规划一个节点后才能进入硬件检查"); return; }
    if (activeWorkflow.currentStage === 2 && nodes.data?.nodes.some((node) => !["bios", "raid", "bmc", "pxe"].every((key) => node.hardware[key] === true))) { notify("error", "仍有节点未完成 BIOS、RAID、BMC 或 PXE 检查"); return; }
    if (activeWorkflow.currentStage === 3 && !activeWorkflow.templateId) { notify("error", "请先为工作流选择安装模板"); return; }
    if (activeWorkflow.currentStage >= 6) { await updateWorkflow({ status: "completed" }); return; }
    await updateWorkflow({ currentStage: activeWorkflow.currentStage + 1 });
  }

  async function saveImage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); const form = new FormData(event.currentTarget);
    const body = Object.fromEntries(form.entries());
    const editing = imageModal?.mode === "edit" ? imageModal.image : null;
    try {
      await apiRequest(editing ? `/api/v2/platform/images/${editing.id}` : "/api/v2/platform/images", { method: editing ? "PUT" : "POST", csrfToken, body: JSON.stringify(body) });
      setImageModal(null); images.refresh(); notify("success", editing ? "镜像工作台信息已更新" : "Confluent 部署镜像已纳入工作台");
    }
    catch (error) { notify("error", error instanceof Error ? error.message : "保存失败"); } finally { setSaving(false); }
  }

  async function saveTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); const form = new FormData(event.currentTarget); const current = templateModal === "new" ? null : templateModal;
    const body = { name: form.get("name"), imageId: form.get("imageId"), installerType: form.get("installerType"), timezone: form.get("timezone"), partitioning: form.get("partitioning"), packages: String(form.get("packages") || "").split(/\r?\n|,/).map((item) => item.trim()).filter(Boolean), services: String(form.get("services") || "").split(/\r?\n|,/).map((item) => item.trim()).filter(Boolean), syncFiles: String(form.get("syncFiles") || "").split(/\r?\n/).map((item) => item.trim()).filter(Boolean), customConfig: form.get("customConfig") };
    try { await apiRequest(current ? `/api/v2/platform/templates/${current.id}` : "/api/v2/platform/templates", { method: current ? "PUT" : "POST", csrfToken, body: JSON.stringify(body) }); setTemplateModal(null); templates.refresh(); notify("success", current ? "安装模板已更新" : "安装模板已创建"); }
    catch (error) { notify("error", error instanceof Error ? error.message : "保存失败"); } finally { setSaving(false); }
  }

  function openTemplateClone(template: InstallTemplate) {
    const names = new Set((templates.data?.templates || []).map((item) => item.name));
    const baseName = `${template.name}-副本`;
    let name = baseName;
    let index = 2;
    while (names.has(name)) { name = `${baseName}-${index}`; index += 1; }
    setTemplateCloneName(name);
    setTemplateClone(template);
  }

  async function saveTemplateClone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!templateClone) return;
    const name = templateCloneName.trim();
    if (!name) { notify("error","请输入副本名称"); return; }
    setSaving(true);
    try {
      await apiRequest(`/api/v2/platform/templates/${templateClone.id}/clone`,{ method:"POST",csrfToken,body:JSON.stringify({ name }) });
      setTemplateClone(null); setTemplateCloneName(""); templates.refresh(); images.refresh();
      notify("success","安装模板副本已创建，可继续编辑后发布");
    } catch (error) { notify("error",error instanceof Error ? error.message : "模板复制失败"); }
    finally { setSaving(false); }
  }

  function downloadNodeTemplate() {
    const content = "主机名,用途,节点组,规划IP,PXE MAC,BMC/IPMI IP,IPMI用户,IPMI密码,root密码,IPMI协议,IPMI权限,启动模式\ncompute001,计算节点,\"compute,all\",192.0.2.101,02:00:00:00:01:01,198.51.100.101,,,,ipmi,operator,uefi\n";
    const url = URL.createObjectURL(new Blob([`\ufeff${content}`], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "confluent-node-plan-template.csv"; anchor.click(); URL.revokeObjectURL(url);
    notify("success", "节点规划 CSV 模板已生成");
  }

  async function previewImport() {
    if (!activeWorkflow || !csvContent) { notify("error", "请先选择 CSV 文件"); return; }
    setSaving(true); setImportConflicts([]);
    try { const payload = await apiRequest<{ success: true; count: number; confirmText: string; missingGroups: string[]; preview: Array<Record<string, unknown>> }>("/api/v2/platform/node-plans/import", { method: "POST", csrfToken, body: JSON.stringify({ workflowId: activeWorkflow.id, csv: csvContent }) }); setImportPreview(payload); notify(payload.missingGroups.length ? "info" : "success", payload.missingGroups.length ? `发现 ${payload.missingGroups.length} 个缺失节点组，请先一键添加` : `CSV 中 ${payload.count} 个节点已通过预检`); }
    catch (error) { setImportConflicts(readImportIssues(error)); notify("error", error instanceof Error ? error.message : "CSV 预检失败"); } finally { setSaving(false); }
  }

  async function createMissingGroups() {
    if (!importPreview?.missingGroups.length) return; setSaving(true);
    try { await apiRequest("/api/v2/platform/node-groups/bulk", { method: "POST", csrfToken, body: JSON.stringify({ names: importPreview.missingGroups }) }); groups.refresh(); notify("success", "缺失节点组已添加，正在重新预检"); await previewImport(); }
    catch (error) { notify("error", error instanceof Error ? error.message : "节点组创建失败"); } finally { setSaving(false); }
  }

  async function executeImport() {
    if (!activeWorkflow || !importPreview) return; setSaving(true);
    try { await apiRequest("/api/v2/platform/node-plans/import", { method: "POST", csrfToken, body: JSON.stringify({ workflowId: activeWorkflow.id, csv: csvContent, execute: true, confirmText: importConfirm }) }); setImportOpen(false); setImportPreview(null); setImportConflicts([]); setImportConfirm(""); setCsvContent(""); nodes.refresh(); notify("success", `已新增导入 ${importPreview.count} 个节点规划，未覆盖既有节点`); }
    catch (error) { setImportConflicts(readImportIssues(error)); notify("error", error instanceof Error ? error.message : "CSV 导入失败"); } finally { setSaving(false); }
  }

  async function confirmDelete() {
    if (!deleteTarget) return; setSaving(true);
    try {
      if (deleteTarget.type === "image") {
        await apiRequest(`/api/v2/platform/images/${deleteTarget.value.id}`, { method: "DELETE", csrfToken });
        images.refresh(); notify("success", "工作台镜像记录已移除，Confluent Profile 保持不变");
      } else {
        await apiRequest(`/api/v2/platform/templates/${deleteTarget.value.id}`, { method: "DELETE", csrfToken });
        templates.refresh(); images.refresh(); overview.refresh(); notify("success", "安装模板定义已删除，已生成的历史 Profile 保持不变");
      }
      setDeleteTarget(null);
      setDeleteConfirm("");
    } catch (error) { notify("error", error instanceof Error ? error.message : "删除失败"); }
    finally { setSaving(false); }
  }

  async function previewMaterialize(template: InstallTemplate) {
    setSaving(true);
    try { const payload = await apiRequest<MaterializePreview & { success: true }>(`/api/v2/platform/templates/${template.id}/materialize`, { method: "POST", csrfToken, body: "{}" }); setMaterializeTemplate(template); setMaterializePreview(payload); setMaterializeConfirm(""); }
    catch (error) { notify("error", error instanceof Error ? error.message : "物化预检失败"); } finally { setSaving(false); }
  }

  async function executeMaterialize() {
    if (!materializeTemplate) return; setSaving(true);
    try { const payload = await apiRequest<{ manifest: { deploymentProfile: string } }>(`/api/v2/platform/templates/${materializeTemplate.id}/materialize`, { method: "POST", csrfToken, body: JSON.stringify({ execute: true, confirmText: materializeConfirm }) }); notify("success", `已生成部署 Profile ${payload.manifest.deploymentProfile}`); setMaterializeTemplate(null); setMaterializePreview(null); templates.refresh(); overview.refresh(); }
    catch (error) { notify("error", error instanceof Error ? error.message : "安装模板发布失败"); } finally { setSaving(false); }
  }

  if (workflows.loading || nodes.loading || images.loading || templates.loading || overview.loading || jobs.loading || groups.loading) return <Loading label="正在加载部署工作台" />;
  const error = workflows.error || nodes.error || images.error || templates.error || overview.error || jobs.error || groups.error;
  if (error) return <ErrorState message={error} retry={() => { workflows.refresh(); nodes.refresh(); images.refresh(); templates.refresh(); overview.refresh(); jobs.refresh(); groups.refresh(); }} />;
  const blocking = activeWorkflow?.currentStage === 1 ? !nodes.data?.nodes.length : activeWorkflow?.currentStage === 2 ? nodes.data?.nodes.some((node) => !["bios", "raid", "bmc", "pxe"].every((key) => node.hardware[key] === true)) : activeWorkflow?.currentStage === 3 ? !activeWorkflow.templateId : false;
  const deploymentTitle = !activeWorkflow ? "集群部署" : activeWorkflow.type === "new_cluster" ? "新建集群部署" : activeWorkflow.type === "add_nodes" ? "集群扩容" : "系统重装/升级";
  const registeredProfiles = new Map((images.data?.images || []).map((image) => [image.profileName, image]));
  const diagnosticProfiles = new Map((overview.data?.profileDiagnostics || []).map((diagnostic) => [diagnostic.profile, diagnostic]));
  const profileRows = Array.from(new Set([...(overview.data?.profiles || []), ...(images.data?.images || []).map((image) => image.profileName)])).map((profileName) => {
    const inferred = inferProfileMetadata(profileName);
    const diagnostic = diagnosticProfiles.get(profileName) || {
      profile: profileName,
      directory: inferred.sourcePath,
      ready: false,
      format: "unknown" as const,
      installConfigSource: "missing" as const,
      installerType: "unknown" as const,
      installConfigPath: "",
      checks: { profileYaml: false, bootIpxe: false, installConfig: false, nativeProfile: false },
      repositoryChecks: [],
      errors: [{ code: "PROFILE_NOT_DISCOVERED", message: "该工作台记录未被当前 Confluent osdeploy 发现。", detail: inferred.sourcePath }],
      warnings: [],
      template: null,
      templates: [],
      templateCount: 0,
      templateState: "missing" as const
    };
    return { profileName, image: registeredProfiles.get(profileName), inferred, diagnostic };
  });
  const readyProfileRows = profileRows.filter((item) => item.diagnostic.ready);
  const blockedProfileRows = profileRows.filter((item) => !item.diagnostic.ready);
  const readyProfiles = readyProfileRows.map((item) => item.profileName);
  const unsyncedProfiles = readyProfileRows.filter((item) => !item.image).map((item) => item.profileName);
  const readyImages = (images.data?.images || []).filter((image) => readyProfiles.includes(image.profileName));
  const filteredTemplates = (templates.data?.templates || []).filter((template) => templateImageFilter === "all" || template.imageId === templateImageFilter);
  return <div className="p-page">
    <PageHeader
      eyebrow={repositoryOnly ? "安装资源仓库" : "裸金属操作系统交付"}
      title={repositoryOnly ? "系统镜像与安装模板" : deploymentTitle}
      description={repositoryOnly ? "统一管理基础系统镜像与多套安装模板；RHEL 系列使用 Kickstart，Ubuntu 使用 Autoinstall。" : "按规划、硬件检查、安装配置、小批测试、分批部署和验收完成整套 PXE 装机。"}
      actions={repositoryOnly ? undefined : <Button variant="primary" onClick={() => setWorkflowModal(true)} icon={<Plus size={16} />}>新建部署任务</Button>}
    />
    <div className="p-view-tabs p-view-tabs--strong">{!repositoryOnly && <button className={view === "workflow" ? "active" : ""} onClick={() => setView("workflow")}>部署任务</button>}<button className={view === "images" ? "active" : ""} onClick={() => setView("images")}>系统镜像 <span>{readyProfileRows.length}/{profileRows.length}</span></button><button className={view === "templates" ? "active" : ""} onClick={() => setView("templates")}>安装模板 <span>{templates.data?.templates.length || 0}</span></button></div>
    {view === "workflow" && (!activeWorkflow ? <div className="p-deployment-start">
      <Section title="选择部署场景" description="先说明本次任务的目的，后续六个阶段会自动采用对应的检查项和操作范围。" className="p-deployment-start__scenarios">
        <div className="p-scenario-grid">
          <button onClick={() => setWorkflowModal(true)}><Boxes size={22} /><div><strong>新建集群</strong><p>批量导入整套节点规划，从空白环境开始完成首次装机。</p></div><ChevronRight size={17} /></button>
          <button onClick={() => setWorkflowModal(true)}><Plus size={22} /><div><strong>扩容节点</strong><p>向现有集群新增计算、GPU、存储或管理节点。</p></div><ChevronRight size={17} /></button>
          <button onClick={() => setWorkflowModal(true)}><RefreshCw size={22} /><div><strong>重装 / 升级</strong><p>选择既有节点或节点组，切换系统版本或重建基础环境。</p></div><ChevronRight size={17} /></button>
        </div>
      </Section>
      <aside className="p-deployment-readiness"><header><h2>开始前准备</h2><Status tone={blockedProfileRows.length ? "warning" : "success"}>{blockedProfileRows.length ? `${blockedProfileRows.length} 个 Profile 阻断` : "资源已就绪"}</Status></header><dl><button onClick={() => go("nodes")}><dt>Confluent 节点</dt><dd>{overview.data?.nodes.length || 0} 台</dd></button><button onClick={() => setView("images")}><dt>可部署 Profile</dt><dd>{readyProfileRows.length} / {profileRows.length} 套</dd></button><button onClick={() => setView("templates")}><dt>工作台模板</dt><dd>{templates.data?.templates.length || 0} 套</dd></button><button onClick={() => go("automation")}><dt>安装自动化</dt><dd>脚本与策略</dd></button></dl><p><Info size={15} />未创建工作台模板不影响完整的 Confluent Profile 使用自带配置执行 PXE；工作台部署流程会额外要求选择模板。</p></aside>
      <div className="p-stage-preview">{stages.map((stage, index) => <div key={stage.title}><span>{index + 1}</span><strong>{stage.title}</strong><small>{stage.subtitle}</small>{index < stages.length - 1 && <ChevronRight size={16} />}</div>)}</div>
    </div> : <>
      <div className="p-workflow-switch"><div><Rocket size={18} /><select value={activeWorkflow.id} onChange={(event) => setActiveId(event.target.value)}>{workflows.data?.workflows.map((workflow) => <option key={workflow.id} value={workflow.id}>{workflow.name}</option>)}</select><Status tone={activeWorkflow.status === "completed" ? "success" : "info"}>{workflowLabel(activeWorkflow.type)}</Status></div><span>规划节点 {nodes.data?.nodes.length || 0} 台 · Profile {activeWorkflow.templateId ? "已绑定模板" : "待配置"}</span></div>
      <div className="p-stage-bar">{stages.map((stage, index) => { const number = index + 1; const locked = number > activeWorkflow.currentStage; const state = number < activeWorkflow.currentStage ? "done" : number === activeWorkflow.currentStage ? "active" : "pending"; return <button key={stage.title} className={state} disabled={locked} title={locked ? `请先完成“${stages[activeWorkflow.currentStage - 1].title}”阶段` : `打开“${stage.title}”阶段`} onClick={() => updateWorkflow({ currentStage: number })}><span>{state === "done" ? <CheckCircle2 size={18} /> : number}</span><div><strong>{stage.title}</strong><small>{locked ? "完成前序阶段后解锁" : stage.subtitle}</small></div>{number < stages.length && <ChevronRight size={17} />}</button>; })}</div>
      <WorkflowStage workflow={activeWorkflow} nodes={nodes.data?.nodes || []} templates={templates.data?.templates || []} jobs={jobs.data?.jobs || []} go={go} setNodeEditor={setNodeEditor} updateWorkflow={updateWorkflow} onImport={() => { setImportOpen(true); setImportPreview(null); setImportConflicts([]); }} onDownload={downloadNodeTemplate} />
      <div className="p-next-action"><div>{blocking ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}<span>{blocking ? "存在阻塞项，请处理后进入下一阶段。" : activeWorkflow.currentStage < 6 ? `本阶段条件已满足，可以进入“${stages[activeWorkflow.currentStage].title}”。` : "完成安装验收后可关闭工作流。"}</span></div><Button variant="primary" disabled={Boolean(blocking)} onClick={nextStage}>{activeWorkflow.currentStage < 6 ? `下一步：${stages[activeWorkflow.currentStage].title}` : "完成工作流"}<ChevronRight size={16} /></Button></div>
    </>)}
    {view === "images" && <Section title="Confluent 部署镜像" description="自动读取 osdeploy Profile，并检查启动文件、安装配置、固定网络和安装源；只有通过预检的 Profile 才能进入部署流程。" actions={<div className="p-section-actions"><Button onClick={() => setIsoImportOpen(true)} icon={<Upload size={16} />}>从 ISO 创建 Profile</Button><Button variant="primary" disabled={!unsyncedProfiles.length} onClick={() => setImageModal({ mode: "create", profileName: unsyncedProfiles[0] || "" })} icon={<RefreshCw size={16} />}>{unsyncedProfiles.length ? `登记可用 Profile（剩余 ${unsyncedProfiles.length}）` : "可用 Profile 均已登记"}</Button></div>}>
      <div className="p-resource-notice"><Database size={17} /><div><strong>基础 Profile 只承载系统镜像，一套镜像可以派生多套安装模板</strong><p>模板发布时复制生成独立部署 Profile，不覆盖基础镜像；不同磁盘分区、包清单和业务角色可以并行维护。</p></div><Status tone={blockedProfileRows.length ? "warning" : profileRows.length ? "success" : "danger"}>{profileRows.length ? `可部署 ${readyProfileRows.length} / 发现 ${profileRows.length}` : "未发现"}</Status></div>
      {profileRows.length ? <div className="p-table-wrap p-profile-table"><table><thead><tr><th>部署 Profile</th><th>PXE 状态</th><th>系统</th><th>安装配置来源</th><th>工作台模板</th><th>检查结论</th><th>操作</th></tr></thead><tbody>{profileRows.map(({ profileName, image, inferred, diagnostic }) => {
        const primaryFinding = diagnostic.errors[0] || diagnostic.warnings[0];
        const configLabel = diagnostic.installConfigSource === "confluent-default" ? `Confluent 默认 ${installerName(diagnostic.installerType)}` : diagnostic.installConfigSource === "profile-custom" ? `Profile 自定义 ${installerName(diagnostic.installerType)}` : "未识别到安装配置";
        const inspectLabel = diagnostic.ready ? "查看配置来源" : "查看问题";
        const unmanageTitle = image?.templateCount ? `该镜像仍被 ${image.templateCount} 套安装模板引用，请先处理模板` : "取消平台管理，不删除 Confluent Profile";
        const registerLabel = diagnostic.ready ? "纳入工作台" : "修复后可纳入工作台";
        return <tr key={profileName} className={diagnostic.ready ? "" : "p-row-blocked"}><td><strong>{profileName}</strong><small><code>{diagnostic.directory || image?.sourcePath || inferred.sourcePath}</code></small></td><td><Status tone={diagnostic.ready ? "success" : "danger"}>{diagnostic.ready ? "可部署" : "已阻断"}</Status></td><td>{image?.osFamily || inferred.osFamily} {image?.version || inferred.version}<small><code>{image?.arch || inferred.arch}</code></small></td><td><strong>{configLabel}</strong><small>{diagnostic.format === "confluent-native" ? "标准 Confluent Profile" : diagnostic.format === "legacy-custom" ? "旧式自定义 Profile" : "结构不完整"}</small></td><td>{diagnostic.templateCount ? <><strong>{diagnostic.templateCount} 套安装模板</strong><small>{diagnostic.templates.slice(0,2).map((item) => item.name).join("、")}{diagnostic.templateCount > 2 ? ` 等 ${diagnostic.templateCount} 套` : ""}</small><Status tone={diagnostic.templateState === "published" ? "success" : "warning"}>{diagnostic.templateState === "published" ? "已有可部署版本" : "均为草稿"}</Status></> : <><strong>未定义</strong><small>PXE 使用 Profile 自带配置</small></>}</td><td>{primaryFinding ? <><strong className={diagnostic.errors.length ? "p-text-danger" : ""}>{primaryFinding.message}</strong><small>{primaryFinding.detail || "打开检查结果查看详情"}</small></> : <><strong>检查通过</strong><small>{diagnostic.repositoryChecks.length} 个安装资源可访问</small></>}</td><td><div className="p-profile-row-actions"><button type="button" className="c-table-icon" aria-label={inspectLabel} title={inspectLabel} onClick={() => setProfileDetail(diagnostic)}><Eye size={16} /></button>{image && <button type="button" className="c-table-icon" aria-label="编辑镜像信息" title="编辑镜像信息" onClick={() => setImageModal({ mode: "edit", image })}><Pencil size={16} /></button>}{image && <button type="button" className="c-table-icon" aria-label="管理安装模板" title="管理安装模板" onClick={() => { setTemplateImageFilter(image.id); setView("templates"); }}><Layers3 size={16} /></button>}{image ? <button type="button" className="c-table-icon c-table-icon--danger" aria-label="取消管理" title={unmanageTitle} disabled={Boolean(image.templateCount)} onClick={() => { setDeleteConfirm(""); setDeleteTarget({ type: "image", value: image }); }}><Unlink size={16} /></button> : <button type="button" className="c-table-icon" aria-label={registerLabel} title={diagnostic.ready ? "纳入工作台管理" : "Profile 尚未通过检查，修复后才可纳入工作台"} disabled={!diagnostic.ready} onClick={() => setImageModal({ mode: "create", profileName })}><FolderPlus size={16} /></button>}</div></td></tr>;
      })}</tbody></table></div> : <EmptyState title="Confluent 中还没有部署 Profile" description="点击“从 ISO 创建 Profile”，选择已经上传到服务器的安装 ISO。创建完成后，本页会自动检查是否可用于 PXE。" action={<Button variant="primary" onClick={() => setIsoImportOpen(true)}>从 ISO 创建 Profile</Button>} />}
    </Section>}
    {view === "templates" && <Section title="安装模板" description="同一个基础镜像可以维护多套分区、包清单和业务基线；各系统使用对应的原生无人值守安装格式。" actions={<Button variant="primary" disabled={!readyProfiles.length} onClick={() => setTemplateModal("new")} icon={<Plus size={16} />}>新建模板</Button>}>
      <div className="p-template-toolbar"><label><span>基础镜像</span><select value={templateImageFilter} onChange={(event) => setTemplateImageFilter(event.target.value)}><option value="all">全部镜像</option>{(images.data?.images || []).map((image) => <option key={image.id} value={image.id}>{image.name}（{image.templateCount || 0} 套）</option>)}</select></label><div className="p-template-toolbar__meta"><span>显示 {filteredTemplates.length} / {templates.data?.templates.length || 0} 套模板</span><div className="p-template-view-toggle" role="group" aria-label="模板显示方式"><button type="button" aria-label="列表视图" aria-pressed={templateView === "list"} className={templateView === "list" ? "active" : ""} title="列表视图" onClick={() => setTemplateView("list")}><List size={15} /><span>列表</span></button><button type="button" aria-label="卡片视图" aria-pressed={templateView === "cards"} className={templateView === "cards" ? "active" : ""} title="卡片视图" onClick={() => setTemplateView("cards")}><LayoutGrid size={15} /><span>卡片</span></button></div></div></div>
      <div className="p-resource-notice p-template-boundary"><Layers3 size={17} /><div><strong>保存草稿不会改变现有 PXE 配置</strong><p>发布时复制基础 Profile，并把分区、软件包、服务、同步文件和脚本写入新的独立部署 Profile；基础镜像始终保持不变。</p></div><Status tone="info">一镜像多模板</Status></div>
      {filteredTemplates.length && templateView === "list" ? <div className="p-table-wrap p-template-table"><table><thead><tr><th>模板</th><th>基础镜像 / 安装器</th><th>Profile</th><th>配置摘要</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead><tbody>{filteredTemplates.map((template) => {
        const published = template.status === "published" && template.materializationStatus === "ready";
        const supported = installerPublisherReady(template.installerType);
        const referenceCount = (template.deploymentCount || 0) + (template.roleCount || 0);
        return <tr key={template.id}><td><strong>{template.name}</strong><small>版本 v{template.version}</small></td><td><strong>{template.imageName || "未登记镜像"}</strong><small>{installerName(template.installerType)} · {template.timezone}</small></td><td><span>基础：<code>{template.profileName}</code></span><small>部署：{template.deploymentProfileName ? <code>{template.deploymentProfileName}</code> : "尚未生成"}</small></td><td><span>软件包 {template.packages.length} · 服务 {template.services.length}</span><small>同步文件 {template.syncFiles.length} 项</small></td><td><Status tone={published ? "success" : template.materializationStatus === "failed" ? "danger" : "warning"}>{published ? "可用于 PXE" : template.materializationStatus === "failed" ? "生成失败" : "草稿，未生效"}</Status>{template.materializationError && <small className="p-text-danger">{template.materializationError}</small>}</td><td>{formatTime(template.updatedAt || "")}</td><td><div className="p-template-row-actions"><button type="button" className="c-table-icon" aria-label="编辑模板" title="编辑模板" onClick={() => setTemplateModal(template)}><Pencil size={15} /></button><button type="button" className="c-table-icon" aria-label={`另存为 ${template.name}`} title="另存为副本" onClick={() => openTemplateClone(template)}><Copy size={15} /></button><Button variant="ghost" disabled={!supported} title={supported ? "生成或更新独立部署 Profile" : `${installerName(template.installerType)} 发布器尚未验证`} onClick={() => previewMaterialize(template)}>{published ? "重新发布" : supported ? "发布" : "未开放"}</Button><button type="button" className="c-table-icon c-table-icon--danger" aria-label="删除模板" title={referenceCount ? `该模板仍被 ${template.deploymentCount || 0} 个部署任务和 ${template.roleCount || 0} 个节点角色引用` : "删除模板"} disabled={Boolean(referenceCount)} onClick={() => { setDeleteConfirm(""); setDeleteTarget({ type: "template", value: template }); }}><Trash2 size={15} /></button></div></td></tr>;
      })}</tbody></table></div> : null}
      {filteredTemplates.length && templateView === "cards" ? <div className="p-repository-grid p-template-grid">{filteredTemplates.map((template) => {
        const published = template.status === "published" && template.materializationStatus === "ready";
        const supported = installerPublisherReady(template.installerType);
        const referenceCount = (template.deploymentCount || 0) + (template.roleCount || 0);
        return <article className="p-template-card" key={template.id}><div><PackageCheck size={18} /><Status tone={published ? "success" : template.materializationStatus === "failed" ? "danger" : "warning"}>{published ? "可用于 PXE" : template.materializationStatus === "failed" ? "生成失败" : "草稿，未生效"}</Status></div><h3>{template.name}</h3><p>{template.imageName || template.profileName} · {installerName(template.installerType)} · v{template.version}</p><dl><dt>基础 Profile</dt><dd><code>{template.profileName}</code></dd><dt>部署 Profile</dt><dd>{template.deploymentProfileName ? <code>{template.deploymentProfileName}</code> : "尚未生成"}</dd><dt>配置</dt><dd>软件包 {template.packages.length} · 服务 {template.services.length} · 文件 {template.syncFiles.length}</dd></dl>{template.materializationError && <p className="p-text-danger">{template.materializationError}</p>}<div className="p-card-actions p-template-actions"><Button variant="ghost" icon={<Pencil size={14} />} onClick={() => setTemplateModal(template)}>编辑模板</Button><Button variant="ghost" icon={<Copy size={14} />} onClick={() => openTemplateClone(template)}>另存为</Button><Button variant="primary" disabled={!supported} title={supported ? "生成或更新独立部署 Profile" : `${installerName(template.installerType)} 发布器尚未验证`} onClick={() => previewMaterialize(template)}>{published ? "重新发布" : supported ? "发布模板" : "发布器未开放"}</Button><Button variant="danger" icon={<Trash2 size={14} />} disabled={Boolean(referenceCount)} title={referenceCount ? `该模板仍被 ${template.deploymentCount || 0} 个部署任务和 ${template.roleCount || 0} 个节点角色引用` : "删除平台模板定义，保留历史部署 Profile"} onClick={() => { setDeleteConfirm(""); setDeleteTarget({ type: "template", value: template }); }}>删除模板</Button></div></article>;
      })}</div> : null}
      {!filteredTemplates.length ? <EmptyState title={templateImageFilter === "all" ? "还没有安装模板" : "该镜像还没有安装模板"} description="创建模板后先保存为草稿，确认分区和包清单，再发布为独立部署 Profile。" action={<Button variant="primary" disabled={!readyProfiles.length} onClick={() => setTemplateModal("new")}>创建模板</Button>} /> : null}
    </Section>}
    <Modal title="新建部署工作流" description="选择业务场景后，进入统一的六阶段部署流程。" open={workflowModal} onClose={() => setWorkflowModal(false)} footer={<><Button onClick={() => setWorkflowModal(false)} disabled={saving}>取消</Button><Button form="workflow-form" type="submit" variant="primary" loading={saving}>创建并开始规划</Button></>}><form id="workflow-form" className="p-form-stack" onSubmit={createWorkflow}><Field label="工作流名称"><input name="name" placeholder="例如 2026Q3 GPU 集群首装" required /></Field><Field label="部署场景"><div className="p-choice-grid"><label><input type="radio" name="type" value="new_cluster" defaultChecked /><span><Boxes size={20} /><strong>新建集群</strong><small>从零规划整套节点</small></span></label><label><input type="radio" name="type" value="add_nodes" /><span><Plus size={20} /><strong>扩容节点</strong><small>向现有集群添加节点</small></span></label><label><input type="radio" name="type" value="reinstall_upgrade" /><span><RefreshCw size={20} /><strong>重装/升级</strong><small>批量切换操作系统版本</small></span></label></div></Field></form></Modal>
    <NodePlanModal open={nodeEditor} value={null} workflows={activeWorkflow ? [activeWorkflow] : []} groups={groups.data?.groups || []} saving={saving} conflicts={nodeConflicts} onClose={() => { setNodeConflicts([]); setNodeEditor(false); }} onSubmit={createNode} formId="deployment-node-form" />
    <ImageModal open={Boolean(imageModal)} value={imageModal?.mode === "edit" ? imageModal.image : null} selectedProfile={imageModal?.mode === "create" ? imageModal.profileName : ""} profiles={unsyncedProfiles} saving={saving} onClose={() => setImageModal(null)} onSubmit={saveImage} />
    <IsoImportModal open={isoImportOpen} csrfToken={csrfToken} notify={notify} onClose={() => setIsoImportOpen(false)} onCompleted={() => { overview.refresh(); images.refresh(); jobs.refresh(); }} />
    <TemplateModal value={templateModal === "new" ? null : templateModal} open={Boolean(templateModal)} images={templateModal && templateModal !== "new" ? images.data?.images || [] : readyImages} preferredImageId={templateImageFilter === "all" ? "" : templateImageFilter} saving={saving} onClose={() => setTemplateModal(null)} onSubmit={saveTemplate} />
    <Modal title={templateClone ? `另存为模板：${templateClone.name}` : "另存为模板"} description="复制当前模板配置和模板级脚本策略，生成独立草稿；原模板和现有 PXE Profile 不会改变。" open={Boolean(templateClone)} onClose={() => { if (!saving) { setTemplateClone(null); setTemplateCloneName(""); } }} width="620px" footer={<><Button onClick={() => { setTemplateClone(null); setTemplateCloneName(""); }} disabled={saving}>取消</Button><Button form="template-clone-form" type="submit" variant="primary" loading={saving}>创建副本</Button></>}>
      <form id="template-clone-form" className="p-form-stack" onSubmit={saveTemplateClone}><Field label="副本名称" hint="名称在当前集群内必须唯一，创建后可继续调整分区、软件包、服务和脚本。"><input aria-label="副本名称" value={templateCloneName} onChange={(event) => setTemplateCloneName(event.target.value)} required maxLength={120} autoFocus /></Field>{templateClone && <div className="p-template-copy-summary"><Copy size={18} /><div><strong>复制来源：{templateClone.name}</strong><span>{templateClone.imageName || templateClone.profileName} · {installerName(templateClone.installerType)} · 当前版本 v{templateClone.version}</span></div><Status tone="warning">副本为草稿</Status></div>}</form>
    </Modal>
    <Modal title={profileDetail ? `Profile 检查：${profileDetail.profile}` : "Profile 检查结果"} description="检查结果来自当前管理节点文件和安装资源探测，不会修改 Profile。" open={Boolean(profileDetail)} onClose={() => setProfileDetail(null)} width="860px" footer={<Button variant="primary" onClick={() => setProfileDetail(null)}>关闭</Button>}>
      {profileDetail && <div className="p-profile-diagnostic"><div className="p-diagnostic-summary"><Status tone={profileDetail.ready ? "success" : "danger"}>{profileDetail.ready ? "可安全部署" : "禁止部署"}</Status><div><strong>{profileDetail.installConfigSource === "confluent-default" ? `使用 Confluent 默认 ${installerName(profileDetail.installerType)}` : profileDetail.installConfigSource === "profile-custom" ? `使用 Profile 自定义 ${installerName(profileDetail.installerType)}` : "未识别到安装配置"}</strong><small>{profileDetail.installConfigPath || profileDetail.directory}</small></div></div><div className="p-table-wrap"><table><thead><tr><th>检查项</th><th>结果</th><th>说明</th></tr></thead><tbody><tr><td>profile.yaml</td><td><Status tone={profileDetail.checks.profileYaml ? "success" : "danger"}>{profileDetail.checks.profileYaml ? "存在" : "缺失"}</Status></td><td>Profile 元数据</td></tr><tr><td>boot.ipxe</td><td><Status tone={profileDetail.checks.bootIpxe ? "success" : "danger"}>{profileDetail.checks.bootIpxe ? "存在" : "缺失"}</Status></td><td>PXE 启动入口</td></tr><tr><td>安装配置</td><td><Status tone={profileDetail.checks.installConfig ? "success" : "danger"}>{profileDetail.checks.installConfig ? "已识别" : "未识别"}</Status></td><td>{profileDetail.installConfigPath || "未找到 Kickstart、Autoinstall 或 AutoYaST"}</td></tr><tr><td>标准 Profile 结构</td><td><Status tone={profileDetail.checks.nativeProfile ? "success" : "warning"}>{profileDetail.checks.nativeProfile ? "是" : "否"}</Status></td><td>{profileDetail.checks.nativeProfile ? "包含 manifest、partitioning 和 packagelist" : "按旧式自定义 Profile 检查"}</td></tr></tbody></table></div>{profileDetail.errors.length > 0 && <div className="p-diagnostic-findings"><h3>阻断问题</h3>{profileDetail.errors.map((finding) => <div className="danger" key={`${finding.code}-${finding.detail}`}><AlertTriangle size={16} /><div><strong>{finding.message}</strong><small>{finding.detail || finding.code}</small></div></div>)}</div>}{profileDetail.warnings.length > 0 && <div className="p-diagnostic-findings"><h3>提示</h3>{profileDetail.warnings.map((finding) => <div key={`${finding.code}-${finding.detail}`}><Info size={16} /><div><strong>{finding.message}</strong><small>{finding.detail || finding.code}</small></div></div>)}</div>}{profileDetail.repositoryChecks.length > 0 && <div className="p-diagnostic-repositories"><h3>安装资源</h3>{profileDetail.repositoryChecks.map((check) => <div key={check.url}><Status tone={check.ok ? "success" : "danger"}>{check.ok ? "可访问" : "不可访问"}</Status><code>{check.url}</code><span>{check.status || "连接失败"}</span></div>)}</div>}</div>}
    </Modal>
    <Modal title="导入节点规划 CSV" description="导入只新增节点，绝不覆盖已有规划或真实 Confluent 节点；系统会先完成全部唯一性和凭据校验。" open={importOpen} onClose={() => { setImportOpen(false); setImportConflicts([]); }} width="960px" footer={<><Button onClick={() => { setImportOpen(false); setImportConflicts([]); }} disabled={saving}>取消</Button>{importPreview?.missingGroups.length ? <Button variant="primary" loading={saving} onClick={createMissingGroups}>一键添加 {importPreview.missingGroups.length} 个节点组</Button> : importPreview ? <Button variant="primary" loading={saving} disabled={importConfirm !== importPreview.confirmText} onClick={executeImport}>确认新增 {importPreview.count} 个节点</Button> : <Button variant="primary" loading={saving} disabled={!csvContent} onClick={previewImport}>预检 CSV</Button>}</>}>
      <div className="p-form-stack"><Field label="CSV 文件" hint="只新增、不覆盖。主机名、业务 IP、PXE MAC、IPMI/BMC IP 重复，或主机名与节点组同名时，整批停止且不会调用 Confluent。文件可包含 IPMI/root 密码，但只能通过 HTTPS 上传；响应、数据库和审计日志不会保存明文。"><input type="file" accept=".csv,text/csv" onChange={(event) => { const file = event.target.files?.[0]; if (!file) return; file.text().then((content) => { setCsvContent(content); setImportPreview(null); setImportConflicts([]); setImportConfirm(""); }); }} /></Field>{importConflicts.length ? <div className="p-warning-list">{importConflicts.map((conflict, index) => <div key={`${conflict.row}-${index}`}><AlertTriangle size={16} /><span>第 {conflict.row} 行：{conflict.message}</span></div>)}</div> : null}{importPreview && <>{importPreview.missingGroups.length ? <div className="p-warning-list"><div><AlertTriangle size={16} /><span>以下组尚不存在：{importPreview.missingGroups.join("、")}。确认后可一键添加到节点组管理。</span></div></div> : <div className="p-import-summary"><CheckCircle2 size={18} /><span>已通过 {importPreview.count} 行校验，以下显示前 {Math.min(importPreview.preview.length, 100)} 行预览。</span></div>}<div className="p-table-wrap"><table><thead><tr><th>行</th><th>主机名</th><th>规划 IP</th><th>PXE MAC</th><th>BMC/IPMI</th><th>凭据</th><th>节点组</th></tr></thead><tbody>{importPreview.preview.map((row, index) => <tr key={index}><td>{String(row.row)}</td><td>{String(row.hostname)}</td><td>{String(row.ipAddress)}</td><td><code>{String(row.pxeMac)}</code></td><td>{String(row.bmcAddress || "未设置")}</td><td><Status tone={row.bmcCredentialProvided && row.rootCredentialProvided ? "success" : "danger"}>{row.bmcCredentialProvided && row.rootCredentialProvided ? "完整" : "缺失"}</Status></td><td>{Array.isArray(row.nodeGroups) ? row.nodeGroups.join(",") : "未分组"}</td></tr>)}</tbody></table></div>{!importPreview.missingGroups.length && <Field label={`输入节点数量 ${importPreview.confirmText} 确认新增`}><input value={importConfirm} onChange={(event) => setImportConfirm(event.target.value)} /></Field>}</>}</div>
    </Modal>
    <Modal title={materializeTemplate ? `发布安装模板：${materializeTemplate.name}` : "发布安装模板"} description="平台会复制基础 Profile，并生成一个独立的 PXE 部署 Profile；不会覆盖基础镜像。" open={Boolean(materializeTemplate)} onClose={() => !saving && setMaterializeTemplate(null)} width="960px" footer={<><Button onClick={() => setMaterializeTemplate(null)} disabled={saving}>取消</Button><Button variant="primary" loading={saving} disabled={!materializePreview || materializeConfirm !== materializePreview.manifest.deploymentProfile} onClick={executeMaterialize}>确认生成部署 Profile</Button></>}>
      {materializeTemplate && materializePreview && <div className="p-form-stack"><div className="p-import-summary"><CheckCircle2 size={18} /><span>{materializePreview.message}</span></div><div className="p-template-profile-flow"><div><span>基础 Profile（只读）</span><code>{materializePreview.manifest.sourceProfile}</code></div><ChevronRight size={20} /><div><span>新部署 Profile</span><code>{materializePreview.manifest.deploymentProfile}</code></div></div><div className="p-check-grid"><div><span>安装器</span><strong>{installerName(materializePreview.manifest.installerType)}</strong></div><div><span>时区</span><strong>{materializePreview.manifest.timezone}</strong></div><div><span>软件包</span><strong>{materializePreview.manifest.packages.length} 项</strong></div><div><span>服务 / 同步文件</span><strong>{materializePreview.manifest.services.length} / {materializePreview.manifest.syncFiles.length} 项</strong></div></div>{materializePreview.manifest.scripts.length ? <div className="p-table-wrap"><table><thead><tr><th>脚本</th><th>阶段</th><th>执行范围</th><th>策略来源</th><th>校验和</th></tr></thead><tbody>{materializePreview.manifest.scripts.map((script) => <tr key={`${script.stage}-${script.slug}`}><td>{script.slug}</td><td>{script.stage}</td><td>{script.targetMode === "nodes" ? `指定节点 ${script.nodes?.length || 0} 台` : "模板全局"}{script.nodes?.length ? <small>{script.nodes.slice(0, 6).join("、")}{script.nodes.length > 6 ? ` 等 ${script.nodes.length} 台` : ""}</small> : null}</td><td><small>{script.scopes?.join("、") || "template"}</small></td><td><code>{script.checksum.slice(0, 16)}...</code></td></tr>)}</tbody></table></div> : <EmptyState title="模板未分配脚本" description="部署 Profile 仍会写入分区、包清单、服务和同步文件配置。" />}<Field label={`输入新部署 Profile 名称 ${materializePreview.manifest.deploymentProfile} 确认`}><input value={materializeConfirm} onChange={(event) => setMaterializeConfirm(event.target.value)} autoComplete="off" /></Field><div className="p-warning-list"><div><AlertTriangle size={16} /><span>发布会创建或更新上方的新部署 Profile；同名旧版本会先备份。后续节点装机必须选择这个新 Profile，基础 Profile 不会被修改。</span></div></div></div>}
    </Modal>
    <Modal title={deleteTarget?.type === "image" ? "取消管理系统镜像" : "删除安装模板"} description={deleteTarget?.type === "image" ? "只移除平台中的镜像管理记录，不会删除 Confluent Profile、ISO 或已分发内容。" : "删除平台中的模板定义和版本；已经生成的历史部署 Profile 不会自动删除。"} open={Boolean(deleteTarget)} onClose={() => { if (!saving) { setDeleteTarget(null); setDeleteConfirm(""); } }} footer={<><Button onClick={() => { setDeleteTarget(null); setDeleteConfirm(""); }} disabled={saving}>取消</Button><Button variant="danger" onClick={confirmDelete} disabled={!deleteTarget || deleteConfirm !== deleteTarget.value.name} loading={saving}>{deleteTarget?.type === "image" ? "确认取消管理" : "确认删除模板"}</Button></>}>
      {deleteTarget && <div className="p-form-stack"><p className="v2-delete-copy">正在处理：<strong>{deleteTarget.value.name}</strong><br />{deleteTarget.type === "image" ? "如需重新管理，后续可再次从 Confluent Profile 纳入。" : "如需清理已经生成的部署 Profile，请通过受控的 Profile 清理流程单独处理。"}</p><Field label={`输入名称 ${deleteTarget.value.name} 确认`}><input value={deleteConfirm} onChange={(event) => setDeleteConfirm(event.target.value)} autoComplete="off" /></Field></div>}
    </Modal>
  </div>;
}

function WorkflowStage({ workflow, nodes, templates, jobs, go, setNodeEditor, updateWorkflow, onImport, onDownload }: { workflow: Workflow; nodes: NodePlan[]; templates: InstallTemplate[]; jobs: Job[]; go: (page: PageKey) => void; setNodeEditor: (open: boolean) => void; updateWorkflow: (patch: Partial<Workflow>) => Promise<void>; onImport: () => void; onDownload: () => void }) {
  const [plannerQuery, setPlannerQuery] = useState("");
  const [plannerGroup, setPlannerGroup] = useState("all");
  const [plannerPage, setPlannerPage] = useState(1);
  const plannerGroups = useMemo(() => Array.from(new Set(nodes.flatMap((node) => node.nodeGroups))).sort(), [nodes]);
  const filteredNodes = useMemo(() => nodes.filter((node) => (plannerGroup === "all" || node.nodeGroups.includes(plannerGroup)) && [node.hostname, node.purpose, node.nodeGroups.join(","), node.ipAddress, node.pxeMac, node.bmcAddress].join(" ").toLowerCase().includes(plannerQuery.toLowerCase())), [nodes, plannerGroup, plannerQuery]);
  const pageSize = 10;
  const plannerPages = Math.max(1, Math.ceil(filteredNodes.length / pageSize));
  const visibleNodes = filteredNodes.slice((Math.min(plannerPage, plannerPages) - 1) * pageSize, Math.min(plannerPage, plannerPages) * pageSize);
  useEffect(() => { if (plannerPage > plannerPages) setPlannerPage(plannerPages); }, [plannerPage, plannerPages]);
  if (workflow.currentStage === 1) return <div className="p-stage-layout"><Section title="节点规划" description="先规划主机名、用途、节点组、IP、PXE MAC 和 BMC。" actions={<><Button icon={<Upload size={16} />} onClick={onImport}>导入 CSV</Button><Button onClick={onDownload}>下载模板</Button><Button variant="primary" onClick={() => setNodeEditor(true)} icon={<Plus size={16} />}>新增节点</Button></>}>
    {nodes.length ? <><div className="p-planner-note"><Info size={15} /><span>PXE MAC 是规划与装机绑定的唯一身份；新增和导入前会检查主机名、节点组名、业务 IP、PXE MAC 与 IPMI IP 冲突。</span></div><div className="p-planner-toolbar"><label className="p-search"><Search size={15} /><input value={plannerQuery} onChange={(event) => { setPlannerQuery(event.target.value); setPlannerPage(1); }} placeholder="搜索主机名、IP、PXE MAC 或 BMC" /></label><select value={plannerGroup} onChange={(event) => { setPlannerGroup(event.target.value); setPlannerPage(1); }}><option value="all">全部节点组</option>{plannerGroups.map((group) => <option key={group}>{group}</option>)}</select><span>共 {filteredNodes.length} 个节点</span></div>{visibleNodes.length ? <div className="p-table-wrap"><table><thead><tr><th>主机名</th><th>用途</th><th>节点组</th><th>规划 IP</th><th>PXE MAC（唯一标识）</th><th>BMC/IPMI</th><th>启动模式</th><th>校验</th></tr></thead><tbody>{visibleNodes.map((node) => <tr key={node.id}><td><strong>{node.hostname}</strong></td><td>{node.purpose || "未设置"}</td><td><div className="p-tags">{node.nodeGroups.map((group) => <span key={group}>{group}</span>)}</div></td><td>{node.ipAddress}</td><td><code>{node.pxeMac}</code></td><td>{node.bmcAddress || "未设置"}</td><td>{node.bootMode.toUpperCase()}</td><td><Status tone={node.bmcCredentialConfigured && !node.validation.warnings?.length ? "success" : "warning"}>{node.bmcCredentialConfigured ? node.validation.warnings?.length ? `${node.validation.warnings.length} 个提醒` : "通过" : "IPMI 未就绪"}</Status></td></tr>)}</tbody></table></div> : <EmptyState title="没有匹配节点" description="请调整搜索词或节点组筛选。" />}<div className="p-pagination"><span>第 {Math.min(plannerPage, plannerPages)} / {plannerPages} 页</span><Button disabled={plannerPage <= 1} onClick={() => setPlannerPage((page) => Math.max(1, page - 1))}>上一页</Button><Button disabled={plannerPage >= plannerPages} onClick={() => setPlannerPage((page) => Math.min(plannerPages, page + 1))}>下一页</Button></div></> : <EmptyState title="尚未规划节点" description="添加节点前会检查主机名、节点组名、业务 IP、PXE MAC 和 IPMI IP。" action={<Button variant="primary" onClick={() => setNodeEditor(true)}>新增节点</Button>} />}
  </Section><PlanningSummary nodes={nodes} /></div>;
  if (workflow.currentStage === 2) return <Section title="硬件就绪检查" description="该阶段记录人工完成的 BIOS、RAID、BMC 和 PXE 基础准备；未全部确认时阻止进入安装配置。"><div className="p-readiness-grid">{nodes.map((node) => { const checks = [node.hardware.bios, node.hardware.raid, node.hardware.bmc, node.hardware.pxe]; const ready = checks.every(Boolean); return <article key={node.id}><div><Server size={18} /><Status tone={ready ? "success" : "warning"}>{ready ? "已就绪" : `${checks.filter(Boolean).length}/4`}</Status></div><strong>{node.hostname}</strong><p>{node.bmcAddress || "BMC 未设置"}</p><ul><li className={node.hardware.bios ? "done" : ""}>BIOS 性能策略</li><li className={node.hardware.raid ? "done" : ""}>RAID 与安装盘</li><li className={node.hardware.bmc ? "done" : ""}>BMC 连通和权限</li><li className={node.hardware.pxe ? "done" : ""}>PXE 网卡和顺序</li></ul></article>; })}</div><div className="p-inline-note"><Wrench size={17} /><span>硬件检查结果可在“节点 → 规划节点 → 编辑”中逐台维护，避免批量误标。</span><Button onClick={() => go("nodes")}>打开节点规划</Button></div></Section>;
  if (workflow.currentStage === 3) {
    const deployableTemplates = templates.filter((template) => template.status === "published" && template.materializationStatus === "ready" && template.deploymentProfileName);
    return <Section title="选择安装配置" description="这里只显示已经生成独立部署 Profile 的模板；草稿不会进入真实 PXE 部署。">{deployableTemplates.length ? <div className="p-template-select">{deployableTemplates.map((template) => <label key={template.id} className={workflow.templateId === template.id ? "selected" : ""}><input type="radio" name="template" checked={workflow.templateId === template.id} onChange={() => updateWorkflow({ templateId: template.id })} /><PackageCheck size={20} /><div><strong>{template.name}</strong><span>{template.deploymentProfileName}</span><small>{installerName(template.installerType)} · {template.timezone} · {template.packages.length} 个软件包 · {template.services.length} 个服务</small></div><Status tone="success">可用于 PXE</Status></label>)}</div> : <EmptyState title="没有可部署的安装模板" description="先在模板仓库创建草稿并发布，系统会生成独立的部署 Profile。" action={<Button onClick={() => go("deployment")}>打开模板仓库</Button>} />}</Section>;
  }
  if (workflow.currentStage === 4) return <><Section title="小批测试" description="先选 1-3 台代表性节点验证 PXE、网络、软件包和脚本，再允许大规模部署。"><div className="p-gate"><ShieldCheck size={28} /><div><strong>建议测试门槛</strong><p>至少包含一种硬件型号和一个目标节点组；安装完成后验证 hostname、固定 IP、SSH、NTP、日志、YUM 源及脚本结果。</p></div><Button variant="primary" onClick={() => go("operations")}>预览小批重装</Button></div></Section><DeploymentMonitorPanel nodes={nodes} /></>;
  if (workflow.currentStage === 5) return <><Section title="分批部署" description="使用 Confluent 真实目标范围和 Profile 执行批量重装，所有操作先预览再确认。"><div className="p-gate"><Rocket size={28} /><div><strong>{nodes.length} 个规划节点等待分批部署</strong><p>推荐按节点组或机柜分批，先 5 台、再 20 台，确认无异常后逐步扩大并发。</p></div><Button variant="primary" onClick={() => go("operations")}>进入批量操作</Button></div></Section><DeploymentMonitorPanel nodes={nodes} /></>;
  return <><Section title="安装验收" description="确认节点已启动、SSH 可达、基础服务与自动化脚本执行完成。">{jobs.length ? <div className="p-job-list">{jobs.slice(0, 8).map((job) => <button key={job.id} onClick={() => go("operations")}><Status tone={jobTone(job.status)}>{job.status}</Status><div><strong>{job.name}</strong><small>{job.target.expression} · {job.message}</small></div><span>{job.progress}%</span></button>)}</div> : <EmptyState title="没有可验收的部署任务" description="完成小批测试或分批部署后，任务记录会出现在这里。" />}</Section><DeploymentMonitorPanel nodes={nodes} /></>;
}

type MonitorData = { target: string; generatedAt: string; deployment: { rows: Array<{ node: string; state: string; profile: string; detail: string; progress: number | null }> }; logs: Array<{ node: string; available: boolean; message?: string; files: Array<{ name: string; modifiedAt: string; size: number; tail: string }> }> };

function DeploymentMonitorPanel({ nodes }: { nodes: NodePlan[] }) {
  const suggested = nodes[0]?.nodeGroups[0] || nodes[0]?.hostname || "";
  const [target, setTarget] = useState(suggested);
  const [data, setData] = useState<MonitorData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function load() {
    if (!target.trim()) { setError("请输入要监控的节点或节点组。"); return; }
    setLoading(true); setError("");
    try { setData(await apiRequest<{ success: true } & MonitorData>(`/api/v2/platform/deployment-monitor?target=${encodeURIComponent(target.trim())}`)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "监控数据读取失败"); } finally { setLoading(false); }
  }
  return <Section title="安装监控" description="合并 Confluent nodedeploy 状态和管理节点收到的 rsyslog 日志，定位安装阶段、脚本和卡点。" actions={<div className="p-monitor-actions"><input value={target} onChange={(event) => setTarget(event.target.value)} placeholder="节点或节点组" /><Button loading={loading} onClick={load} icon={<RefreshCw size={15} />}>读取状态</Button></div>}>
    {error && <ErrorState message={error} retry={load} />}
    {!error && !data && <EmptyState title="尚未读取安装状态" description="输入小批测试节点或当前部署批次，读取真实部署状态和集中日志。" />}
    {data && <div className="p-monitor-grid"><div><h3>部署状态</h3>{data.deployment.rows.length ? <div className="p-table-wrap"><table><thead><tr><th>节点</th><th>状态</th><th>Profile</th><th>详情</th></tr></thead><tbody>{data.deployment.rows.map((row) => <tr key={row.node}><td><strong>{row.node}</strong></td><td><Status tone={row.state === "completed" ? "success" : row.state === "failed" ? "danger" : row.state === "installing" ? "info" : "warning"}>{row.state}</Status></td><td>{row.profile || "--"}</td><td>{row.detail || "--"}</td></tr>)}</tbody></table></div> : <EmptyState title="没有部署状态" description="目标节点当前没有 pending 或 applied Profile。" />}</div><div><h3>集中日志</h3><div className="p-log-list">{data.logs.map((entry) => <details key={entry.node}><summary><strong>{entry.node}</strong><Status tone={entry.available ? "success" : "neutral"}>{entry.available ? `${entry.files.length} 个日志` : "暂无日志"}</Status></summary>{entry.files.length ? entry.files.map((file) => <div key={file.name}><header><span>{file.name}</span><small>{formatTime(file.modifiedAt)}</small></header><pre>{file.tail || "日志为空"}</pre></div>) : <p>{entry.message}</p>}</details>)}</div></div></div>}
  </Section>;
}

function PlanningSummary({ nodes }: { nodes: NodePlan[] }) {
  const ready = nodes.filter((node) => ["bios", "raid", "bmc", "pxe"].every((key) => node.hardware[key] === true)).length;
  const warningCount = nodes.reduce((sum, node) => sum + (node.validation.warnings?.length || 0), 0);
  return <aside className="p-summary"><h2>规划摘要</h2><dl><div><dt>规划节点</dt><dd>{nodes.length}</dd></div><div><dt>硬件就绪</dt><dd className="success">{ready}</dd></div><div><dt>待检查</dt><dd>{nodes.length - ready}</dd></div><div><dt>校验提醒</dt><dd className={warningCount ? "warning" : "success"}>{warningCount}</dd></div></dl><hr /><h3>下一步检查</h3><ul><li>BIOS 性能与虚拟化策略</li><li>RAID 模式与安装磁盘</li><li>BMC 连通、账号和权限</li><li>UEFI/Legacy 与模板一致</li><li>PXE 网卡 MAC 和启动顺序</li></ul></aside>;
}

function IsoImportModal({ open,csrfToken,notify,onClose,onCompleted }: { open: boolean; csrfToken: string; notify: Notice; onClose: () => void; onCompleted: () => void }) {
  const [candidates,setCandidates] = useState<IsoCandidate[]>([]);
  const [scanPaths,setScanPaths] = useState<string[]>([]);
  const [libraryPath,setLibraryPath] = useState("/var/lib/confluent-ui/iso");
  const [browserRoots,setBrowserRoots] = useState<string[]>([]);
  const [browserOpen,setBrowserOpen] = useState(false);
  const [browserDirectory,setBrowserDirectory] = useState("");
  const [browserParent,setBrowserParent] = useState<string | null>(null);
  const [browserEntries,setBrowserEntries] = useState<IsoBrowserEntry[]>([]);
  const [browserSelectedPath,setBrowserSelectedPath] = useState("");
  const [browserLoading,setBrowserLoading] = useState(false);
  const [browserError,setBrowserError] = useState("");
  const [selectedPath,setSelectedPath] = useState("");
  const [customName,setCustomName] = useState("");
  const [preflight,setPreflight] = useState<IsoPreflight | null>(null);
  const [job,setJob] = useState<IsoImportState | null>(null);
  const [confirmText,setConfirmText] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");

  const loadStatus = useCallback(async (jobId: string) => {
    const payload = await apiRequest<{ success:true; job:IsoImportState }>(`/api/v2/platform/iso-imports/${jobId}`);
    setJob(payload.job);
    return payload.job;
  },[]);

  const loadCandidates = useCallback(async () => {
    setBusy(true); setError("");
    try {
      const payload = await apiRequest<{ success:true; candidates:IsoCandidate[]; scanPaths:string[]; libraryPath:string; browserRoots:string[]; activeJob:ActiveIsoImportJob | null }>("/api/v2/platform/iso-imports/candidates");
      setCandidates(payload.candidates || []); setScanPaths(payload.scanPaths || []);
      setLibraryPath(payload.libraryPath || "/var/lib/confluent-ui/iso"); setBrowserRoots(payload.browserRoots || []);
      setSelectedPath((current) => payload.candidates.some((item) => item.path === current) ? current : payload.candidates[0]?.path || "");
      if (payload.activeJob?.id) await loadStatus(payload.activeJob.id);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "ISO 列表读取失败。"); }
    finally { setBusy(false); }
  },[loadStatus]);

  useEffect(() => {
    if (!open) return;
    setCandidates([]); setScanPaths([]); setLibraryPath("/var/lib/confluent-ui/iso"); setBrowserRoots([]); setBrowserOpen(false); setBrowserDirectory(""); setBrowserParent(null); setBrowserEntries([]); setBrowserSelectedPath(""); setBrowserError(""); setSelectedPath(""); setCustomName(""); setPreflight(null); setJob(null); setConfirmText(""); setError("");
    void loadCandidates();
  },[open,loadCandidates]);

  useEffect(() => {
    if (!open || !job || !["queued","running"].includes(job.status)) return;
    const timer = window.setInterval(() => {
      void loadStatus(job.jobId).then((state) => {
        if (state.status === "completed") { notify("success",state.message || "Confluent Profile 已生成"); onCompleted(); }
        if (state.status === "failed") notify("error",state.message || "ISO 导入失败");
      }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "任务状态读取失败。"));
    },1500);
    return () => window.clearInterval(timer);
  },[open,job?.jobId,job?.status,loadStatus,notify,onCompleted]);

  async function browseDirectory(directory = libraryPath) {
    setBrowserOpen(true); setBrowserSelectedPath(""); setBrowserLoading(true); setBrowserError("");
    try {
      const payload = await apiRequest<IsoBrowserListing>(`/api/v2/platform/iso-imports/browser?path=${encodeURIComponent(directory)}`);
      setBrowserDirectory(payload.directory); setBrowserParent(payload.parent); setBrowserEntries(payload.entries || []);
      setLibraryPath(payload.libraryPath || libraryPath); setBrowserRoots(payload.browserRoots || browserRoots);
    } catch (reason) { setBrowserError(reason instanceof Error ? reason.message : "服务器目录读取失败。"); }
    finally { setBrowserLoading(false); }
  }

  function chooseBrowserIso(entry: IsoBrowserEntry) {
    setCandidates((current) => current.some((item) => item.path === entry.path) ? current : [{ path:entry.path,name:entry.name,size:entry.size,modifiedAt:entry.modifiedAt },...current]);
    setSelectedPath(entry.path); setPreflight(null); setConfirmText(""); setError(""); setBrowserOpen(false);
    notify("success",`已选择 ${entry.name}，下一步将执行 Confluent 预检`);
  }

  async function checkIso() {
    if (!selectedPath) { setError("请先选择服务器上的 ISO 文件。"); return; }
    setBusy(true); setError(""); setPreflight(null); setConfirmText("");
    try {
      const payload = await apiRequest<{ success:true; preflight:IsoPreflight }>("/api/v2/platform/iso-imports/preflight",{ method:"POST",csrfToken,body:JSON.stringify({ isoPath:selectedPath }) });
      setPreflight(payload.preflight);
      notify(payload.preflight.ready ? "success" : "info",payload.preflight.ready ? "ISO 已通过 Confluent 导入预检" : "ISO 当前不能导入，请处理阻断项");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "ISO 预检失败。"); }
    finally { setBusy(false); }
  }

  async function startImport() {
    if (!preflight?.ready) return;
    setBusy(true); setError("");
    try {
      const payload = await apiRequest<{ success:true; job:IsoImportState }>("/api/v2/platform/iso-imports",{ method:"POST",csrfToken,body:JSON.stringify({ isoPath:selectedPath,customName:customName.trim(),confirmText }) });
      setJob(payload.job); notify("success","ISO 导入任务已启动，可关闭窗口转到后台执行");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "ISO 导入任务启动失败。"); }
    finally { setBusy(false); }
  }

  const running = Boolean(job && ["queued","running"].includes(job.status));
  const expectedConfirm = customName.trim().toLowerCase() || preflight?.confirmText || "";
  const selectedBrowserIso = browserEntries.find((entry) => entry.type === "iso" && entry.path === browserSelectedPath) || null;
  const footer = job ? <><Button onClick={onClose}>{running ? "转到后台" : "关闭"}</Button>{job.status === "completed" && <Button variant="primary" onClick={() => { onCompleted(); onClose(); }}>刷新 Profile 列表</Button>}{job.status === "failed" && <Button variant="primary" loading={busy} onClick={checkIso}>重新检查</Button>}</>
    : <><Button onClick={onClose} disabled={busy}>取消</Button>{preflight?.ready ? <Button variant="primary" loading={busy} disabled={confirmText !== expectedConfirm} onClick={startImport}>确认导入并创建 Profile</Button> : <Button variant="primary" loading={busy} disabled={!selectedPath} onClick={checkIso}>{preflight ? "重新检查 ISO" : "检查 ISO"}</Button>}</>;

  return <>
    <Modal title="从 ISO 创建 Confluent Profile" description="选择管理服务器上的完整安装 ISO；平台先调用 osdeploy 预检，再在后台导入发行版并创建默认 Profile。" open={open} onClose={onClose} width="900px" footer={footer}>
      <div className="p-form-stack p-iso-import">
        <div className="p-modal-notice"><HardDrive size={18} /><div><strong>默认 ISO 库：{libraryPath}</strong><p>页面会自动读取默认路径中的 ISO；服务器文件浏览器只选择文件，不上传或复制大文件。</p></div></div>
        {!job && <Field label="镜像模板名称（可选）" hint="留空时使用 Confluent 自动识别的名称；自定义名称只能包含小写字母、数字、点、下划线和连字符。"><input value={customName} onChange={(event) => { setCustomName(event.target.value.toLowerCase()); setConfirmText(""); }} pattern="[a-z0-9][a-z0-9._-]{1,63}" placeholder="例如 rhel-9.4-x86_64" disabled={busy} /></Field>}
        {!job && <section className="p-iso-library" aria-labelledby="iso-library-title">
          <header className="p-iso-library__header">
            <div><span>镜像文件</span><h3 id="iso-library-title">默认路径中的镜像文件</h3><p>选择一个已扫描的 ISO；如果列表中没有需要的文件，可浏览服务器其他目录。</p></div>
            <div><Button icon={<RefreshCw size={15} />} loading={busy && !preflight} onClick={loadCandidates}>刷新镜像</Button><Button icon={<FolderSearch size={15} />} disabled={busy} onClick={() => void browseDirectory(libraryPath)}>浏览服务器</Button></div>
          </header>
          <div className="p-iso-import__paths"><span>扫描路径</span>{scanPaths.map((item) => <code key={item}>{item}</code>)}</div>
          {busy && !candidates.length && !preflight ? <Loading label="正在扫描默认路径中的 ISO" /> : candidates.length ? <div className="p-iso-candidate-list" role="radiogroup" aria-label="默认路径中的镜像文件">
            {candidates.map((item) => <label key={item.path} className={`p-iso-candidate ${selectedPath === item.path ? "p-iso-candidate--selected" : ""}`}>
              <input type="radio" name="iso-candidate" value={item.path} checked={selectedPath === item.path} disabled={busy} onChange={() => { setSelectedPath(item.path); setPreflight(null); setConfirmText(""); setError(""); }} />
              <span className="p-iso-candidate__icon"><HardDrive size={18} /></span>
              <span className="p-iso-candidate__content"><strong>{item.name}</strong><small>{item.path}</small></span>
              <span className="p-iso-candidate__meta"><b>{formatBytes(item.size)}</b><small>{formatTime(item.modifiedAt)}</small></span>
            </label>)}
          </div> : !error && <EmptyState title="默认路径中没有 ISO" description={`尚未在 ${libraryPath} 扫描到完整安装镜像，可刷新列表或使用右上角“浏览服务器”选择其他目录。`} />}
        </section>}
        {error && <div className="p-warning-list"><div><AlertTriangle size={16} /><span>{error}</span></div></div>}
        {preflight && !job && <div className="p-iso-preflight"><div className="p-diagnostic-summary"><Status tone={preflight.ready ? "success" : "danger"}>{preflight.ready ? "允许导入" : "禁止导入"}</Status><div><strong>{preflight.detectedDistribution || "未识别发行版"}</strong><small>{preflight.detectedCategory || "未知系统类型"} · {preflight.isoName}</small></div></div><div className="p-check-grid"><div><span>目标目录</span><strong><code>{preflight.targetDirectory || "未识别"}</code></strong></div><div><span>ISO 大小</span><strong>{formatBytes(preflight.isoSize)}</strong></div><div><span>预计所需空间</span><strong>{formatBytes(preflight.requiredBytes)}</strong></div><div><span>当前可用空间</span><strong>{formatBytes(preflight.availableBytes)}</strong></div></div>{preflight.errors.length > 0 && <div className="p-diagnostic-findings"><h3>阻断问题</h3>{preflight.errors.map((item) => <div className="danger" key={item}><AlertTriangle size={16} /><div><strong>{item}</strong><small>处理后重新检查，系统不会在阻断状态下执行导入。</small></div></div>)}</div>}{preflight.warnings.length > 0 && <div className="p-warning-list">{preflight.warnings.map((item) => <div key={item}><Info size={16} /><span>{item}</span></div>)}</div>}{preflight.ready && <Field label={`输入 ${expectedConfirm} 确认导入`} hint="导入会解包 ISO、创建发行版目录和默认 Profile。"><input value={confirmText} onChange={(event) => setConfirmText(event.target.value)} autoComplete="off" /></Field>}</div>}
        {job && <div className="p-iso-job"><div><Status tone={job.status === "completed" ? "success" : job.status === "failed" ? "danger" : "info"}>{job.status === "completed" ? "创建完成" : job.status === "failed" ? "导入失败" : "正在导入"}</Status><strong>{job.message}</strong><span>{job.progress}%</span></div><div className="p-iso-job__track"><i style={{ width:`${Math.max(0,Math.min(100,job.progress))}%` }} /></div>{job.profiles.length > 0 && <div className="p-import-summary"><CheckCircle2 size={18} /><span>已生成 Profile：{job.profiles.join("、")}</span></div>}<p>生成 Profile 后，系统会继续检查 boot.ipxe、无人值守安装配置和安装资源；只有显示“可部署”时才可用于 PXE 安装。</p></div>}
      </div>
    </Modal>
    <Modal title="选择服务器中的 ISO" description={`当前目录：${browserDirectory || libraryPath}。仅显示目录和 ISO 文件。`} open={open && browserOpen && !job} onClose={() => setBrowserOpen(false)} width="760px" layerClassName="c-modal-layer--nested" footer={<><Button onClick={() => setBrowserOpen(false)} disabled={browserLoading}>取消</Button><Button variant="primary" disabled={!selectedBrowserIso || browserLoading} onClick={() => selectedBrowserIso && chooseBrowserIso(selectedBrowserIso)}>使用此镜像</Button></>}>
      <div className="p-server-browser p-server-browser--modal" aria-label="服务器 ISO 文件浏览器">
        <div className="p-server-browser__toolbar"><Button icon={<Home size={14} />} disabled={browserLoading || browserDirectory === libraryPath} onClick={() => void browseDirectory(libraryPath)}>默认 ISO 库</Button><Button icon={<ArrowLeft size={14} />} disabled={browserLoading || !browserParent} onClick={() => browserParent && void browseDirectory(browserParent)}>上一级</Button>{browserRoots.includes("/") && <Button variant="ghost" disabled={browserLoading || browserDirectory === "/"} onClick={() => void browseDirectory("/")}>服务器根目录</Button>}<span>选中 ISO 后点击“使用此镜像”</span></div>
        {browserError && <ErrorState message={browserError} retry={() => void browseDirectory(browserDirectory || libraryPath)} />}
        {browserLoading ? <Loading label="正在读取服务器目录" /> : !browserError && <div className="p-server-browser__list">{browserEntries.map((entry) => entry.type === "directory" ? <button type="button" key={entry.path} className="p-server-browser__entry" aria-label={`${entry.name}，目录`} onClick={() => void browseDirectory(entry.path)}><Folder size={17} /><span><strong>{entry.name}</strong><small>目录</small></span><ChevronRight size={15} /></button> : <button type="button" key={entry.path} className={`p-server-browser__entry p-server-browser__entry--iso ${browserSelectedPath === entry.path ? "p-server-browser__entry--selected" : ""}`} aria-label={`${entry.name}，选择`} aria-pressed={browserSelectedPath === entry.path} onClick={() => setBrowserSelectedPath(entry.path)}><HardDrive size={17} /><span><strong>{entry.name}</strong><small>{formatBytes(entry.size)} · {formatTime(entry.modifiedAt)}</small></span><b>{browserSelectedPath === entry.path ? "已选择" : "选择"}</b></button>)}{!browserEntries.length && <EmptyState title="当前目录没有可选内容" description="此处没有子目录或 ISO 文件，请返回上一级或切换到默认 ISO 库。" />}</div>}
      </div>
    </Modal>
  </>;
}

function ImageModal({ open, value, selectedProfile, profiles, saving, onClose, onSubmit }: { open: boolean; value: ImageRecord | null; selectedProfile: string; profiles: string[]; saving: boolean; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  const inferred = inferProfileMetadata(value?.profileName || selectedProfile || profiles[0] || "");
  const profileName = value?.profileName || selectedProfile || profiles[0] || "";
  const sourcePath = value?.sourcePath || inferred.sourcePath;
  const compatibilityLocked = Boolean(value?.templateCount);
  return <Modal title={value ? `编辑系统镜像：${value.name}` : "纳入 Confluent 部署镜像"} description={value ? "修改平台中的显示名称、版本和校验信息；不会改名、移动或覆盖实际 Confluent Profile。" : "把 osdeploy 已存在的 Profile 纳入工作台管理，不会重新导入 ISO，也不会修改 Profile 文件。"} open={open} onClose={onClose} width="760px" footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant="primary" type="submit" form="image-form" loading={saving}>{value ? "保存镜像信息" : "纳入工作台"}</Button></>}>
    <form key={value?.id || profileName} id="image-form" className="p-form-grid" onSubmit={onSubmit}>
      <div className="p-form-span p-modal-notice"><HardDrive size={18} /><div><strong>{value ? "实际 Profile 保持只读" : "已从 Confluent 识别部署 Profile"}</strong><p>{value ? "模板引用期间，系统类型和处理器架构也会锁定，避免模板与基础镜像不兼容。" : "工作台只补充系统名称、版本和架构，Profile 目录由服务端按实际名称定位。"}</p></div></div>
      <div className="p-form-span"><Field label="Confluent 部署 Profile" hint="这是 nodedeploy 最终使用的 Profile 名称，纳入后不能在工作台改名。"><input name="profileName" required readOnly value={profileName} /></Field></div>
      <Field label="工作台显示名称"><input name="name" required defaultValue={value?.name || inferred.name} placeholder="例如 RHEL 8.9 x86_64" /></Field>
      <Field label="系统类型" hint={compatibilityLocked ? `已有 ${value?.templateCount} 套安装模板引用，不能更改系统类型。` : undefined}><select name="osFamily" defaultValue={value?.osFamily || inferred.osFamily} disabled={compatibilityLocked}><option value="rhel">RHEL</option><option value="rocky">Rocky Linux</option><option value="alma">AlmaLinux</option><option value="ubuntu">Ubuntu</option><option value="sles">SLES</option></select>{compatibilityLocked && <input type="hidden" name="osFamily" value={value?.osFamily || inferred.osFamily} />}</Field>
      <Field label="系统版本"><input name="version" required defaultValue={value?.version || inferred.version} placeholder="例如 8.9" /></Field>
      <Field label="处理器架构" hint={compatibilityLocked ? `已有 ${value?.templateCount} 套安装模板引用，不能更改架构。` : undefined}><select name="arch" defaultValue={value?.arch || inferred.arch} disabled={compatibilityLocked}><option value="x86_64">x86_64</option><option value="aarch64">aarch64</option></select>{compatibilityLocked && <input type="hidden" name="arch" value={value?.arch || inferred.arch} />}</Field>
      <div className="p-form-span"><Field label="内容校验值（可选）" hint="可记录 ISO、仓库或 Profile 清单的 SHA256，用于版本追溯。"><input name="checksum" defaultValue={value?.checksum || ""} placeholder="sha256:..." /></Field></div>
      <div className="p-form-span"><Field label="Profile 目录" hint="由服务端根据 Profile 名称定位，只读且不会通过此表单修改。"><input name="sourcePath" required readOnly value={sourcePath} /></Field></div>
    </form>
  </Modal>;
}

function TemplateModal({ value, open, images, preferredImageId, saving, onClose, onSubmit }: { value: InstallTemplate | null; open: boolean; images: ImageRecord[]; preferredImageId?: string; saving: boolean; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  const [imageId,setImageId] = useState("");
  const [partitioning,setPartitioning] = useState("");
  const [packages,setPackages] = useState("");
  const [services,setServices] = useState("");
  const [syncFiles,setSyncFiles] = useState("");
  const [customConfig,setCustomConfig] = useState("");
  const selectedImage = images.find((image) => image.id === imageId) || images[0];
  const installerType = value?.installerType || selectedImage?.installerType || "kickstart";
  useEffect(() => {
    if (!open) return;
    const selected = value?.imageId || images.find((image) => image.id === preferredImageId)?.id || images[0]?.id || "";
    const type = value?.installerType || images.find((image) => image.id === selected)?.installerType || "kickstart";
    const defaults = installerDefaults(type);
    setImageId(selected);
    setPartitioning(value?.partitioning || defaults.partitioning);
    setPackages(value?.packages.join("\n") || defaults.packages);
    setServices(value?.services.join("\n") || "sshd\nchronyd\nrsyslog");
    setSyncFiles(value?.syncFiles.join("\n") || "/etc/hosts");
    setCustomConfig(value?.customConfig || "");
  },[open,value?.id,preferredImageId,images]);
  function changeImage(nextId: string) {
    setImageId(nextId);
    const type = images.find((image) => image.id === nextId)?.installerType || "kickstart";
    const defaults = installerDefaults(type);
    setPartitioning(defaults.partitioning);
    setPackages(defaults.packages);
    setCustomConfig("");
  }
  const partitionHint = installerType === "autoinstall" ? "Autoinstall storage YAML 片段" : installerType === "autoyast" ? "AutoYaST XML 分区片段" : installerType === "preseed" ? "Debian Installer d-i 分区指令" : "Kickstart 分区指令";
  const customLabel = installerType === "autoinstall" ? "Autoinstall 高级补充" : installerType === "autoyast" ? "AutoYaST 高级补充" : installerType === "preseed" ? "Preseed 高级补充" : "Kickstart 补充内容";
  return <Modal title={value ? `编辑安装模板：${value.name}` : "新建安装模板"} description="一个基础镜像可以创建多套安装模板；保存只产生草稿，发布后才生成独立的 PXE 部署 Profile。" open={open} onClose={onClose} width="960px" footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant="primary" type="submit" form="template-form" loading={saving}>保存草稿</Button></>}>
    <form id="template-form" className="p-form-grid p-template-form" onSubmit={onSubmit}>
      <div className="p-form-span p-template-form__context"><div><strong>基础镜像只读</strong><span>模板不会覆盖 {selectedImage?.profileName || "基础 Profile"}，发布时复制为独立部署 Profile。</span></div><Status tone="info">{installerName(installerType)}</Status></div>
      <Field label="模板名称"><input name="name" required defaultValue={value?.name || ""} placeholder="例如 GPU 节点 LVM 标准模板" /></Field>
      <Field label="基础系统镜像" hint={value ? "已有模板不能更换基础镜像；如需换镜像，请新建模板。" : `当前镜像已有 ${selectedImage?.templateCount || 0} 套模板`}><select name="imageId" required value={imageId} disabled={Boolean(value)} onChange={(event) => changeImage(event.target.value)}><option value="">请选择基础镜像</option>{images.map((image) => <option key={image.id} value={image.id}>{image.name} · {installerName(image.installerType)} · {image.templateCount || 0} 套模板</option>)}</select>{value && <input type="hidden" name="imageId" value={imageId} />}</Field>
      <input type="hidden" name="installerType" value={installerType} />
      <Field label="基础 Confluent Profile"><input readOnly value={selectedImage?.profileName || value?.profileName || ""} /></Field>
      <Field label="安装器类型"><input readOnly value={installerName(installerType)} /></Field>
      <Field label="操作系统时区"><input name="timezone" required defaultValue={value?.timezone || "Asia/Shanghai"} placeholder="Asia/Shanghai" /></Field>
      <Field label="版本状态"><div className="p-readonly-state"><Status tone={value?.status === "published" ? "success" : "warning"}>{value?.status === "published" ? "已发布版本，保存后转为新草稿" : "草稿，尚未用于 PXE"}</Status><span>发布操作会单独生成部署 Profile。</span></div></Field>
      <div className="p-form-span"><Field label="磁盘分区策略" hint={partitionHint}><textarea name="partitioning" required rows={7} value={partitioning} onChange={(event) => setPartitioning(event.target.value)} /></Field></div>
      <Field label="安装软件包" hint="每行一个包或包组；不同模板可采用不同软件栈"><textarea name="packages" required rows={7} value={packages} onChange={(event) => setPackages(event.target.value)} /></Field>
      <Field label="安装后启用服务" hint="每行一个 systemd 服务名"><textarea name="services" rows={7} value={services} onChange={(event) => setServices(event.target.value)} /></Field>
      <Field label="同步文件" hint="每行一个绝对路径，由 Confluent syncfiles 分发"><textarea name="syncFiles" rows={5} value={syncFiles} onChange={(event) => setSyncFiles(event.target.value)} /></Field>
      <Field label={customLabel} hint="禁止写入密码、令牌或私钥；凭据使用 Confluent 受保护属性。"><textarea name="customConfig" rows={5} value={customConfig} onChange={(event) => setCustomConfig(event.target.value)} /></Field>
    </form>
  </Modal>;
}

export function AutomationPage({ csrfToken, notify, go }: CommonProps) {
  const [tab, setTab] = useState<"repository" | "policies" | "runs">("repository");
  const [scriptModal, setScriptModal] = useState(false);
  const [policyEditor, setPolicyEditor] = useState<ScriptPolicy | "new" | null>(null);
  const [scanModal, setScanModal] = useState(false);
  const [scanPath, setScanPath] = useState("/opt/confluent-script-library");
  const [scanFiles, setScanFiles] = useState<Array<{ path: string; name: string; language: "bash" | "python"; size: number; modifiedAt: string }>>([]);
  const [editScript, setEditScript] = useState<ScriptRecord | null>(null);
  const [versionScript, setVersionScript] = useState<ScriptRecord | null>(null);
  const [confirmAction, setConfirmAction] = useState<
    { type: "policy"; policy: ScriptPolicy } |
    { type: "script"; script: ScriptRecord } |
    { type: "import"; file: typeof scanFiles[number]; name: string; slug: string; stage: string; category: string } |
    null
  >(null);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const scripts = useApiResource<{ success: true; scripts: ScriptRecord[] }>("/api/v2/platform/scripts");
  const policies = useApiResource<{ success: true; policies: ScriptPolicy[] }>("/api/v2/platform/script-policies");
  const jobs = useApiResource<{ success: true; jobs: Job[] }>("/api/v2/platform/jobs");
  const automationOverview = useApiResource<Overview>("/api/v2/confluent/overview");
  const automationGroups = useApiResource<{ success: true; groups: NodeGroupRecord[] }>("/api/v2/platform/node-groups");

  async function createScript(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); const form = new FormData(event.currentTarget);
    const body = { name: form.get("name"), slug: form.get("slug"), category: form.get("category"), language: form.get("language"), stage: form.get("stage"), description: form.get("description"), content: form.get("content"), riskLevel: form.get("riskLevel") };
    try { await apiRequest("/api/v2/platform/scripts", { method: "POST", csrfToken, body: JSON.stringify(body) }); setScriptModal(false); scripts.refresh(); notify("success", "脚本草稿已创建并通过语法检查"); }
    catch (error) { const details = error instanceof ApiError && typeof error.details === "object" ? error.message : error instanceof Error ? error.message : "保存失败"; notify("error", details); } finally { setSaving(false); }
  }

  async function publishLatest(script: ScriptRecord) {
    try {
      const latest = script.latestVersion || (await apiRequest<{ success: true; versions: ScriptVersion[] }>(`/api/v2/platform/scripts/${script.id}/versions`)).versions[0]; if (!latest) throw new Error("脚本没有可发布版本");
      await apiRequest(`/api/v2/platform/scripts/${script.id}/publish`, { method: "POST", csrfToken, body: JSON.stringify({ versionId: latest.id }) }); scripts.refresh(); notify("success", `${script.name} 已发布 v${latest.version}`);
    } catch (error) { notify("error", error instanceof Error ? error.message : "发布失败"); }
  }

  async function savePolicy(payload: ScriptPolicyPayload) {
    setSaving(true);
    const editing=policyEditor && policyEditor !== "new" ? policyEditor : null;
    try {
      await apiRequest(editing ? `/api/v2/platform/script-policies/${editing.id}` : "/api/v2/platform/script-policies",{ method:editing ? "PUT" : "POST",csrfToken,body:JSON.stringify(payload) });
      setPolicyEditor(null); policies.refresh(); notify("success",editing ? "脚本策略已更新，正在应用到 PXE 部署 Profile" : "脚本策略已创建，正在应用到 PXE 部署 Profile");
    } catch (error) { notify("error",error instanceof Error ? error.message : "策略保存失败"); }
    finally { setSaving(false); }
  }

  function deletePolicy(policy:ScriptPolicy) { setConfirmAction({ type:"policy",policy }); }

  async function applyPolicies() {
    setApplying(true);
    try { const result=await apiRequest<{ success:true;message:string }>("/api/v2/platform/script-policies/apply",{ method:"POST",csrfToken,body:"{}" }); policies.refresh(); notify("success",result.message); }
    catch (error) { policies.refresh(); notify("error",error instanceof Error ? error.message : "策略应用失败"); }
    finally { setApplying(false); }
  }

  async function scanRepository() {
    setSaving(true);
    try { const payload = await apiRequest<{ success: true; files: typeof scanFiles }>("/api/v2/platform/scripts/scan", { method: "POST", csrfToken, body: JSON.stringify({ path: scanPath }) }); setScanFiles(payload.files); notify("success", `识别到 ${payload.files.length} 个候选脚本`); }
    catch (error) { notify("error", error instanceof Error ? error.message : "扫描失败"); } finally { setSaving(false); }
  }

  function importScanned(file: typeof scanFiles[number]) {
    const base = file.name.replace(/\.(?:sh|py)$/i, "");
    const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 63) || `imported-${Date.now()}`;
    const stage = /pre\.d/.test(file.path) ? "pre" : /firstboot\.d/.test(file.path) ? "firstboot" : "post";
    const category = stage === "pre" ? "prescript" : "postscript";
    setConfirmAction({ type: "import", file, name: base, slug, stage, category });
  }

  async function updateScriptMetadata(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!editScript) return; setSaving(true); const form = new FormData(event.currentTarget);
    try { await apiRequest(`/api/v2/platform/scripts/${editScript.id}`, { method: "PUT", csrfToken, body: JSON.stringify({ name: form.get("name"), slug: form.get("slug"), category: form.get("category"), language: editScript.language, stage: form.get("stage"), description: form.get("description") }) }); setEditScript(null); scripts.refresh(); notify("success", "脚本信息已更新"); }
    catch (error) { notify("error", error instanceof Error ? error.message : "更新失败"); } finally { setSaving(false); }
  }

  async function createScriptVersion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!versionScript) return; setSaving(true); const form = new FormData(event.currentTarget);
    try { await apiRequest(`/api/v2/platform/scripts/${versionScript.id}/versions`, { method: "POST", csrfToken, body: JSON.stringify({ content: form.get("content"), riskLevel: form.get("riskLevel"), timeoutSeconds: Number(form.get("timeoutSeconds") || 900) }) }); setVersionScript(null); scripts.refresh(); notify("success", "新脚本版本已保存，复核后可发布"); }
    catch (error) { notify("error", error instanceof Error ? error.message : "版本创建失败"); } finally { setSaving(false); }
  }

  function deleteScript(script: ScriptRecord) { setConfirmAction({ type: "script", script }); }

  async function executeConfirmedAction() {
    if (!confirmAction) return; setSaving(true);
    try {
      if (confirmAction.type === "policy") {
        await apiRequest(`/api/v2/platform/script-policies/${confirmAction.policy.id}`, { method: "DELETE", csrfToken });
        policies.refresh(); notify("success", "脚本策略已删除，正在刷新受影响的 PXE 部署 Profile");
      } else if (confirmAction.type === "script") {
        await apiRequest(`/api/v2/platform/scripts/${confirmAction.script.id}`, { method: "DELETE", csrfToken });
        scripts.refresh(); policies.refresh(); notify("success", "脚本及其版本已删除");
      } else {
        await apiRequest("/api/v2/platform/scripts/import", { method: "POST", csrfToken, body: JSON.stringify({
          path: confirmAction.file.path, name: confirmAction.name, slug: confirmAction.slug, language: confirmAction.file.language,
          stage: confirmAction.stage, category: confirmAction.category, description: `从 ${confirmAction.file.path} 导入`, riskLevel: "medium"
        }) });
        scripts.refresh(); notify("success", `${confirmAction.file.name} 已导入为草稿`);
      }
      setConfirmAction(null);
    } catch (error) { notify("error", error instanceof Error ? error.message : "操作失败"); }
    finally { setSaving(false); }
  }

  if (scripts.loading || policies.loading || jobs.loading || automationOverview.loading || automationGroups.loading) return <Loading label="正在加载自动化中心" />;
  const error = scripts.error || policies.error || jobs.error || automationOverview.error || automationGroups.error;
  if (error) return <ErrorState message={error} retry={() => { scripts.refresh(); policies.refresh(); jobs.refresh(); automationOverview.refresh(); automationGroups.refresh(); }} />;
  const published = scripts.data?.scripts.filter((script) => script.status === "published") || [];
  const builtinBaselineDefinitions = [
    { slug: "cluster-security-baseline", name: "集群安全兼容基线", effect: "安装后禁用 SELinux 与 firewalld", strategy: "新建及现有安装模板默认绑定" },
    { slug: "confluent-ssh-trust-validation", name: "Confluent SSH 互信核验", effect: "核验 root 公钥、主机证书和节点信任范围", strategy: "新建及现有安装模板默认绑定" },
    { slug: "hpc-compute-tuning", name: "HPC 计算节点调优", effect: "CPU governor、NUMA 与虚拟内存参数", strategy: "按 CPU/MPI 模板或节点组分配" },
    { slug: "ai-compute-tuning", name: "AI/GPU 计算节点调优", effect: "GPU 计算 tuned 基线与虚拟内存参数", strategy: "按 GPU/AI 模板或节点组分配" }
  ];
  return <div className="p-page">
    <PageHeader eyebrow="安装自动化与系统基线" title="脚本策略" description="集中管理安装前、安装后脚本，并通过组策略控制每个节点 PXE 安装时执行的脚本集合。" actions={<><Button onClick={() => setScanModal(true)} icon={<FolderSearch size={16} />}>扫描目录</Button><Button onClick={() => { scripts.refresh(); policies.refresh(); }} icon={<RefreshCw size={16} />}>刷新</Button><Button variant="primary" onClick={() => setScriptModal(true)} icon={<Plus size={16} />}>新增脚本</Button></>} />
    <div className="p-view-tabs"><button className={tab === "repository" ? "active" : ""} onClick={() => setTab("repository")}>脚本仓库</button><button className={tab === "policies" ? "active" : ""} onClick={() => setTab("policies")}>应用策略</button><button className={tab === "runs" ? "active" : ""} onClick={() => setTab("runs")}>执行记录</button></div>
    {tab === "repository" && <Section title="系统安装基线" description="基础安全与 SSH 核验默认随安装模板执行；性能调优必须按服务器用途选择，避免登录、存储和虚拟化节点误用计算节点参数。" actions={<Button onClick={() => setTab("policies")}>管理应用策略</Button>}><div className="p-table-wrap"><table><thead><tr><th>基线</th><th>作用</th><th>默认策略</th><th>仓库状态</th></tr></thead><tbody>{builtinBaselineDefinitions.map((definition) => { const script = scripts.data?.scripts.find((item) => item.slug === definition.slug); return <tr key={definition.slug}><td><strong>{definition.name}</strong><small>{definition.slug}</small></td><td>{definition.effect}</td><td>{definition.strategy}</td><td><Status tone={script?.status === "published" ? "success" : "warning"}>{script?.status === "published" ? `已发布 v${script.currentVersion?.version || 1}` : "未初始化"}</Status></td></tr>; })}</tbody></table></div></Section>}
    {tab === "repository" && <Section title="脚本仓库" description="前置脚本在格式化和安装前运行；后置脚本用于系统基线和集群软件配置。所有内置脚本也可创建新版本、调整策略或删除。" actions={<><Button onClick={() => setScanModal(true)} icon={<FolderSearch size={16} />}>扫描导入</Button><Button variant="primary" onClick={() => setScriptModal(true)} icon={<Plus size={16} />}>新增脚本</Button></>}>{scripts.data?.scripts.length ? <div className="p-table-wrap"><table><thead><tr><th>脚本</th><th>类型</th><th>阶段</th><th>语言</th><th>风险</th><th>版本</th><th>状态</th><th>操作</th></tr></thead><tbody>{scripts.data.scripts.map((script) => { const hasDraft = script.latestVersion && script.latestVersion.id !== script.currentVersionId; return <tr key={script.id}><td><strong>{script.name}</strong><small>{script.slug}</small></td><td>{script.category === "prescript" ? "前置脚本" : "后置脚本"}</td><td>{script.stage}</td><td><code>{script.language}</code></td><td><Status tone={(script.latestVersion?.riskLevel || script.currentVersion?.riskLevel) === "high" ? "danger" : (script.latestVersion?.riskLevel || script.currentVersion?.riskLevel) === "medium" ? "warning" : "success"}>{script.latestVersion?.riskLevel || script.currentVersion?.riskLevel || "待发布"}</Status></td><td>{script.currentVersion ? `v${script.currentVersion.version}` : "未发布"}{hasDraft && <small>草稿 v{script.latestVersion?.version}</small>}</td><td><Status tone={hasDraft ? "warning" : script.status === "published" ? "success" : "warning"}>{hasDraft ? "待发布" : script.status === "published" ? "已发布" : "草稿"}</Status></td><td><div className="p-row-actions">{(hasDraft || script.status !== "published") && <Button variant="ghost" onClick={() => publishLatest(script)}>发布 v{script.latestVersion?.version}</Button>}<button className="c-table-icon" onClick={() => setVersionScript(script)} title="创建新版本"><FileCode2 size={15} /></button><button className="c-table-icon" onClick={() => setEditScript(script)} title="编辑脚本信息"><Pencil size={15} /></button><button className="c-table-icon c-table-icon--danger" onClick={() => deleteScript(script)} title="删除脚本"><Trash2 size={15} /></button></div></td></tr>; })}</tbody></table></div> : <div className="p-library-onboarding"><div className="p-library-onboarding__intro"><FileCode2 size={25} /><div><strong>建立集群脚本基线</strong><p>把现有 Bash/Python 脚本导入仓库，完成语法与风险检查后发布，再加入全局、节点组或节点应用策略。</p></div><Button variant="primary" onClick={() => setScriptModal(true)}>新建脚本</Button></div><div className="p-library-paths"><button onClick={() => setScriptModal(true)}><span>1</span><div><strong>新建脚本</strong><small>在工作台编写 Bash 或 Python</small></div><ChevronRight size={16} /></button><button onClick={() => setScanModal(true)}><span>2</span><div><strong>扫描现有目录</strong><small>从服务器白名单路径识别脚本</small></div><ChevronRight size={16} /></button><button onClick={() => setTab("policies")}><span>3</span><div><strong>发布并制定策略</strong><small>按全局、节点组或节点控制范围与顺序</small></div><ChevronRight size={16} /></button></div><div className="p-library-baseline"><h3>建议首批建立的安装后基线</h3><ul><li>固定主机名与业务网卡地址</li><li>配置 SSH 信任与管理员公钥</li><li>同步 hosts、NTP 和 rsyslog</li><li>接入局域网 YUM/APT/PIP/Conda 源</li><li>安装 LDAP、Slurm、IB/OFED 或 GPU 运行环境</li></ul></div></div>}</Section>}
    {tab === "policies" && <Section title="脚本应用策略" description="特定策略命中节点后不再叠加全局默认策略；同一节点可命中多个特定策略，并按优先级合并去重。" actions={<><Button onClick={applyPolicies} loading={applying} icon={<RefreshCw size={16} />}>应用待更新策略</Button><Button variant="primary" onClick={() => published.length ? setPolicyEditor("new") : notify("info", "请先发布至少一个脚本")} icon={<Plus size={16} />}>新增策略</Button></>}>{policies.data?.policies.length ? <div className="p-table-wrap"><table><thead><tr><th>策略</th><th>作用范围</th><th>范围对象</th><th>生效节点</th><th>包含脚本</th><th>优先级</th><th>应用状态</th><th>操作</th></tr></thead><tbody>{policies.data.policies.map((policy) => <tr key={policy.id}><td><strong>{policy.name}</strong><small>{policy.description || (policy.isDefault ? "未命中特定策略时执行" : "未填写说明")}</small></td><td><Status tone={policy.isDefault ? "info" : "neutral"}>{policy.isDefault ? "全局默认" : policy.scopeType === "group" ? "节点组" : "节点名"}</Status>{!policy.enabled && <small className="p-blocked">已停用</small>}</td><td><div className="p-policy-target-summary">{policy.isDefault ? <span>所有未命中特定策略的节点</span> : <>{policy.groupNames.length > 0 && <span>{policy.groupNames.length} 个节点组</span>}{policy.nodeNames.length > 0 && <span>{policy.nodeNames.length} 个独立节点</span>}{policy.excludedNodeNames.length > 0 && <span className="warning">排除 {policy.excludedNodeNames.length} 个</span>}</>}</div></td><td><strong>{policy.isDefault ? "兜底" : policy.effectiveNodeNames.length}</strong><small>{policy.isDefault ? "动态匹配" : policy.effectiveNodeNames.slice(0,3).join("、") || "无节点"}{policy.effectiveNodeNames.length > 3 ? "…" : ""}</small></td><td><strong>{policy.scripts.length} 个</strong><small>{policy.scripts.slice(0,2).map((script) => script.scriptName).join("、")}{policy.scripts.length > 2 ? "…" : ""}</small></td><td>{policy.priority}</td><td><Status tone={policy.syncStatus === "synced" ? "success" : policy.syncStatus === "failed" ? "danger" : "warning"}>{policy.syncStatus === "synced" ? "已生效" : policy.syncStatus === "failed" ? "应用失败" : "正在应用"}</Status>{policy.lastError && <small className="p-blocked" title={policy.lastError}>{policy.lastError}</small>}</td><td><div className="p-row-actions"><button className="c-table-icon" onClick={() => setPolicyEditor(policy)} title="编辑策略" aria-label={`编辑策略 ${policy.name}`}><Pencil size={15} /></button>{policy.syncStatus !== "synced" && <button className="c-table-icon" onClick={applyPolicies} disabled={applying} title="重试应用" aria-label={`重试应用 ${policy.name}`}><RefreshCw size={15} /></button>}{!policy.isDefault && <button className="c-table-icon c-table-icon--danger" onClick={() => deletePolicy(policy)} title="删除策略" aria-label={`删除策略 ${policy.name}`}><Trash2 size={15} /></button>}</div></td></tr>)}</tbody></table></div> : <EmptyState title="还没有脚本应用策略" description="全局默认策略会自动初始化；如未出现，请刷新页面或检查数据库迁移。" action={<Button onClick={() => policies.refresh()}>重新加载</Button>} />}</Section>}
    {tab === "runs" && <Section title="自动化执行记录" description="安装期间与安装后手动重跑的脚本任务均在任务中心留痕。">{jobs.data?.jobs.filter((job) => job.type === "run_script").length ? <div className="p-job-list">{jobs.data.jobs.filter((job) => job.type === "run_script").map((job) => <button key={job.id} onClick={() => go("operations")} title="在任务中心查看完整记录"><Status tone={jobTone(job.status)}>{job.status}</Status><div><strong>{job.name}</strong><small>{job.target.expression} · {job.message}</small></div><span>{job.progress}%</span></button>)}</div> : <EmptyState title="暂无脚本执行记录" description="在运维页面批量执行已物化脚本后，这里会显示任务结果。" />}</Section>}
    <Modal title="新增脚本" description="脚本不会立即执行；保存后需要发布并加入全局、节点组或节点应用策略。" open={scriptModal} onClose={() => setScriptModal(false)} width="880px" footer={<><Button onClick={() => setScriptModal(false)} disabled={saving}>取消</Button><Button form="script-form" type="submit" variant="primary" loading={saving}>校验并保存草稿</Button></>}><form id="script-form" className="p-form-grid" onSubmit={createScript}><Field label="脚本名称"><input name="name" required placeholder="配置 Chrony 客户端" /></Field><Field label="脚本标识"><input name="slug" required pattern="[a-z0-9][a-z0-9-]+" placeholder="configure-chrony" /></Field><Field label="类型"><select name="category"><option value="postscript">后置脚本</option><option value="prescript">前置脚本</option></select></Field><Field label="执行阶段"><select name="stage"><option value="firstboot">firstboot：首次启动后</option><option value="post">post：安装完成、重启前</option><option value="pre">pre：格式化与安装前</option></select></Field><Field label="语言"><select name="language"><option value="bash">Bash</option><option value="python">Python</option></select></Field><Field label="风险级别"><select name="riskLevel"><option value="low">低</option><option value="medium">中</option><option value="high">高</option></select></Field><div className="p-form-span"><Field label="用途说明"><input name="description" placeholder="说明脚本解决什么问题及适用范围" /></Field></div><div className="p-form-span"><Field label="脚本内容" hint="禁止在 public Profile 中写入明文密码、密钥和令牌。"><textarea className="p-code-editor" name="content" required rows={16} defaultValue={'#!/bin/bash\nset -euo pipefail\n\nsystemctl enable --now chronyd\n'} /></Field></div></form></Modal>
    <ScriptPolicyModal open={Boolean(policyEditor)} value={policyEditor && policyEditor !== "new" ? policyEditor : null} groups={automationGroups.data?.groups || []} nodes={automationOverview.data?.nodes.map((node) => node.name) || []} scripts={published} saving={saving} onClose={() => setPolicyEditor(null)} onSubmit={savePolicy} />
    <Modal title="扫描服务器脚本目录" description="只允许扫描管理员在环境变量中配置的白名单路径；导入前会再次执行语法和风险检查。" open={scanModal} onClose={() => setScanModal(false)} width="900px" footer={<Button onClick={() => setScanModal(false)}>关闭</Button>}><div className="p-form-stack"><div className="p-scan-bar"><Field label="服务器目录"><input value={scanPath} onChange={(event) => setScanPath(event.target.value)} placeholder="/opt/confluent-script-library" /></Field><Button variant="primary" loading={saving} onClick={scanRepository} icon={<FolderSearch size={16} />}>扫描</Button></div>{scanFiles.length ? <div className="p-table-wrap"><table><thead><tr><th>文件</th><th>语言</th><th>大小</th><th>修改时间</th><th>操作</th></tr></thead><tbody>{scanFiles.map((file) => <tr key={file.path}><td><strong>{file.name}</strong><small>{file.path}</small></td><td><code>{file.language}</code></td><td>{Math.ceil(file.size / 1024)} KiB</td><td>{formatTime(file.modifiedAt)}</td><td><Button variant="ghost" onClick={() => importScanned(file)}>导入为草稿</Button></td></tr>)}</tbody></table></div> : <EmptyState title="尚未扫描目录" description="输入白名单路径后扫描 Bash、Python 和带 Shebang 的脚本文件。" />}</div></Modal>
    <Modal title={editScript ? `编辑 ${editScript.name}` : "编辑脚本"} open={Boolean(editScript)} onClose={() => setEditScript(null)} footer={<><Button onClick={() => setEditScript(null)}>取消</Button><Button form="edit-script-form" type="submit" variant="primary" loading={saving}>保存信息</Button></>}><form id="edit-script-form" className="p-form-grid" onSubmit={updateScriptMetadata}><Field label="脚本名称"><input name="name" defaultValue={editScript?.name} required /></Field><Field label="脚本标识"><input name="slug" defaultValue={editScript?.slug} required /></Field><Field label="类型"><select name="category" defaultValue={editScript?.category}><option value="postscript">后置脚本</option><option value="prescript">前置脚本</option></select></Field><Field label="阶段"><select name="stage" defaultValue={editScript?.stage}><option value="firstboot">firstboot</option><option value="post">post</option><option value="pre">pre</option></select></Field><div className="p-form-span"><Field label="用途说明"><input name="description" defaultValue={editScript?.description} /></Field></div></form></Modal>
    <Modal title={versionScript ? `${versionScript.name}：创建新版本` : "创建新版本"} description="已发布版本不可覆盖；修改内容会创建新的待发布版本。" open={Boolean(versionScript)} onClose={() => setVersionScript(null)} width="880px" footer={<><Button onClick={() => setVersionScript(null)}>取消</Button><Button form="version-form" type="submit" variant="primary" loading={saving}>校验并保存版本</Button></>}><form id="version-form" className="p-form-grid" onSubmit={createScriptVersion}><Field label="风险级别"><select name="riskLevel" defaultValue={versionScript?.latestVersion?.riskLevel || versionScript?.currentVersion?.riskLevel || "medium"}><option value="low">低</option><option value="medium">中</option><option value="high">高</option></select></Field><Field label="超时时间（秒）"><input type="number" name="timeoutSeconds" defaultValue="900" min="30" max="86400" /></Field><div className="p-form-span"><Field label="脚本内容"><textarea className="p-code-editor" name="content" rows={18} required defaultValue={versionScript?.latestVersion?.content || versionScript?.currentVersion?.content || ""} /></Field></div></form></Modal>
    <Modal title={confirmAction?.type === "import" ? "确认导入脚本" : confirmAction?.type === "script" ? "确认删除脚本" : "确认删除脚本策略"} description={confirmAction?.type === "import" ? "脚本将作为草稿导入，仍需通过校验、发布并加入策略后才会执行。" : confirmAction?.type === "script" ? "仅允许删除未被应用策略引用的脚本；存在引用时系统会阻止删除并说明原因。" : "删除后会重新计算受影响节点的脚本集合，并更新已发布的部署 Profile。"} open={Boolean(confirmAction)} onClose={() => !saving && setConfirmAction(null)} footer={<><Button onClick={() => setConfirmAction(null)} disabled={saving}>取消</Button><Button variant={confirmAction?.type === "import" ? "primary" : "danger"} onClick={executeConfirmedAction} loading={saving}>{confirmAction?.type === "import" ? "确认导入草稿" : "确认删除"}</Button></>}>
      <p className="v2-delete-copy">{confirmAction?.type === "import" ? <><strong>{confirmAction.file.path}</strong><br />识别为 {confirmAction.category === "prescript" ? "前置" : "后置"}脚本，阶段为 {confirmAction.stage}。</> : confirmAction?.type === "script" ? <>脚本：<strong>{confirmAction.script.name}</strong></> : <>策略：<strong>{confirmAction?.policy.name}</strong></>}</p>
    </Modal>
  </div>;
}

export function OperationsPage({ csrfToken, notify }: CommonProps) {
  const [action, setAction] = useState("power_on");
  const [target, setTarget] = useState("everything");
  const [commandText, setCommandText] = useState("hostname");
  const [scriptPath, setScriptPath] = useState("firstboot.d/");
  const [profileName, setProfileName] = useState("");
  const [plan, setPlan] = useState<OperationPlan | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [busy, setBusy] = useState(false);
  const [eventJob, setEventJob] = useState<Job | null>(null);
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventsError, setEventsError] = useState("");
  const actions = useApiResource<{ success: true; actions: Array<{ value: string; label: string; risk: string }> }>("/api/v2/platform/operations/actions");
  const jobs = useApiResource<{ success: true; jobs: Job[] }>("/api/v2/platform/jobs");
  const overview = useApiResource<Overview>("/api/v2/confluent/overview");
  const requestBody = useCallback(() => ({ action, target, commandText: action === "run_command" ? commandText : undefined, scriptPath: action === "run_script" ? scriptPath : undefined, profileName: action === "reinstall" || action === "reinstall_prepare" ? profileName : undefined }), [action, target, commandText, scriptPath, profileName]);
  const invalidatePlan = useCallback(() => { setPlan(null); setConfirmText(""); }, []);

  async function preview() {
    setBusy(true); setPlan(null); setConfirmText("");
    try { const payload = await apiRequest<{ success: true; plan: OperationPlan }>("/api/v2/platform/operations/preview", { method: "POST", csrfToken, body: JSON.stringify(requestBody()) }); setPlan(payload.plan); notify("success", `已解析 ${payload.plan.nodeCount} 个真实节点`); }
    catch (error) { notify("error", error instanceof Error ? error.message : "预览失败"); } finally { setBusy(false); }
  }

  async function execute() {
    if (!plan) return; setBusy(true);
    try { await apiRequest("/api/v2/platform/operations/execute", { method: "POST", csrfToken, body: JSON.stringify({ ...requestBody(), execute: true, confirmText }) }); setPlan(null); setConfirmText(""); jobs.refresh(); notify("success", "批量操作已执行并写入任务中心"); }
    catch (error) { notify("error", error instanceof Error ? error.message : "执行失败"); } finally { setBusy(false); }
  }

  async function showEvents(job: Job) {
    setEventJob(job); setEvents([]); setEventsError(""); setEventsLoading(true);
    try {
      const payload = await apiRequest<{ success:true;events:JobEvent[] }>(`/api/v2/platform/jobs/${job.id}/events`);
      setEvents(payload.events);
    } catch (error) {
      setEventsError(error instanceof Error ? error.message : "任务事件加载失败");
    } finally { setEventsLoading(false); }
  }

  if (actions.loading || jobs.loading) return <Loading label="正在加载任务记录" />;
  const error = actions.error || jobs.error;
  if (error) return <ErrorState message={error} retry={() => { actions.refresh(); jobs.refresh(); }} />;
  const requiresProfile = action === "reinstall" || action === "reinstall_prepare";
  return <div className="p-page">
    <PageHeader eyebrow="集群控制与任务中心" title="批量运维" description="对节点或节点组批量执行电源、启动、重装、命令和脚本操作。" actions={<Button onClick={() => jobs.refresh()} icon={<RefreshCw size={16} />}>刷新任务</Button>} />
    <div className="p-operation-layout">
      <Section title="创建批量操作" description="固定采用目标解析、影响预览、确认执行三步，避免误操作。">
        <div className="p-operation-form"><Field label="操作类型"><select value={action} onChange={(event) => { setAction(event.target.value); invalidatePlan(); }}>{actions.data?.actions.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field><Field label="目标节点或节点组" hint="支持 Confluent noderange，例如 gpu[001-020] 或 gpu"><input value={target} onChange={(event) => { setTarget(event.target.value); invalidatePlan(); }} /></Field>{action === "run_command" && <Field label="Bash 命令" hint="禁止在命令中传递密码、令牌或密钥。"><textarea value={commandText} onChange={(event) => { setCommandText(event.target.value); invalidatePlan(); }} rows={5} /></Field>}{action === "run_script" && <Field label="Profile 脚本路径" hint="例如 firstboot.d/configure-chrony.sh"><input value={scriptPath} onChange={(event) => { setScriptPath(event.target.value); invalidatePlan(); }} /></Field>}{requiresProfile && <><Field label="Confluent Profile" error={overview.error}><select value={profileName} disabled={overview.loading || Boolean(overview.error)} onChange={(event) => { setProfileName(event.target.value); invalidatePlan(); }}><option value="">{overview.loading ? "正在读取可用 Profile..." : overview.error ? "Profile 加载失败" : "请选择"}</option>{overview.data?.profiles.map((profile) => <option key={profile}>{profile}</option>)}</select></Field>{overview.error && <Button onClick={overview.refresh} icon={<RefreshCw size={16} />}>重新读取 Profile</Button>}</>}<Button variant="primary" onClick={preview} loading={busy} disabled={requiresProfile && (!profileName || overview.loading || Boolean(overview.error))} icon={<Search size={16} />}>解析目标并预览</Button></div>
      </Section>
      <aside className="p-operation-preview"><header><h2>影响预览</h2>{plan && <Status tone={plan.risk === "critical" ? "danger" : "warning"}>{plan.risk === "critical" ? "高危操作" : "重要操作"}</Status>}</header>{plan ? <><dl><div><dt>操作</dt><dd>{plan.label}</dd></div><div><dt>目标表达式</dt><dd>{plan.target}</dd></div><div><dt>实际节点数</dt><dd>{plan.nodeCount}</dd></div><div><dt>命令预览</dt><dd><code>{plan.commandPreview}</code></dd></div></dl><div className="p-node-chips">{plan.nodes.slice(0, 24).map((node) => <span key={node}>{node}</span>)}{plan.nodes.length > 24 && <span>+{plan.nodes.length - 24}</span>}</div><div className="p-confirm-box"><AlertTriangle size={18} /><p>执行前请输入完整目标表达式 <strong>{plan.confirmText}</strong></p><input value={confirmText} onChange={(event) => setConfirmText(event.target.value)} placeholder={plan.confirmText} /><Button variant={plan.risk === "critical" ? "danger" : "primary"} disabled={confirmText !== plan.confirmText} loading={busy} onClick={execute}>确认并执行</Button><small>写操作只允许通过 HTTPS 提交，并记录操作者、节点数和结果。</small></div></> : <EmptyState title="等待操作预览" description="系统会先调用 nodelist 解析真实节点，预览阶段不会执行任何写操作。" />}</aside>
    </div>
    <Section title="任务中心" description="批量操作、系统重装和脚本任务的真实执行记录。">{jobs.data?.jobs.length ? <div className="p-table-wrap"><table><thead><tr><th>任务</th><th>目标</th><th>状态</th><th>进度</th><th>结果</th><th>创建时间</th><th>事件</th></tr></thead><tbody>{jobs.data.jobs.map((job) => <tr key={job.id}><td><strong>{job.name}</strong></td><td>{job.target.expression || "--"}</td><td><Status tone={jobTone(job.status)}>{job.status}</Status></td><td><div className="p-progress"><i style={{ width: `${job.progress}%` }} /></div></td><td>{job.message || "等待执行"}</td><td>{formatTime(job.createdAt)}</td><td><button className="p-icon-action" onClick={() => void showEvents(job)} aria-label={`查看 ${job.name} 的逐节点事件`} title="查看逐节点事件"><History size={17} /></button></td></tr>)}</tbody></table></div> : <EmptyState title="暂无批量任务" description="完成一次批量操作预览并确认执行后，任务会出现在这里。" />}</Section>
    <Modal title={eventJob ? `${eventJob.name}：逐节点事件` : "逐节点事件"} description="事件由 PostgreSQL 持久化保存，Worker 重启后仍可继续追踪。" open={Boolean(eventJob)} onClose={() => setEventJob(null)} width="920px" footer={<><Button onClick={() => eventJob && void showEvents(eventJob)} loading={eventsLoading} icon={<RefreshCw size={16} />}>刷新事件</Button><Button variant="primary" onClick={() => setEventJob(null)}>关闭</Button></>}>
      {eventsLoading ? <Loading label="正在加载任务事件" /> : eventsError ? <ErrorState message={eventsError} retry={() => eventJob && void showEvents(eventJob)} /> : events.length ? <div className="p-event-timeline">{events.map((event) => <article key={event.id} className={`p-event-timeline__item p-event-timeline__item--${event.stream}`}><span className="p-event-timeline__dot" /><div><header><strong>{event.node || "任务"}</strong><code>{event.type}</code><time>{formatTime(event.createdAt)}</time></header><p>{event.message}</p></div></article>)}</div> : <EmptyState title="暂无任务事件" description="任务进入队列、Worker 领取、命令提交和安装验收都会在这里留下记录。" />}
    </Modal>
  </div>;
}
