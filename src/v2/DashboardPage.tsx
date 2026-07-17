import {
  IconAlertTriangle, IconChevronRight, IconClock, IconDatabase, IconFileText, IconHexagon,
  IconHierarchy3, IconLoader2, IconNetwork, IconPhoto, IconServer, IconTopologyComplex, IconUpload, IconUsersGroup, IconWorld
} from "@tabler/icons-react";
import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts";
import { useMemo } from "react";
import { Button, EmptyState, ErrorState, Loading, Status } from "../platform/ui";
import { useV2Resource } from "./hooks";
import type { Dashboard, ResourceGroup } from "./types";

type Props = { go: (page: string) => void };
const statusLabels: Record<string, string> = { healthy: "正常", degraded: "异常", failed: "故障", unknown: "未知" };
const taskLabels: Record<string, string> = { queued: "排队中", running: "执行中", completed: "成功", failed: "失败", cancelled: "已取消" };
const serviceIcons = { confluent: IconHexagon, "pxe-dhcp": IconNetwork, tftp: IconUpload, http: IconWorld, dns: IconHierarchy3, ntp: IconClock, rsyslog: IconFileText, postgresql: IconDatabase };

function bytes(value: number) {
  if (!value) return "0 GB";
  return `${Math.round(value / 1024 / 1024 / 1024)} GB`;
}

function time(value: string) {
  if (!value) return "--";
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(value));
}

function Donut({ data, center, subtitle, colors }: { data: Array<{ name: string; value: number }>; center: string; subtitle: string; colors: string[] }) {
  return <div className="v2-donut"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={data} dataKey="value" innerRadius="66%" outerRadius="88%" paddingAngle={1.5} stroke="none">{data.map((item, index) => <Cell key={item.name} fill={colors[index % colors.length]} />)}</Pie></PieChart></ResponsiveContainer><div><strong>{center}</strong><span>{subtitle}</span></div></div>;
}

export function DashboardPage({ go }: Props) {
  const dashboard = useV2Resource<Dashboard>("/api/v2/dashboard");
  const groups = useV2Resource<ResourceGroup[]>("/api/v2/resources/groups");
  const data = dashboard.data;
  const groupRows = useMemo(() => (groups.data || []).slice(0, 5), [groups.data]);
  if (dashboard.loading && !data) return <Loading label="正在汇总集群运行状态" />;
  if (!data) return <ErrorState message={dashboard.error || "总览数据不可用"} retry={dashboard.refresh} />;
  const nodeSeries = [
    { name: "运行中", value: data.nodeSummary.running },
    { name: "安装中", value: data.nodeSummary.installing },
    { name: "已关机", value: data.nodeSummary.poweredOff },
    { name: "待配置", value: data.nodeSummary.maintenance }
  ];
  const diskSeries = [{ name: "已使用", value: data.disk.usedBytes }, { name: "可用", value: data.disk.availableBytes }];
  const kpis = [
    { label: "节点", value: data.metrics.nodes, icon: IconServer, page: "resources" },
    { label: "节点组", value: data.metrics.nodeGroups, icon: IconUsersGroup, page: "resources" },
    { label: "节点角色", value: data.metrics.nodeRoles, icon: IconTopologyComplex, page: "resources" },
    { label: "系统镜像", value: data.metrics.osImages, icon: IconPhoto, page: "templates" }
  ];
  return <div className="v2-dashboard">
    <div className="v2-dashboard-meta"><span>更新时间：{time(data.updatedAt)}{dashboard.error && <em>更新失败：{dashboard.error}</em>}</span><Button loading={dashboard.loading || groups.loading} onClick={() => { dashboard.refresh(); groups.refresh(); }}>刷新</Button></div>
    <section className="v2-kpis">{kpis.map(({ label, value, icon: Icon, page }) => <button key={label} onClick={() => go(page)}><Icon size={34} stroke={1.5} /><div><span>{label}</span><strong>{value}</strong><small>来自当前集群</small></div><IconChevronRight size={16} /></button>)}</section>
    <section className="v2-panel v2-services"><header><h2>服务健康状态</h2><button onClick={() => go("services")}>全部服务 {data.services.length} 个 <IconChevronRight size={14} /></button></header><div>{data.services.map((service) => { const ServiceIcon = serviceIcons[service.key as keyof typeof serviceIcons] || IconDatabase; return <button key={service.key} onClick={() => go("services")}><ServiceIcon size={26} stroke={1.5} /><span><strong>{service.name}</strong><small className={`v2-health v2-health--${service.status}`}>{statusLabels[service.status]}</small><em>{service.summary}</em></span></button>; })}</div></section>
    <div className="v2-overview-grid">
      <section className="v2-panel v2-node-chart"><header><h2>节点状态概览</h2></header><div className="v2-chart-body"><Donut data={nodeSeries} center={String(data.metrics.nodes)} subtitle="总节点" colors={["#2f914c", "#3477d4", "#8993a2", "#f18b22"]} /><ul>{nodeSeries.map((item, index) => <li key={item.name}><i style={{ background: ["#2f914c", "#3477d4", "#8993a2", "#f18b22"][index] }} /><span>{item.name}</span><strong>{item.value}</strong><small>{data.metrics.nodes ? Math.round(item.value / data.metrics.nodes * 100) : 0}%</small></li>)}</ul></div><button className="v2-panel-link" onClick={() => go("resources")}>查看节点详情 <IconChevronRight size={13} /></button></section>
      <section className="v2-panel v2-disk-chart"><header><h2>系统盘使用率</h2></header><div className="v2-chart-body"><Donut data={diskSeries} center={`${data.disk.usedPercent}%`} subtitle="已使用" colors={["#3477d4", "#e8ebef"]} /><dl><div><dt>总容量</dt><dd>{bytes(data.disk.totalBytes)}</dd></div><div><dt>已使用</dt><dd>{bytes(data.disk.usedBytes)}</dd></div><div><dt>可用</dt><dd>{bytes(data.disk.availableBytes)}</dd></div></dl></div><button className="v2-panel-link" onClick={() => go("services")}>查看存储详情 <IconChevronRight size={13} /></button></section>
      <section className="v2-panel v2-group-table"><header><h2>节点组分布</h2></header>{groups.loading && !groups.data ? <div className="v2-inline-state" role="status"><IconLoader2 className="c-spin" size={18} /><span>正在读取节点组</span></div> : groups.error && !groups.data ? <div className="v2-inline-state v2-inline-state--error" role="alert"><span>{groups.error}</span><button onClick={groups.refresh}>重新加载</button></div> : groupRows.length ? <table><thead><tr><th>节点组</th><th>节点数</th><th>来源</th><th>同步状态</th></tr></thead><tbody>{groupRows.map((group) => <tr key={group.id} onClick={() => go("resources")}><td><strong>{group.name}</strong></td><td>{group.members.length}</td><td>{group.source === "confluent" ? "Confluent" : "平台"}</td><td><Status tone={group.syncStatus === "synced" ? "success" : "warning"}>{group.syncStatus === "synced" ? "已同步" : "待同步"}</Status></td></tr>)}</tbody></table> : <EmptyState title="暂无节点组" description="从 Confluent 同步后会显示组成员分布。" />}<button className="v2-panel-link" onClick={() => go("resources")}>查看全部节点组 <IconChevronRight size={13} /></button></section>
    </div>
    <div className="v2-activity-grid">
      <div>
        <section className="v2-panel v2-table-panel"><header><h2>当前任务 <span>{data.activeTasks.length}</span></h2><button onClick={() => go("operations")}>全部任务 <IconChevronRight size={13} /></button></header>{data.activeTasks.length ? <table><thead><tr><th>任务名称</th><th>目标节点</th><th>进度</th><th>当前阶段</th></tr></thead><tbody>{data.activeTasks.map((task) => <tr key={task.id}><td><strong>{task.name}</strong></td><td>{task.target || "--"}</td><td><div className="v2-progress"><i style={{ width: `${task.progress}%` }} /></div> {task.progress}%</td><td>{task.stage || taskLabels[task.status]}</td></tr>)}</tbody></table> : <EmptyState title="当前没有执行中的任务" description="部署和批量运维任务开始后会实时显示进度。" />}</section>
        <section className="v2-panel v2-table-panel"><header><h2>最近任务记录</h2><button onClick={() => go("operations")}>全部记录 <IconChevronRight size={13} /></button></header>{data.recentTasks.length ? <table><thead><tr><th>任务名称</th><th>目标节点</th><th>状态</th><th>开始时间</th></tr></thead><tbody>{data.recentTasks.map((task) => <tr key={task.id}><td><strong>{task.name}</strong></td><td>{task.target || "--"}</td><td><Status tone={task.status === "completed" ? "success" : "danger"}>{taskLabels[task.status] || task.status}</Status></td><td>{time(task.createdAt)}</td></tr>)}</tbody></table> : <EmptyState title="暂无历史任务" description="完成或失败的任务会保留在这里。" />}</section>
      </div>
      <section className="v2-panel v2-alerts"><header><h2>告警与事件 <span>{data.alerts.length}</span></h2><button onClick={() => go("services")}>全部告警 <IconChevronRight size={13} /></button></header>{data.alerts.length ? <div>{data.alerts.map((alert) => <button key={alert.id} onClick={() => go("services")}><Status tone={alert.severity === "critical" ? "danger" : alert.severity === "warning" ? "warning" : "info"}>{alert.severity === "critical" ? "紧急" : alert.severity === "warning" ? "警告" : "提示"}</Status><span><strong>{alert.title}</strong><small>{alert.message}</small></span><time>{time(alert.createdAt)}</time></button>)}</div> : <div className="v2-alert-empty"><IconAlertTriangle size={28} /><strong>当前没有未处理告警</strong><span>服务和任务异常会自动显示在这里。</span></div>}</section>
    </div>
  </div>;
}
