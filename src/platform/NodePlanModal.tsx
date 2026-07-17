import { AlertTriangle } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { NodeGroupRecord, NodePlan, Workflow } from "./types";
import { Button, Field, Modal } from "./ui";

export function NodePlanModal({ open, value, workflows, groups, saving, conflicts = [], onClose, onSubmit, formId = "node-plan-form", showWorkflow = true }: {
  open: boolean;
  value: NodePlan | null;
  workflows: Workflow[];
  groups: NodeGroupRecord[];
  saving: boolean;
  conflicts?: string[];
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  formId?: string;
  showWorkflow?: boolean;
}) {
  const description = value ? "更新节点规划并同步 Confluent；IPMI 凭据不会保存到平台数据库。" : "新增前检查主机名、节点组名、业务 IP、PXE MAC 和 IPMI IP；PXE root 密码统一在服务配置中维护。";
  return <Modal title={value ? `编辑 ${value.hostname}` : "新增节点"} description={description} open={open} onClose={onClose} width="900px" footer={<><Button onClick={onClose} disabled={saving}>取消</Button><Button variant="primary" form={formId} type="submit" loading={saving}>{value ? "保存并同步" : "保存节点"}</Button></>}>
    <form id={formId} className="p-form-grid" onSubmit={onSubmit}>
      {conflicts.length ? <div className="p-form-span p-warning-list">{conflicts.map((message) => <div key={message}><AlertTriangle size={16} /><span>{message}</span></div>)}</div> : null}
      {showWorkflow ? <Field label="部署批次"><select name="workflowId" defaultValue={value?.workflowId || workflows[0]?.id} required>{workflows.map((workflow) => <option key={workflow.id} value={workflow.id}>{workflow.name}</option>)}</select></Field> : <input type="hidden" name="workflowId" value={value?.workflowId || workflows[0]?.id || ""} />}
      <Field label="主机名"><input name="hostname" defaultValue={value?.hostname || ""} placeholder="例如 gpu001" required /></Field>
      <Field label="用途"><input name="purpose" defaultValue={value?.purpose || ""} placeholder="例如 GPU 计算节点" /></Field>
      <div className="p-form-span c-field"><span>节点组（可多选）</span><GroupPicker key={`${value?.id || "new"}-${groups.map((group) => group.name).join("-")}`} groups={groups} initial={value?.nodeGroups || []} /><small>组名由管理员统一维护；一个节点可同时属于用途、机柜和全集群等多个组。</small></div>
      <Field label="规划 IP"><input name="ipAddress" defaultValue={value?.ipAddress || ""} placeholder="192.0.2.126" required /></Field>
      <Field label="PXE MAC（唯一身份）"><input name="pxeMac" defaultValue={value?.pxeMac || ""} placeholder="02:00:00:aa:bb:cc" required /></Field>
      <Field label="BMC/IPMI 地址"><input name="bmcAddress" defaultValue={value?.bmcAddress || ""} placeholder="198.51.100.250" required /></Field>
      <Field label="管理协议"><select name="bmcMethod" defaultValue={value?.bmcMethod || "ipmi"}><option value="ipmi">IPMI</option><option value="redfish">Redfish</option></select></Field>
      <Field label="IPMI 用户" hint={value?.bmcCredentialConfigured ? "凭据已配置；留空表示不更换用户和密码。" : "将写入 Confluent 受保护属性。"}><input name="bmcUser" required={!value} autoComplete="off" /></Field>
      <Field label="IPMI 密码"><input name="bmcPassword" type="password" required={!value} autoComplete="new-password" /></Field>
      <Field label="IPMI 权限"><select name="bmcPrivilege" defaultValue={value?.bmcPrivilege || "operator"}><option value="operator">Operator</option><option value="administrator">Administrator</option><option value="user">User</option></select></Field>
      <Field label="启动模式"><select name="bootMode" defaultValue={value?.bootMode || "uefi"}><option value="uefi">UEFI</option><option value="legacy">Legacy BIOS</option></select></Field>
      <div className="p-form-span"><span className="p-field-title">硬件准备检查</span><div className="p-check-grid"><label><input type="checkbox" name="hardwareBios" defaultChecked={value?.hardware.bios === true} /> BIOS 性能与虚拟化策略</label><label><input type="checkbox" name="hardwareRaid" defaultChecked={value?.hardware.raid === true} /> RAID 与安装磁盘</label><label><input type="checkbox" name="hardwareBmc" defaultChecked={value?.hardware.bmc === true} /> BMC 连通与权限</label><label><input type="checkbox" name="hardwarePxe" defaultChecked={value?.hardware.pxe === true} /> PXE 网卡与启动顺序</label></div></div>
    </form>
  </Modal>;
}

function GroupPicker({ groups, initial }: { groups: NodeGroupRecord[]; initial: string[] }) {
  const [selected, setSelected] = useState(initial);
  return <div className="p-group-picker">
    <div className="p-group-picker__selected">{selected.length ? selected.map((name) => <span key={name}>{name}</span>) : <small>请选择至少一个节点组</small>}</div>
    <div className="p-group-picker__options">{groups.map((group) => <label key={group.id}><input type="checkbox" name="nodeGroups" value={group.name} checked={selected.includes(group.name)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, group.name] : current.filter((name) => name !== group.name))} /><span><strong>{group.name}</strong><small>{group.purpose || "未说明用途"}</small></span></label>)}</div>
    {!groups.length && <small className="p-blocked">尚未创建节点组，请先在资源管理的“节点组”中添加。</small>}
  </div>;
}
