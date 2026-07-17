import { IconAlertTriangle, IconCheck, IconEdit, IconFileSpreadsheet, IconRefresh, IconUpload } from "@tabler/icons-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ApiError, apiRequest } from "../platform/api";
import type { Workflow } from "../platform/types";
import { Button, EmptyState, Field, Modal, Status } from "../platform/ui";
import { nodeImportRowsToCsv, parseNodeImportCsv, type NodeImportRow } from "./nodeImport";

type ImportIssue = { row: number; message: string };
type Preview = { count: number; confirmText: string; missingGroups: string[]; preview: Array<Record<string, unknown>> };
type Props = { open: boolean; csrfToken: string; onClose: () => void; onImported: () => void; notify: (tone: "success" | "error" | "info", message: string) => void };

function importIssues(error: unknown) {
  if (!(error instanceof ApiError) || !error.details || typeof error.details !== "object") return [];
  const payload = error.details as { conflicts?: ImportIssue[]; errors?: ImportIssue[] };
  return [...(payload.conflicts || []), ...(payload.errors || [])];
}

function readFileText(file: File) {
  if (typeof file.text === "function") return file.text();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("CSV 文件读取失败。"));
    reader.onload = () => resolve(String(reader.result || ""));
    reader.readAsText(file);
  });
}

export function NodeImportModal({ open, csrfToken, onClose, onImported, notify }: Props) {
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [workflowId, setWorkflowId] = useState("");
  const [filename, setFilename] = useState("");
  const [rows, setRows] = useState<NodeImportRow[]>([]);
  const [issues, setIssues] = useState<ImportIssue[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [editing, setEditing] = useState<NodeImportRow | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    apiRequest<{ success: true; workflows: Workflow[] }>("/api/v2/platform/workflows").then((payload) => {
      setWorkflows(payload.workflows);
      setWorkflowId((current) => current || payload.workflows[0]?.id || "");
    }).catch((error) => notify("error", error instanceof Error ? error.message : "部署工作流加载失败"));
  }, [open, notify]);

  function reset() {
    setFilename(""); setRows([]); setIssues([]); setReviewing(false); setPreview(null); setConfirmText(""); setEditing(null);
  }
  function close() { if (busy) return; reset(); onClose(); }
  const issueMap = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const issue of issues) map.set(issue.row, [...(map.get(issue.row) || []), issue.message]);
    return map;
  }, [issues]);
  const sortedRows = useMemo(() => [...rows].sort((a, b) => Number(issueMap.has(b.row)) - Number(issueMap.has(a.row)) || a.row - b.row), [rows, issueMap]);

  async function validateRows() {
    if (!workflowId) { notify("error", "请先选择导入所属的部署工作流"); return; }
    if (!rows.length) { notify("error", "请先选择包含节点数据的 CSV 文件"); return; }
    setBusy(true); setIssues([]); setPreview(null); setConfirmText("");
    try {
      const payload = await apiRequest<{ success: true } & Preview>("/api/v2/platform/node-plans/import", { method: "POST", csrfToken, body: JSON.stringify({ workflowId, csv: nodeImportRowsToCsv(rows) }) });
      setPreview(payload); setReviewing(true);
      notify(payload.missingGroups.length ? "info" : "success", payload.missingGroups.length ? `发现 ${payload.missingGroups.length} 个缺失节点组` : `${payload.count} 行节点信息校验通过`);
    } catch (error) {
      const nextIssues = importIssues(error);
      setIssues(nextIssues); setReviewing(false);
      notify("error", nextIssues.length ? `检测到 ${nextIssues.length} 个冲突或格式问题，冲突行已置顶且不会入库` : error instanceof Error ? error.message : "CSV 校验失败");
    } finally { setBusy(false); }
  }

  async function createGroups() {
    if (!preview?.missingGroups.length) return;
    setBusy(true);
    try {
      await apiRequest("/api/v2/platform/node-groups/bulk", { method: "POST", csrfToken, body: JSON.stringify({ names: preview.missingGroups }) });
      notify("success", "缺失节点组已添加，正在重新校验");
      await validateRows();
    } catch (error) { notify("error", error instanceof Error ? error.message : "节点组创建失败"); }
    finally { setBusy(false); }
  }

  async function executeImport() {
    if (!preview || issues.length || preview.missingGroups.length) return;
    setBusy(true);
    try {
      await apiRequest("/api/v2/platform/node-plans/import", { method: "POST", csrfToken, body: JSON.stringify({ workflowId, csv: nodeImportRowsToCsv(rows), execute: true, confirmText }) });
      notify("success", `已新增导入 ${preview.count} 个节点，未覆盖任何既有数据`);
      reset(); onClose(); onImported();
    } catch (error) {
      const nextIssues = importIssues(error); setIssues(nextIssues); setPreview(null);
      notify("error", nextIssues.length ? "数据状态已变化，请先修正新发现的冲突" : error instanceof Error ? error.message : "节点导入失败");
    } finally { setBusy(false); }
  }

  function saveRow(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!editing) return;
    const form = new FormData(event.currentTarget);
    const next = { ...editing };
    for (const key of Object.keys(next) as Array<keyof NodeImportRow>) if (key !== "row") (next[key] as string | number) = String(form.get(key) || "");
    setRows((current) => current.map((row) => row.row === next.row ? next : row));
    setIssues((current) => current.filter((issue) => issue.row !== next.row));
    setPreview(null); setConfirmText(""); setEditing(null);
  }

  const footer = <>
    <Button onClick={close} disabled={busy}>取消</Button>
    {preview?.missingGroups.length ? <Button variant="primary" loading={busy} onClick={createGroups}>添加 {preview.missingGroups.length} 个节点组</Button>
      : preview && !issues.length ? <Button variant="primary" loading={busy} disabled={confirmText !== preview.confirmText} onClick={executeImport}>确认新增 {preview.count} 个节点</Button>
      : <Button variant="primary" loading={busy} disabled={!rows.length || !workflowId} onClick={validateRows} icon={<IconRefresh size={15} />}>{reviewing ? "重新校验" : "校验导入数据"}</Button>}
  </>;

  return <>
    <Modal title="批量导入节点" description="导入采用只新增策略；冲突行先暂存、置顶并标红，修正且重新校验通过前不会写入数据库或 Confluent。" open={open} onClose={editing ? () => setEditing(null) : close} width="1180px" footer={footer}>
      <div className="v2-import-workbench">
        <div className="v2-import-controls">
          <Field label="导入所属工作流" hint="导入成功后，节点将进入该部署流程继续完成硬件检查和系统安装。"><select value={workflowId} onChange={(event) => { setWorkflowId(event.target.value); setPreview(null); }}><option value="">请选择部署工作流</option>{workflows.map((workflow) => <option key={workflow.id} value={workflow.id}>{workflow.name}</option>)}</select></Field>
          <Field label="节点 CSV 文件" hint="支持主机名、节点组、业务 IP、PXE MAC、IPMI 地址、用户、密码、协议、权限和启动模式；PXE root 密码使用服务配置中的统一值。"><label className="v2-file-picker"><IconUpload size={17} /><span>{filename || "选择 CSV 文件"}</span><input type="file" accept=".csv,text/csv" onChange={(event) => { const file = event.target.files?.[0]; if (!file) return; readFileText(file).then((content) => { setFilename(file.name); setRows(parseNodeImportCsv(content)); setIssues([]); setPreview(null); setReviewing(false); setConfirmText(""); }).catch((error) => notify("error", error instanceof Error ? error.message : "CSV 文件读取失败")); }} /></label></Field>
        </div>
        {issues.length > 0 && <div className="v2-import-alert"><IconAlertTriangle size={18} /><div><strong>发现 {issues.length} 个阻塞问题</strong><p>可以继续进入暂存区逐行修正；所有异常行暂不入库，且不会覆盖既有节点。</p></div>{!reviewing && <Button onClick={() => setReviewing(true)}>继续检查</Button>}</div>}
        {!rows.length ? <EmptyState title="尚未选择导入文件" description="请先下载空白导入模板，填写节点规划后再上传校验。" /> : issues.length && !reviewing ? null : <div className="v2-import-table"><table><thead><tr><th>行</th><th>主机名</th><th>节点组</th><th>规划 IP</th><th>PXE MAC</th><th>IPMI 地址</th><th>IPMI 用户</th><th>校验结果</th><th>操作</th></tr></thead><tbody>{sortedRows.map((row) => { const rowIssues = issueMap.get(row.row) || []; return <tr key={row.row} className={rowIssues.length ? "is-conflict" : preview ? "is-valid" : ""}><td>{row.row}</td><td><strong>{row.hostname || "未填写"}</strong></td><td>{row.nodeGroups || "未填写"}</td><td>{row.ipAddress || "未填写"}</td><td><code>{row.pxeMac || "未填写"}</code></td><td>{row.bmcAddress || "未填写"}</td><td>{row.bmcUser || "未填写"}</td><td>{rowIssues.length ? <div className="v2-row-issues"><Status tone="danger">阻塞</Status>{rowIssues.map((message) => <small key={message}>{message}</small>)}</div> : preview ? <Status tone="success"><IconCheck size={12} />通过</Status> : <Status tone="warning">待校验</Status>}</td><td><button type="button" className="v2-icon-button" title={`编辑第 ${row.row} 行`} onClick={() => setEditing(row)}><IconEdit size={16} /></button></td></tr>; })}</tbody></table></div>}
        {preview && !preview.missingGroups.length && <div className="v2-import-confirm"><IconFileSpreadsheet size={20} /><div><strong>{preview.count} 行全部通过，可以新增入库</strong><p>明文密码只会在本次 HTTPS 请求中写入 Confluent 受保护属性，平台数据库不会保存。</p></div><Field label={`输入节点数量 ${preview.confirmText} 确认`}><input value={confirmText} onChange={(event) => setConfirmText(event.target.value)} /></Field></div>}
      </div>
    </Modal>
    <Modal title={editing ? `编辑 CSV 第 ${editing.row} 行` : "编辑导入行"} description="保存只更新浏览器中的暂存数据；必须重新校验通过后才能入库。" open={Boolean(editing)} onClose={() => !busy && setEditing(null)} width="900px" footer={<><Button onClick={() => setEditing(null)}>取消</Button><Button type="submit" form="v2-import-row-form" variant="primary">保存并返回校验</Button></>}>
      {editing && <form id="v2-import-row-form" className="v2-form-grid" onSubmit={saveRow}><Field label="主机名"><input name="hostname" defaultValue={editing.hostname} required /></Field><Field label="用途"><input name="purpose" defaultValue={editing.purpose} /></Field><Field label="节点组" hint="多个组使用英文逗号分隔"><input name="nodeGroups" defaultValue={editing.nodeGroups} required /></Field><Field label="规划 IP"><input name="ipAddress" defaultValue={editing.ipAddress} required /></Field><Field label="PXE MAC"><input name="pxeMac" defaultValue={editing.pxeMac} required /></Field><Field label="BMC/IPMI IP"><input name="bmcAddress" defaultValue={editing.bmcAddress} required /></Field><Field label="IPMI 用户"><input name="bmcUser" defaultValue={editing.bmcUser} required autoComplete="off" /></Field><Field label="IPMI 密码"><input name="bmcPassword" defaultValue={editing.bmcPassword} required type="password" autoComplete="new-password" /></Field><Field label="IPMI 协议"><select name="bmcMethod" defaultValue={editing.bmcMethod}><option value="ipmi">IPMI</option><option value="redfish">Redfish</option></select></Field><Field label="IPMI 权限"><select name="bmcPrivilege" defaultValue={editing.bmcPrivilege}><option value="user">User</option><option value="operator">Operator</option><option value="administrator">Administrator</option></select></Field><Field label="启动模式"><select name="bootMode" defaultValue={editing.bootMode}><option value="uefi">UEFI</option><option value="legacy">Legacy BIOS</option></select></Field></form>}
    </Modal>
  </>;
}
