import {
  IconActivityHeartbeat, IconAlertTriangle, IconDatabaseImport, IconPlayerPlay,
  IconPlayerStop, IconRefresh, IconReload, IconSettings, IconShieldCheck, IconTool
} from "@tabler/icons-react";
import { useEffect, useState, type FormEvent } from "react";
import { Button, ErrorState, Field, Loading, Modal, Status } from "../platform/ui";
import { v2Request } from "./api";
import { useV2Resource } from "./hooks";
import type { LegacyMigrationPreview, PxeRootCredentialStatus, ServiceConfigSummary, ServiceHealth } from "./types";

const labels = { healthy: "正常", degraded: "异常", failed: "故障", unknown: "未知" };
const dependencyLabels = { required: "部署必需", conditional: "条件必需", recommended: "运维推荐", platform: "平台内部" };
const serviceNames: Record<string, string> = { confluent: "Confluent", "pxe-dhcp": "PXE DHCP", tftp: "TFTP", http: "安装内容分发", dns: "DNS", ntp: "NTP", rsyslog: "rsyslog", postgresql: "PostgreSQL" };

type ConfigField = { key: string; label: string; type: "text" | "number" | "list" | "select" | "boolean"; hint: string; defaultValue: string; options?: Array<{ value: string; label: string }> };
type ServiceCheck = { key: string; label: string; status: "passed" | "warning" | "failed"; message: string };
type ServiceDiagnosis = { title: string; cause: string; impact: string; recommendation: string };
type ServiceRemediation = { id: string; title: string; description: string; steps: string[] };
type ServiceCheckResult = { key: string; unit: string; loadState: string; activeState: string; enabledState: string; configMode: "managed" | "policy" | "protected"; operations: Array<"start" | "stop" | "restart">; controlReason: string; availableInterfaces?: string[]; configuredInterfaces?: string[]; checks: ServiceCheck[]; diagnosis?: ServiceDiagnosis | null; remediations?: ServiceRemediation[] };
type RemediationResult = { key: string; remediation: string; activeState: string; backup: string; disabledFiles: string[] };
type ServiceAction = "start" | "stop" | "restart";

const configFields: Record<string, ConfigField[]> = {
  confluent: [
    { key: "publicBaseUrl", label: "安装内容访问地址", type: "text", hint: "填写节点可访问的 HTTPS 地址，例如 https://cluster-manager.example.com/confluent-public", defaultValue: "" },
    { key: "profileRoot", label: "Profile 根目录", type: "text", hint: "Confluent Profile 在管理节点上的绝对路径", defaultValue: "/var/lib/confluent/public/os" }
  ],
  "pxe-dhcp": [
    { key: "interfaces", label: "PXE 响应网卡", type: "list", hint: "Confluent 只在所选网卡响应 PXE；多个网卡用英文逗号分隔", defaultValue: "" },
    { key: "dnsServers", label: "下发 DNS", type: "list", hint: "多个 IP 用英文逗号分隔；留空表示保留 Confluent 当前策略", defaultValue: "" },
    { key: "defaultGateway", label: "默认网关", type: "text", hint: "下发给安装节点的 IPv4 网关；留空表示保留当前策略", defaultValue: "" },
    { key: "enableLegacyPxe", label: "启用传统 PXE 协议", type: "boolean", hint: "启用后 Confluent 可响应 BIOS/UEFI PXE 固件请求", defaultValue: "true", options: [{ value: "true", label: "启用" }, { value: "false", label: "关闭" }] },
    { key: "initializeTftp", label: "初始化 TFTP 引导内容", type: "boolean", hint: "新集群首次配置建议启用；会执行 Confluent 官方初始化命令", defaultValue: "true", options: [{ value: "true", label: "初始化并启用" }, { value: "false", label: "本次跳过" }] }
  ],
  tftp: [{ key: "rootPath", label: "TFTP 根目录", type: "text", hint: "保存后由特权代理写入 tftp.service drop-in", defaultValue: "/var/lib/tftpboot" }],
  http: [
    { key: "documentRoot", label: "安装内容目录", type: "text", hint: "Apache 对外发布的 Confluent 内容目录", defaultValue: "/var/lib/confluent/public" },
    { key: "listenPort", label: "HTTP 监听端口", type: "number", hint: "HTTPS 443 由证书配置独立管理；这里配置兼容 HTTP 端口", defaultValue: "80" }
  ],
  dns: [
    { key: "localDomain", label: "集群域名", type: "text", hint: "例如 cluster.local", defaultValue: "cluster.local" },
    { key: "forwarders", label: "上游 DNS", type: "list", hint: "多个地址用英文逗号分隔", defaultValue: "192.0.2.53" },
    { key: "listenAddresses", label: "监听地址", type: "list", hint: "留空表示由 dnsmasq 默认策略决定", defaultValue: "" }
  ],
  ntp: [
    { key: "servers", label: "上游时间服务器", type: "list", hint: "可填写 IP 或域名，多个值用英文逗号分隔", defaultValue: "ntp.aliyun.com" },
    { key: "allowNetworks", label: "允许同步的网段", type: "list", hint: "按实际网络规划填写，例如 192.0.2.0/24", defaultValue: "" }
  ],
  rsyslog: [
    { key: "transport", label: "接收协议", type: "select", hint: "推荐同时启用 TCP 和 UDP", defaultValue: "both", options: [{ value: "both", label: "TCP + UDP" }, { value: "tcp", label: "仅 TCP" }, { value: "udp", label: "仅 UDP" }] },
    { key: "listenPort", label: "监听端口", type: "number", hint: "默认 514", defaultValue: "514" },
    { key: "allowedNetworks", label: "允许发送日志的网段", type: "list", hint: "按实际网络规划填写，用于配置审计与后续防火墙策略", defaultValue: "" },
    { key: "storagePath", label: "集中日志目录", type: "text", hint: "必须使用管理节点绝对路径", defaultValue: "/var/log/confluent-nodes" }
  ]
};

function configValue(field: ConfigField, value: unknown) {
  if (Array.isArray(value)) return value.join(", ");
  return value === undefined || value === null || value === "" ? field.defaultValue : String(value);
}

function active(service: ServiceHealth) {
  return Object.values(service.evidence.units).some((state) => state === "active");
}

export function ServicesPage({ csrfToken, notify }: { csrfToken: string; notify: (tone: "success" | "error" | "info", message: string) => void }) {
  const services = useV2Resource<ServiceHealth[]>("/api/v2/services/health");
  const migration = useV2Resource<LegacyMigrationPreview | null>("/api/v2/migrations/legacy-preview");
  const serviceConfigs = useV2Resource<ServiceConfigSummary[]>("/api/v2/service-configs");
  const pxeRootCredential = useV2Resource<PxeRootCredentialStatus>("/api/v2/service-configs/confluent/pxe-root-credential");
  const [detail, setDetail] = useState<ServiceHealth | null>(null);
  const [migrationOpen, setMigrationOpen] = useState(false);
  const [configTarget, setConfigTarget] = useState<ServiceHealth | null>(null);
  const [configForm, setConfigForm] = useState<Record<string, string>>({});
  const [changeSummary, setChangeSummary] = useState("");
  const [configError, setConfigError] = useState("");
  const [configSaving, setConfigSaving] = useState(false);
  const [configProbe, setConfigProbe] = useState<ServiceCheckResult | null>(null);
  const [configProbeLoading, setConfigProbeLoading] = useState(false);
  const [configProbeError, setConfigProbeError] = useState("");
  const [savedConfig, setSavedConfig] = useState<ServiceConfigSummary | null>(null);
  const [applyConfirm, setApplyConfirm] = useState("");
  const [checkTarget, setCheckTarget] = useState<ServiceHealth | null>(null);
  const [checkResult, setCheckResult] = useState<ServiceCheckResult | null>(null);
  const [checkError, setCheckError] = useState("");
  const [checkLoading, setCheckLoading] = useState(false);
  const [actionTarget, setActionTarget] = useState<ServiceHealth | null>(null);
  const [action, setAction] = useState<ServiceAction>("restart");
  const [actionConfirm, setActionConfirm] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionSaving, setActionSaving] = useState(false);
  const [inlineChecks, setInlineChecks] = useState<Record<string, ServiceCheckResult>>({});
  const [inlineCheckLoading, setInlineCheckLoading] = useState<Record<string, boolean>>({});
  const [inlineCheckErrors, setInlineCheckErrors] = useState<Record<string, string>>({});
  const [remediationTarget, setRemediationTarget] = useState<{ service: ServiceHealth; remediation: ServiceRemediation } | null>(null);
  const [remediationSaving, setRemediationSaving] = useState(false);
  const [remediationError, setRemediationError] = useState("");
  const [remediationResult, setRemediationResult] = useState<RemediationResult | null>(null);
  const [rootCredentialOpen, setRootCredentialOpen] = useState(false);
  const [rootCredentialError, setRootCredentialError] = useState("");
  const [rootCredentialSaving, setRootCredentialSaving] = useState(false);
  const diagnosisSignature = services.data?.map((service) => `${service.key}:${service.status}:${service.summary}`).join("|") || "";

  useEffect(() => {
    const targets = services.data?.filter((service) => service.status !== "healthy") || [];
    if (!targets.length) return;
    let cancelled = false;
    for (const service of targets) {
      setInlineCheckLoading((current) => ({ ...current, [service.key]: true }));
      setInlineCheckErrors((current) => ({ ...current, [service.key]: "" }));
      v2Request<ServiceCheckResult>(`/api/v2/service-configs/${service.key}/check`, { method: "POST", csrfToken })
        .then((result) => { if (!cancelled) setInlineChecks((current) => ({ ...current, [service.key]: result })); })
        .catch((error) => { if (!cancelled) setInlineCheckErrors((current) => ({ ...current, [service.key]: error instanceof Error ? error.message : "自动诊断失败" })); })
        .finally(() => { if (!cancelled) setInlineCheckLoading((current) => ({ ...current, [service.key]: false })); });
    }
    return () => { cancelled = true; };
  }, [csrfToken, diagnosisSignature]);

  function openConfig(service: ServiceHealth) {
    const latest = serviceConfigs.data?.find((item) => item.key === service.key);
    const fields = configFields[service.key] || [];
    setConfigForm(Object.fromEntries(fields.map((field) => [field.key, configValue(field, latest?.config[field.key])])));
    setChangeSummary(""); setConfigError(""); setSavedConfig(null); setApplyConfirm(""); setConfigProbe(null); setConfigProbeError(""); setConfigTarget(service);
    if (service.key === "pxe-dhcp") {
      setConfigProbeLoading(true);
      v2Request<ServiceCheckResult>(`/api/v2/service-configs/${service.key}/check`, { method: "POST", csrfToken })
        .then((result) => {
          setConfigProbe(result);
          setConfigForm((current) => current.interfaces?.trim() ? current : { ...current, interfaces: (result.configuredInterfaces?.length ? result.configuredInterfaces : result.availableInterfaces?.slice(0, 1) || []).join(", ") });
        })
        .catch((error) => setConfigProbeError(error instanceof Error ? error.message : "无法读取服务器网卡"))
        .finally(() => setConfigProbeLoading(false));
    } else setConfigProbeLoading(false);
  }

  function togglePxeInterface(name: string) {
    setConfigForm((current) => {
      const selected = new Set(String(current.interfaces || "").split(",").map((item) => item.trim()).filter(Boolean));
      if (selected.has(name)) selected.delete(name); else selected.add(name);
      return { ...current, interfaces: [...selected].join(", ") };
    });
  }

  async function saveConfig(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!configTarget) return;
    setConfigSaving(true); setConfigError("");
    const config = Object.fromEntries((configFields[configTarget.key] || []).map((field) => {
      const value = configForm[field.key] || "";
      if (field.type === "list") return [field.key, value.split(",").map((item) => item.trim()).filter(Boolean)];
      if (field.type === "number") return [field.key, Number(value)];
      if (field.type === "boolean") return [field.key, value === "true"];
      return [field.key, value.trim()];
    }));
    try {
      const saved = await v2Request<ServiceConfigSummary>(`/api/v2/service-configs/${configTarget.key}/drafts`, { method: "POST", csrfToken, body: JSON.stringify({ config, changeSummary }) });
      setSavedConfig(saved); setApplyConfirm(""); serviceConfigs.refresh();
      notify("success", `${configTarget.name} 配置 v${saved.version} 已保存并通过格式校验`);
    } catch (error) { setConfigError(error instanceof Error ? error.message : "配置保存失败"); }
    finally { setConfigSaving(false); }
  }

  async function applyConfig() {
    if (!configTarget || !savedConfig) return;
    setConfigSaving(true); setConfigError("");
    try {
      await v2Request(`/api/v2/service-configs/${configTarget.key}/versions/${savedConfig.version}/apply`, { method: "POST", csrfToken, body: JSON.stringify({ confirmText: applyConfirm }) });
      notify("success", `${configTarget.name} 配置 v${savedConfig.version} 已应用到服务器`);
      setConfigTarget(null); setSavedConfig(null); serviceConfigs.refresh(); services.refresh();
    } catch (error) { setConfigError(error instanceof Error ? error.message : "配置应用失败"); }
    finally { setConfigSaving(false); }
  }

  async function runCheck(service: ServiceHealth) {
    setCheckTarget(service); setCheckResult(null); setCheckError(""); setCheckLoading(true);
    try {
      const result = await v2Request<ServiceCheckResult>(`/api/v2/service-configs/${service.key}/check`, { method: "POST", csrfToken });
      setCheckResult(result); setInlineChecks((current) => ({ ...current, [service.key]: result }));
    }
    catch (error) { setCheckError(error instanceof Error ? error.message : "配置检查失败"); }
    finally { setCheckLoading(false); }
  }

  function openActions(service: ServiceHealth) {
    const nextAction: ServiceAction = service.controlMode === "protected" ? "restart" : active(service) ? "restart" : "start";
    setActionTarget(service); setAction(nextAction); setActionConfirm(""); setActionError("");
  }

  async function executeAction() {
    if (!actionTarget) return;
    setActionSaving(true); setActionError("");
    try {
      await v2Request(`/api/v2/service-configs/${actionTarget.key}/actions`, { method: "POST", csrfToken, body: JSON.stringify({ action, confirmText: actionConfirm }) });
      notify("success", `${actionTarget.name} ${action === "start" ? "启动" : action === "stop" ? "停止" : "重启"}完成`);
      setActionTarget(null); services.refresh();
    } catch (error) { setActionError(error instanceof Error ? error.message : "服务操作失败"); }
    finally { setActionSaving(false); }
  }

  function openRemediation(service: ServiceHealth, remediation: ServiceRemediation) {
    setCheckTarget(null); setRemediationTarget({ service, remediation }); setRemediationError(""); setRemediationResult(null);
  }

  async function executeRemediation() {
    if (!remediationTarget) return;
    setRemediationSaving(true); setRemediationError("");
    try {
      const { service, remediation } = remediationTarget;
      const result = await v2Request<RemediationResult>(`/api/v2/service-configs/${service.key}/remediations/${remediation.id}`, { method: "POST", csrfToken, body: JSON.stringify({ confirmText: serviceNames[service.key] }) });
      setRemediationResult(result);
      notify("success", "DNS 冲突已修复并成功启动");
      services.refresh();
      const checked = await v2Request<ServiceCheckResult>(`/api/v2/service-configs/${service.key}/check`, { method: "POST", csrfToken });
      setInlineChecks((current) => ({ ...current, [service.key]: checked }));
    } catch (error) { setRemediationError(error instanceof Error ? error.message : "自动修复失败"); }
    finally { setRemediationSaving(false); }
  }

  async function savePxeRootCredential(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget); const password = String(form.get("password") || ""); const confirmPassword = String(form.get("confirmPassword") || "");
    if (password.length < 12) { setRootCredentialError("root 密码至少需要 12 个字符。"); return; }
    if (password !== confirmPassword) { setRootCredentialError("两次输入的 root 密码不一致。"); return; }
    setRootCredentialSaving(true); setRootCredentialError("");
    try {
      await v2Request<PxeRootCredentialStatus>("/api/v2/service-configs/confluent/pxe-root-credential", { method: "POST", csrfToken, body: JSON.stringify({ password, confirmPassword }) });
      notify("success", "统一的 PXE 安装 root 密码已保存，everything 组内节点将自动继承"); setRootCredentialOpen(false); pxeRootCredential.refresh();
    } catch (error) { setRootCredentialError(error instanceof Error ? error.message : "PXE 安装 root 密码保存失败"); }
    finally { setRootCredentialSaving(false); }
  }

  if (services.loading) return <Loading label="正在探测集群基础服务" />;
  if (services.error || !services.data) return <ErrorState message={services.error || "服务状态不可用"} retry={services.refresh} />;
  const failed = services.data.filter((service) => service.status !== "healthy").length;
  return <div className="v2-services-page">
    <div className="v2-page-heading"><div><h1>服务配置</h1><span>统一监控、检查配置并管理 Confluent 部署链路相关服务</span></div><Button onClick={services.refresh} icon={<IconRefresh size={15} />}>重新探测</Button></div>
    {failed > 0 && <div className="v2-service-warning"><IconAlertTriangle size={20} /><div><strong>{failed} 个服务存在异常，系统正在分析原因</strong><span>可安全自动处理的问题会提供修复按钮；需要人工处理的问题会给出明确步骤。</span></div></div>}
    <section className="v2-migration-panel">
      <header><div><IconDatabaseImport size={20} /><span><strong>旧版数据迁移盘点</strong><small>只读检查 SQLite 与 PostgreSQL 的新增、合并和冲突，不执行迁移</small></span></div><Button onClick={migration.refresh} loading={migration.loading} icon={<IconRefresh size={15} />}>重新盘点</Button></header>
      {migration.error ? <ErrorState message={migration.error} retry={migration.refresh} /> : migration.data ? <>
        <div className="v2-migration-stats"><div><span>旧版记录</span><strong>{migration.data.totals.legacyRecords}</strong></div><div><span>待新增</span><strong>{migration.data.totals.newRecords}</strong></div><div><span>可合并</span><strong>{migration.data.totals.mergeRecords}</strong></div><div className={migration.data.totals.blockingIssues ? "danger" : "success"}><span>阻断冲突</span><strong>{migration.data.totals.blockingIssues}</strong></div><div className={migration.data.totals.warnings ? "warning" : "success"}><span>人工确认</span><strong>{migration.data.totals.warnings}</strong></div></div>
        <div className="v2-migration-resources">{migration.data.resources.map((resource) => <div key={resource.key}><span>{resource.label}</span><small>旧库 {resource.legacyCount}</small><small>新增 {resource.newCount}</small><small>合并 {resource.mergeCount}</small><Status tone={resource.status === "blocked" ? "danger" : resource.status === "attention" ? "warning" : "success"}>{resource.status === "blocked" ? "有冲突" : resource.status === "attention" ? "需确认" : "可迁移"}</Status></div>)}</div>
        <footer><span>来源：{migration.data.source.databaseName} · 更新于 {new Date(migration.data.source.updatedAt).toLocaleString("zh-CN", { hour12: false })}</span><Button variant="ghost" onClick={() => setMigrationOpen(true)} disabled={migration.data.issues.length === 0}>{migration.data.issues.length ? `查看 ${migration.data.issues.length} 条问题` : "未发现问题"}</Button></footer>
      </> : <Loading label="正在只读盘点旧版数据" />}
    </section>
    <section className="v2-service-grid">{services.data.map((service) => {
      const config = serviceConfigs.data?.find((item) => item.key === service.key);
      const dependency = service.dependencyLevel || "required";
      const controlMode = service.controlMode || "independent";
      const inlineCheck = inlineChecks[service.key];
      const remediation = inlineCheck?.remediations?.[0];
      return <article key={service.key} className={`v2-service-card v2-service-card--${service.status}`}>
        <header><IconActivityHeartbeat size={23} /><div className="v2-service-badges"><Status tone={dependency === "required" || dependency === "platform" ? "info" : "neutral"}>{dependencyLabels[dependency]}</Status><Status tone={service.status === "healthy" ? "success" : service.status === "failed" ? "danger" : "warning"}>{labels[service.status]}</Status></div></header>
        <h2>{service.name}</h2><p>{service.summary}</p>
        <dl><div><dt>运行状态</dt><dd>{active(service) ? "运行中" : controlMode === "inherited" ? "随 Confluent" : "已停止"}</dd></div><div><dt>监听端口</dt><dd>{service.evidence.ports.join(", ") || "无需端口"}</dd></div><div><dt>配置版本</dt><dd>{config?.version ? `v${config.version} · ${config.status === "applied" ? "已应用" : config.status === "failed" ? "应用失败" : "已校验"}` : "未登记"}</dd></div>{service.key === "confluent" && <div><dt>PXE root 密码</dt><dd><Status tone={pxeRootCredential.data?.configured ? "success" : "warning"}>{pxeRootCredential.loading ? "检查中" : pxeRootCredential.data?.configured ? "已配置" : "未配置"}</Status></dd></div>}</dl>
        {service.status !== "healthy" && <section className="v2-service-incident" aria-label={`${service.name} 故障处理建议`}>
          {inlineCheckLoading[service.key] ? <div className="v2-service-incident-loading"><IconRefresh size={15} />正在分析根因...</div> : inlineCheck?.diagnosis ? <>
            <strong>{inlineCheck.diagnosis.title}</strong>
            <p><b>原因</b><span>{inlineCheck.diagnosis.cause}</span></p>
            <p><b>影响</b><span>{inlineCheck.diagnosis.impact}</span></p>
            <p><b>处理</b><span>{inlineCheck.diagnosis.recommendation}</span></p>
            {remediation && <Button variant="primary" onClick={() => openRemediation(service, remediation)} icon={<IconTool size={15} />}>{remediation.title}</Button>}
          </> : <><strong>暂时无法自动定位根因</strong><p><b>下一步</b><span>{inlineCheckErrors[service.key] || "点击配置检查获取 systemd、端口和语法结果。"}</span></p></>}
        </section>}
        <div className="v2-service-actions"><Button onClick={() => runCheck(service)} icon={<IconShieldCheck size={15} />}>配置检查</Button>{configFields[service.key] && <Button onClick={() => openConfig(service)} icon={<IconSettings size={15} />}>{service.key === "pxe-dhcp" && !config?.version ? "初始化配置" : "编辑配置"}</Button>}<Button variant="primary" onClick={() => openActions(service)} title={service.key === "pxe-dhcp" ? "启动或重启 Confluent 内置 PXE DHCP" : "启动、停止或重启服务"}>服务操作</Button></div>
        {service.key === "confluent" && <button className="v2-service-secondary-action" onClick={() => { setRootCredentialError(""); setRootCredentialOpen(true); }}>{pxeRootCredential.data?.configured ? "更换 PXE 安装密码" : "设置 PXE 安装密码"}</button>}
      </article>;
    })}</section>

    <Modal title={detail?.name || "服务运行详情"} description="展示实时进程、端口和依赖级别。" open={Boolean(detail)} onClose={() => setDetail(null)} footer={<Button variant="primary" onClick={() => setDetail(null)}>关闭</Button>}>
      {detail && <div className="v2-service-detail"><div><span>总体状态</span><Status tone={detail.status === "healthy" ? "success" : detail.status === "failed" ? "danger" : "warning"}>{labels[detail.status]}</Status></div><div><span>探测摘要</span><strong>{detail.summary}</strong></div><section><h3>systemd 单元</h3>{Object.entries(detail.evidence.units).map(([unit, status]) => <p key={unit}><code>{unit}</code><Status tone={status === "active" ? "success" : "danger"}>{status}</Status></p>)}</section></div>}
    </Modal>
    <Modal title={checkTarget ? `${checkTarget.name} 配置检查` : "服务配置检查"} description="检查 systemd 单元、配置语法、监听端口和已知冲突，不修改服务器。" open={Boolean(checkTarget)} onClose={() => { if (!checkLoading) setCheckTarget(null); }} width="760px" footer={<><Button onClick={() => checkTarget && runCheck(checkTarget)} loading={checkLoading} icon={<IconRefresh size={15} />}>重新检查</Button><Button variant="primary" onClick={() => setCheckTarget(null)} disabled={checkLoading}>关闭</Button></>}>
      {checkLoading ? <Loading label="正在执行服务器配置检查" /> : checkError ? <ErrorState message={checkError} retry={() => checkTarget && runCheck(checkTarget)} /> : checkResult && <div className="v2-service-check">
        <dl><div><dt>systemd 单元</dt><dd><code>{checkResult.unit}</code></dd></div><div><dt>运行状态</dt><dd>{checkResult.activeState}</dd></div><div><dt>开机状态</dt><dd>{checkResult.enabledState}</dd></div></dl>
        {checkResult.diagnosis && <div className="v2-service-diagnosis"><strong>{checkResult.diagnosis.title}</strong><p><b>原因</b>{checkResult.diagnosis.cause}</p><p><b>影响</b>{checkResult.diagnosis.impact}</p><p><b>建议</b>{checkResult.diagnosis.recommendation}</p>{checkTarget && checkResult.remediations?.map((item) => <Button key={item.id} variant="primary" onClick={() => openRemediation(checkTarget, item)} icon={<IconTool size={15} />}>{item.title}</Button>)}</div>}
        <section>{checkResult.checks.map((item) => <article key={item.key}><Status tone={item.status === "passed" ? "success" : item.status === "failed" ? "danger" : "warning"}>{item.status === "passed" ? "通过" : item.status === "failed" ? "失败" : "注意"}</Status><div><strong>{item.label}</strong><span>{item.message}</span></div></article>)}</section>
        {checkResult.controlReason && <p className="v2-managed-note">{checkResult.controlReason}</p>}
      </div>}
    </Modal>
    <Modal title="修复 DNS 配置冲突" description="系统将执行固定的安全修复流程，不会删除原配置。" open={Boolean(remediationTarget)} onClose={() => { if (!remediationSaving) setRemediationTarget(null); }} width="660px" footer={remediationResult ? <Button variant="primary" onClick={() => setRemediationTarget(null)}>完成</Button> : <><Button onClick={() => setRemediationTarget(null)} disabled={remediationSaving}>取消</Button><Button variant="primary" onClick={executeRemediation} loading={remediationSaving}>确认修复并启动</Button></>}>
      {remediationTarget && <div className="v2-remediation"><div className="v2-remediation-summary"><IconShieldCheck size={22} /><div><strong>{remediationTarget.remediation.title}</strong><span>{remediationTarget.remediation.description}</span></div></div>{remediationResult ? <div className="v2-remediation-result"><Status tone="success">修复成功</Status><strong>DNS 已正常启动</strong><span>已停用冲突文件：{remediationResult.disabledFiles.join("、") || "无需处理"}</span><span>备份目录：<code>{remediationResult.backup}</code></span></div> : <ol>{remediationTarget.remediation.steps.map((step) => <li key={step}>{step}</li>)}</ol>}{remediationError && <div className="v2-config-error">{remediationError}</div>}</div>}
    </Modal>
    <Modal title={actionTarget ? `${actionTarget.name} 服务操作` : "服务操作"} description="操作由 root 特权代理通过服务白名单执行，并写入审计记录。" open={Boolean(actionTarget)} onClose={() => { if (!actionSaving) setActionTarget(null); }} width="620px" footer={<><Button onClick={() => setActionTarget(null)} disabled={actionSaving}>取消</Button><Button variant="primary" onClick={executeAction} loading={actionSaving} disabled={!actionTarget || actionConfirm !== serviceNames[actionTarget.key]}>确认执行</Button></>}>
      {actionTarget && <div className="v2-service-control"><div className="v2-service-control-options">{actionTarget.controlMode !== "protected" && <button className={action === "start" ? "active" : ""} onClick={() => setAction("start")}><IconPlayerPlay size={18} /><span>启动</span></button>}{actionTarget.controlMode !== "protected" && actionTarget.key !== "pxe-dhcp" && <button className={action === "stop" ? "active danger" : "danger"} onClick={() => setAction("stop")}><IconPlayerStop size={18} /><span>停止</span></button>}<button className={action === "restart" ? "active" : ""} onClick={() => setAction("restart")}><IconReload size={18} /><span>重启</span></button></div>{actionTarget.key === "pxe-dhcp" && <p className="v2-managed-note">PXE DHCP 与 Confluent API 共用父服务。本入口不会单独停止 PXE DHCP，避免中断节点安装和平台管理。</p>}<p>{action === "stop" ? "停止服务可能中断 PXE 或集群基础能力，请确认当前没有进行中的部署任务。" : action === "restart" ? "重启会产生短暂服务中断，完成后页面将自动重新探测。" : "启动服务后页面将自动重新探测运行状态。"}</p><Field label={`输入 ${serviceNames[actionTarget.key]} 确认`}><input value={actionConfirm} onChange={(event) => setActionConfirm(event.target.value)} autoComplete="off" /></Field>{actionError && <div className="v2-config-error">{actionError}</div>}</div>}
    </Modal>
    <Modal title="旧版数据迁移问题" description="阻断冲突必须先处理；警告项需要管理员确认迁移策略。" open={migrationOpen} onClose={() => setMigrationOpen(false)} width="860px" footer={<Button variant="primary" onClick={() => setMigrationOpen(false)}>关闭</Button>}><div className="v2-migration-issues">{migration.data?.issues.map((issue, index) => <article key={`${issue.code}-${issue.legacyId}-${index}`}><Status tone={issue.severity === "blocking" ? "danger" : "warning"}>{issue.severity === "blocking" ? "阻断" : "确认"}</Status><div><strong>{issue.resource} · {issue.message}</strong><span>{issue.field}{issue.value ? `：${issue.value}` : ""}</span></div></article>)}</div></Modal>
    <Modal title={configTarget ? `${configTarget.name}${configTarget.key === "pxe-dhcp" && !serviceConfigs.data?.find((item) => item.key === "pxe-dhcp")?.version ? " 初始化配置" : " 配置"}` : "服务配置"} description={savedConfig ? "配置已通过结构校验。输入服务名称确认后，特权代理将备份并应用配置。" : "先保存结构化配置版本；应用时会备份原文件、执行语法检查，失败自动恢复。"} open={Boolean(configTarget)} onClose={() => { if (!configSaving) setConfigTarget(null); }} width="760px" footer={savedConfig && configTarget ? <><Button onClick={() => { setSavedConfig(null); setApplyConfirm(""); }} disabled={configSaving}>继续修改</Button><Button variant="primary" onClick={applyConfig} loading={configSaving} disabled={applyConfirm !== serviceNames[configTarget.key]}>应用配置</Button></> : <><Button onClick={() => setConfigTarget(null)} disabled={configSaving}>取消</Button><Button variant="primary" type="submit" form="service-config-form" loading={configSaving} disabled={configProbeLoading}>保存并校验</Button></>}>
      {configTarget && !savedConfig && <form id="service-config-form" className="v2-form-grid" onSubmit={saveConfig}>{configTarget.key === "pxe-dhcp" && <div className="v2-form-span v2-pxe-config-intro"><IconShieldCheck size={22} /><div><strong>Confluent 自身提供 DHCP/ProxyDHCP</strong><span>不需要单独安装 dhcpd。平台按节点的 PXE MAC、规划 IP 和系统 Profile 返回专属引导配置，不向未知设备分配通用地址池。</span>{configProbeLoading ? <small>正在读取服务器网卡与端口状态...</small> : configProbeError ? <small className="danger">{configProbeError}</small> : <div className="v2-pxe-interface-list" aria-label="检测到的服务器网卡">{configProbe?.availableInterfaces?.map((name) => { const selected = String(configForm.interfaces || "").split(",").map((item) => item.trim()).includes(name); return <button type="button" key={name} className={selected ? "selected" : ""} aria-pressed={selected} onClick={() => togglePxeInterface(name)}>{name}</button>; })}</div>}</div></div>}{(configFields[configTarget.key] || []).map((field) => <Field key={field.key} label={field.label} hint={field.hint}>{field.type === "select" || field.type === "boolean" ? <select value={configForm[field.key] || ""} onChange={(event) => setConfigForm((current) => ({ ...current, [field.key]: event.target.value }))}>{field.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select> : <input type={field.type === "number" ? "number" : "text"} value={configForm[field.key] || ""} onChange={(event) => setConfigForm((current) => ({ ...current, [field.key]: event.target.value }))} required={!(["listenAddresses", "dnsServers", "defaultGateway"]).includes(field.key)} />}</Field>)}<Field label="变更说明" hint="说明调整原因，便于差异审查和审计"><textarea value={changeSummary} onChange={(event) => setChangeSummary(event.target.value)} minLength={4} maxLength={500} required /></Field>{configError && <div className="v2-config-error">{configError}</div>}</form>}
      {configTarget && savedConfig && <div className="v2-apply-confirm"><IconShieldCheck size={24} /><div><strong>配置 v{savedConfig.version} 已校验</strong><span>应用前将备份当前配置；服务正在运行时，应用成功后会自动重启。</span></div><Field label={`输入 ${serviceNames[configTarget.key]} 确认应用`}><input value={applyConfirm} onChange={(event) => setApplyConfirm(event.target.value)} autoComplete="off" /></Field>{configError && <div className="v2-config-error">{configError}</div>}</div>}
    </Modal>
    <Modal title="PXE 安装 root 密码" description="该密码写入 Confluent 的 everything 全局节点组，所有通过 PXE 安装的节点统一继承。" open={rootCredentialOpen} onClose={() => { if (!rootCredentialSaving) setRootCredentialOpen(false); }} width="620px" footer={<><Button onClick={() => setRootCredentialOpen(false)} disabled={rootCredentialSaving}>取消</Button><Button variant="primary" type="submit" form="pxe-root-credential-form" loading={rootCredentialSaving}>保存统一密码</Button></>}><form id="pxe-root-credential-form" className="v2-form-grid v2-credential-form" onSubmit={savePxeRootCredential}><Field label="新 root 密码"><input name="password" type="password" minLength={12} required autoComplete="new-password" /></Field><Field label="确认 root 密码"><input name="confirmPassword" type="password" minLength={12} required autoComplete="new-password" /></Field><p className="v2-form-span v2-credential-help">密码至少 12 位。已有密码不会回显，保存后将直接替换。</p><div className="v2-form-span v2-credential-scope"><strong>生效范围：everything 节点组</strong><span>新增节点和现有节点只要属于该组，就会继承统一的安装密码。</span></div>{rootCredentialError && <div className="v2-form-span v2-config-error">{rootCredentialError}</div>}</form></Modal>
  </div>;
}
