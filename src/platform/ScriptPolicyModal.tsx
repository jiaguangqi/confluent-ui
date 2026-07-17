import { Check, MinusCircle, Search, Server, Users } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { NodeGroupRecord, ScriptPolicy, ScriptRecord } from "./types";
import { Button, Field, Modal, Status } from "./ui";

export type ScriptPolicyPayload = {
  name: string;
  description: string;
  scopeType: "global" | "group" | "node";
  priority: number;
  enabled: boolean;
  groupNames: string[];
  nodeNames: string[];
  excludedNodeNames: string[];
  scripts: Array<{ scriptId: string; versionId: string; sortOrder: number; params: Record<string,unknown> }>;
};

type Props = {
  open: boolean;
  value: ScriptPolicy | null;
  groups: NodeGroupRecord[];
  nodes: string[];
  scripts: ScriptRecord[];
  saving: boolean;
  onClose: () => void;
  onSubmit: (payload: ScriptPolicyPayload) => Promise<void> | void;
};

function sorted(values: Iterable<string>) {
  return Array.from(values).sort((a,b) => a.localeCompare(b));
}

export function ScriptPolicyModal({ open,value,groups,nodes,scripts,saving,onClose,onSubmit }: Props) {
  const [name,setName]=useState("");
  const [description,setDescription]=useState("");
  const [priority,setPriority]=useState(100);
  const [enabled,setEnabled]=useState(true);
  const [selectedGroups,setSelectedGroups]=useState<Set<string>>(new Set());
  const [explicitNodes,setExplicitNodes]=useState<Set<string>>(new Set());
  const [excludedNodes,setExcludedNodes]=useState<Set<string>>(new Set());
  const [selectedScripts,setSelectedScripts]=useState<Map<string,number>>(new Map());
  const [groupFilter,setGroupFilter]=useState("");
  const [nodeFilter,setNodeFilter]=useState("");
  const [error,setError]=useState("");

  useEffect(() => {
    if (!open) return;
    setName(value?.name || "");
    setDescription(value?.description || "");
    setPriority(value?.priority ?? 100);
    setEnabled(value?.enabled !== false);
    setSelectedGroups(new Set(value?.groupNames || []));
    setExplicitNodes(new Set(value?.nodeNames || []));
    setExcludedNodes(new Set(value?.excludedNodeNames || []));
    setSelectedScripts(new Map((value?.scripts || []).map((script) => [script.scriptId,script.sortOrder])));
    setGroupFilter(""); setNodeFilter(""); setError("");
  },[open,value]);

  const groupByName=useMemo(() => new Map(groups.map((group) => [group.name,group])),[groups]);
  const inheritedNodes=useMemo(() => {
    const result=new Set<string>();
    selectedGroups.forEach((groupName) => groupByName.get(groupName)?.assignedNodes.forEach((node) => result.add(node)));
    return result;
  },[groupByName,selectedGroups]);
  const allNodes=useMemo(() => sorted(new Set([...nodes,...groups.flatMap((group) => group.assignedNodes),...explicitNodes,...excludedNodes])),[nodes,groups,explicitNodes,excludedNodes]);
  const isDefault=Boolean(value?.isDefault);
  const effectiveNodes=useMemo(() => {
    if (isDefault) return allNodes;
    const result=new Set([...inheritedNodes,...explicitNodes]);
    excludedNodes.forEach((node) => result.delete(node));
    return sorted(result);
  },[isDefault,allNodes,inheritedNodes,explicitNodes,excludedNodes]);
  const visibleGroups=groups.filter((group) => !groupFilter || `${group.name} ${group.purpose}`.toLowerCase().includes(groupFilter.toLowerCase()));
  const visibleNodes=allNodes.filter((node) => !nodeFilter || node.toLowerCase().includes(nodeFilter.toLowerCase()));

  function toggleGroup(groupName:string) {
    const next=new Set(selectedGroups);
    if (next.has(groupName)) next.delete(groupName); else next.add(groupName);
    setSelectedGroups(next);
    const remainingInherited=new Set<string>();
    next.forEach((selected) => groupByName.get(selected)?.assignedNodes.forEach((node) => remainingInherited.add(node)));
    setExcludedNodes((current) => new Set([...current].filter((node) => remainingInherited.has(node))));
  }

  function toggleNode(node:string) {
    const inherited=inheritedNodes.has(node);
    const selected=(inherited && !excludedNodes.has(node)) || explicitNodes.has(node);
    if (inherited) {
      setExplicitNodes((current) => { const next=new Set(current); if (selected) next.delete(node); return next; });
      setExcludedNodes((current) => { const next=new Set(current); if (selected) next.add(node); else next.delete(node); return next; });
      return;
    }
    setExplicitNodes((current) => { const next=new Set(current); if (next.has(node)) next.delete(node); else next.add(node); return next; });
  }

  function toggleScript(scriptId:string) {
    setSelectedScripts((current) => {
      const next=new Map(current);
      if (next.has(scriptId)) next.delete(scriptId);
      else next.set(scriptId,(next.size + 1) * 100);
      return next;
    });
  }

  function submit(event:FormEvent) {
    event.preventDefault(); setError("");
    if (name.trim().length < 2) { setError("策略名称至少需要 2 个字符。"); return; }
    if (!isDefault && !selectedGroups.size && !explicitNodes.size) { setError("请至少选择一个节点组或节点。"); return; }
    if (!selectedScripts.size) { setError("请至少选择一个已发布脚本。"); return; }
    const policyScripts=sorted(selectedScripts.keys()).map((scriptId) => {
      const script=scripts.find((item) => item.id === scriptId);
      return { scriptId,versionId:script?.currentVersionId || "",sortOrder:selectedScripts.get(scriptId) || 100,params:{} };
    }).sort((a,b) => a.sortOrder - b.sortOrder);
    if (policyScripts.some((script) => !script.versionId)) { setError("所选脚本存在未发布版本，请刷新后重新选择。"); return; }
    const scopeType: ScriptPolicyPayload["scopeType"] = isDefault ? "global" : selectedGroups.size ? "group" : "node";
    void onSubmit({
      name:name.trim(),description:description.trim(),scopeType,priority,enabled,
      groupNames:scopeType === "global" ? [] : sorted(selectedGroups),
      nodeNames:scopeType === "global" ? [] : sorted(explicitNodes),
      excludedNodeNames:scopeType === "global" ? [] : sorted(excludedNodes),
      scripts:policyScripts
    });
  }

  const close=() => { if (!saving) onClose(); };
  return <Modal
    title={value ? `编辑策略：${value.name}` : "新增脚本应用策略"}
    description="配置作用对象和安装脚本。保存后会自动更新已发布的 PXE 部署 Profile。"
    open={open}
    onClose={close}
    width="1040px"
    footer={<><Button onClick={close} disabled={saving}>取消</Button><Button form="script-policy-form" type="submit" variant="primary" loading={saving}>{value ? "保存并应用" : "创建并应用"}</Button></>}
  >
    <form id="script-policy-form" className="p-policy-form" onSubmit={submit}>
      <section className="p-policy-basics" aria-label="基本信息">
        <header><div><h3>基本信息</h3><p>填写策略名称、用途和优先级；数字越大，命中多条策略时越先执行。</p></div></header>
        <div className="p-policy-basics__grid">
          <div className="p-policy-basics__name"><Field label="策略名称"><input value={name} maxLength={80} required onChange={(event) => setName(event.target.value)} placeholder="例如 GPU 节点安装基线" /></Field></div>
          <div className="p-policy-basics__priority"><Field label="策略优先级"><input type="number" min="0" max="9999" value={priority} onChange={(event) => setPriority(Number(event.target.value))} /></Field></div>
          <div className="p-policy-basics__status"><Field label="策略状态"><span className="p-policy-toggle"><input aria-label="启用策略" type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /><span>{enabled ? "已启用" : "已停用"}</span></span></Field></div>
          <div className="p-policy-basics__description"><Field label="用途说明"><input value={description} maxLength={500} onChange={(event) => setDescription(event.target.value)} placeholder="说明此策略适用的服务器用途和配置目标" /></Field></div>
        </div>
      </section>

      {isDefault ? <div className="p-policy-global"><Users size={20} /><div><strong>全局默认策略</strong><p>节点没有命中特定策略时，仅执行这里选择的脚本。该策略不能删除，也不能设置例外节点。</p></div><Status tone="info">{allNodes.length} 个当前节点</Status></div> : <section className="p-policy-targets" aria-label="作用对象">
        <header><div><h3>作用对象</h3><p>可同时选择节点组和独立节点；选择节点组后，可在右侧排除其中的个别节点。</p></div><div><Status tone="info">{selectedGroups.size} 个组</Status><Status tone="success">{effectiveNodes.length} 个生效节点</Status>{excludedNodes.size > 0 && <Status tone="warning">排除 {excludedNodes.size} 个</Status>}</div></header>
        <div className="p-policy-targets__columns">
          <div className="p-policy-picker">
            <div className="p-policy-picker__title"><Users size={16} /><strong>节点组</strong><span>{selectedGroups.size}/{groups.length}</span></div>
            <label className="p-policy-search"><Search size={14} /><input aria-label="搜索节点组" value={groupFilter} onChange={(event) => setGroupFilter(event.target.value)} placeholder="搜索节点组" /></label>
            <div className="p-policy-options">{visibleGroups.map((group) => <label key={group.name} className={selectedGroups.has(group.name) ? "selected" : ""}><input type="checkbox" checked={selectedGroups.has(group.name)} onChange={() => toggleGroup(group.name)} /><span><strong>{group.name}</strong><small>{group.purpose || `${group.assignedNodes.length} 个节点`}</small></span><b>{group.assignedNodes.length}</b></label>)}{!visibleGroups.length && <p>没有匹配的节点组</p>}</div>
          </div>
          <div className="p-policy-picker">
            <div className="p-policy-picker__title"><Server size={16} /><strong>节点</strong><span>{effectiveNodes.length}/{allNodes.length}</span></div>
            <label className="p-policy-search"><Search size={14} /><input aria-label="搜索节点" value={nodeFilter} onChange={(event) => setNodeFilter(event.target.value)} placeholder="搜索节点名" /></label>
            <div className="p-policy-options">{visibleNodes.map((node) => { const inherited=inheritedNodes.has(node); const excluded=excludedNodes.has(node); const selected=(inherited && !excluded) || explicitNodes.has(node); return <label key={node} className={`${selected ? "selected" : ""} ${excluded ? "excluded" : ""}`}><input type="checkbox" checked={selected} onChange={() => toggleNode(node)} /><span><strong>{node}</strong><small>{excluded ? "已从所选节点组排除" : inherited ? "由节点组自动包含" : explicitNodes.has(node) ? "独立选择" : "未选择"}</small></span>{excluded ? <MinusCircle size={15} /> : selected ? <Check size={15} /> : null}</label>; })}{!visibleNodes.length && <p>没有匹配的节点</p>}</div>
          </div>
        </div>
      </section>}

      <section className="p-policy-scripts">
        <header><div><h3>安装脚本</h3><p>勾选此策略需要执行的已发布脚本，并设置执行顺序。</p></div><Status tone={selectedScripts.size ? "success" : "warning"}>已选 {selectedScripts.size} 个</Status></header>
        <div className="p-policy-script-list">
          {scripts.map((script) => {
            const checked=selectedScripts.has(script.id);
            return <div key={script.id} className={checked ? "selected" : ""}>
              <label>
                <input type="checkbox" checked={checked} onChange={() => toggleScript(script.id)} />
                <span><strong>{script.name}</strong><small>{script.stage} · {script.language} · v{script.currentVersion?.version || "-"}</small></span>
              </label>
              <input
                aria-label={`${script.name} 执行顺序`}
                type="number"
                min="0"
                max="9999"
                disabled={!checked}
                value={selectedScripts.get(script.id) || 100}
                onChange={(event) => setSelectedScripts((current) => new Map(current).set(script.id,Number(event.target.value)))}
              />
            </div>;
          })}
          {!scripts.length && <p>当前没有可用的已发布脚本，请先在脚本仓库发布脚本。</p>}
        </div>
      </section>
      {error && <div className="p-policy-error" role="alert">{error}</div>}
    </form>
  </Modal>;
}
