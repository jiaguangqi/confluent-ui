import {
  Activity,
  AlertTriangle,
  Box,
  Braces,
  DatabaseBackup,
  Gauge,
  GitBranch,
  HardDrive,
  KeyRound,
  Layers3,
  LayoutDashboard,
  ListTree,
  MonitorCog,
  Network,
  Power,
  Radar,
  Server,
  ShieldCheck,
  TerminalSquare,
  UsersRound,
  Workflow,
  Wrench
} from "lucide-react";

export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

export type NavItem = {
  id: string;
  label: string;
  group: string;
  icon: typeof LayoutDashboard;
};

export type NodeRecord = {
  name: string;
  status: "在线" | "离线" | "警告" | "部署中";
  ip: string;
  role: "GPU" | "Compute" | "Storage" | "Login" | "Management";
  model: string;
  location: string;
  bmc: string;
  profile: string;
};

export type AttributeRecord = {
  key: string;
  value: string;
  source: "节点" | "组继承" | "表达式" | "发现";
  object: string;
  description: string;
  sensitive?: boolean;
};

export const navItems: NavItem[] = [
  { id: "dashboard", label: "总览", group: "运维总览", icon: LayoutDashboard },
  { id: "nodes", label: "节点管理", group: "节点资产", icon: Server },
  { id: "attributes", label: "节点属性", group: "节点资产", icon: ListTree },
  { id: "groups", label: "节点分组", group: "节点资产", icon: Layers3 },
  { id: "discovery", label: "节点发现", group: "装机部署", icon: Radar },
  { id: "profiles", label: "OS Profile", group: "装机部署", icon: Box },
  { id: "deploy", label: "部署管理", group: "装机部署", icon: Workflow },
  { id: "power", label: "硬件电源", group: "硬件运维", icon: Power },
  { id: "firmware", label: "固件管理", group: "硬件运维", icon: Wrench },
  { id: "health", label: "健康传感器", group: "硬件运维", icon: Gauge },
  { id: "network", label: "网络管理", group: "网络存储", icon: Network },
  { id: "topology", label: "拓扑视图", group: "网络存储", icon: GitBranch },
  { id: "storage", label: "存储管理", group: "网络存储", icon: HardDrive },
  { id: "users", label: "用户权限", group: "权限审计", icon: UsersRound },
  { id: "api", label: "API Explorer", group: "权限审计", icon: Braces },
  { id: "audit", label: "操作审计", group: "权限审计", icon: ShieldCheck },
  { id: "console", label: "控制台管理", group: "平台工具", icon: TerminalSquare },
  { id: "backup", label: "备份恢复", group: "平台工具", icon: DatabaseBackup },
  { id: "ha", label: "Collective / HA", group: "平台工具", icon: MonitorCog },
  { id: "events", label: "事件告警", group: "平台工具", icon: AlertTriangle },
  { id: "activity", label: "运行视图", group: "平台工具", icon: Activity },
  { id: "secrets", label: "凭据管理", group: "平台工具", icon: KeyRound }
];

export const nodes: NodeRecord[] = [
  { name: "gpu-node-001", status: "在线", ip: "198.51.100.119", role: "GPU", model: "ThinkSystem SR670 V2", location: "R01-U18", bmc: "192.0.2.126", profile: "rocky9-gpu" },
  { name: "gpu-node-002", status: "警告", ip: "198.51.100.120", role: "GPU", model: "ThinkSystem SR670 V2", location: "R01-U20", bmc: "192.0.2.127", profile: "rocky9-gpu" },
  { name: "compute-001", status: "在线", ip: "198.51.100.47", role: "Compute", model: "PowerEdge R760", location: "R02-U08", bmc: "192.0.2.61", profile: "rocky9-compute" },
  { name: "compute-002", status: "部署中", ip: "198.51.100.48", role: "Compute", model: "PowerEdge R760", location: "R02-U10", bmc: "192.0.2.62", profile: "rocky9-compute" },
  { name: "storage-01", status: "在线", ip: "198.51.100.75", role: "Storage", model: "ThinkSystem SR650", location: "R03-U12", bmc: "192.0.2.96", profile: "almalinux10" },
  { name: "login-01", status: "在线", ip: "198.51.100.103", role: "Login", model: "PowerEdge R650", location: "R04-U04", bmc: "192.0.2.131", profile: "ubuntu24.04" },
  { name: "mgmt-01", status: "在线", ip: "198.51.100.10", role: "Management", model: "ThinkSystem SR630", location: "R00-U02", bmc: "192.0.2.10", profile: "sles15-sp6" },
  { name: "compute-003", status: "离线", ip: "198.51.100.49", role: "Compute", model: "PowerEdge R760", location: "R02-U12", bmc: "192.0.2.63", profile: "rocky9-compute" }
];

export const attributes: AttributeRecord[] = [
  { key: "hardwaremanagement.manager", value: "192.0.2.126", source: "节点", object: "gpu-node-001", description: "BMC 管理地址" },
  { key: "hardwaremanagement.method", value: "redfish", source: "组继承", object: "gpu-nodes", description: "硬件管理协议" },
  { key: "secret.hardwaremanagementuser", value: "admin", source: "组继承", object: "gpu-nodes", description: "BMC 用户名", sensitive: true },
  { key: "secret.hardwaremanagementpassword", value: "********", source: "组继承", object: "gpu-nodes", description: "BMC 密码", sensitive: true },
  { key: "net.ipv4_address", value: "198.51.100.119", source: "发现", object: "PXE", description: "装机网络 IPv4 地址" },
  { key: "net.hwaddr", value: "02:00:00:33:44:55", source: "发现", object: "LLDP/MAC", description: "装机网卡 MAC" },
  { key: "deployment.pendingprofile", value: "rocky9-gpu", source: "节点", object: "gpu-node-001", description: "待部署 OS Profile" },
  { key: "power.pdu", value: "pdu-r01-a", source: "组继承", object: "rack-r01", description: "PDU 名称" },
  { key: "power.outlet", value: "18", source: "表达式", object: "location.u", description: "电源插口" }
];

export const genericRows = {
  groups: [
    ["everything", "1,248", "内置组", "全部节点", "86"],
    ["gpu-nodes", "128", "静态组", "GPU 集群节点", "34"],
    ["compute-nodes", "820", "noderange 组", "计算节点", "28"],
    ["storage-nodes", "64", "静态组", "存储节点", "21"],
    ["management-nodes", "12", "位置组", "管理节点", "42"]
  ],
  profiles: [
    ["rocky9-gpu", "Rocky Linux 9.3", "installtodisk", "x86_64", "已启用"],
    ["rocky9-compute", "Rocky Linux 9.3", "stateless", "x86_64", "已启用"],
    ["ubuntu24.04", "Ubuntu 24.04", "installtodisk", "x86_64", "待验证"],
    ["almalinux10", "AlmaLinux 10", "tethered", "x86_64", "已启用"],
    ["sles15-sp6", "SLES 15 SP6", "untethered", "x86_64", "已停用"]
  ],
  deploy: [
    ["deploy-20260708-001", "gpu-nodes", "rocky9-gpu", "deploy", "进行中", "66%"],
    ["deploy-20260708-002", "compute-nodes", "rocky9-compute", "deploy", "成功", "100%"],
    ["deploy-20260708-003", "storage-nodes", "almalinux10", "deploy", "失败", "30%"],
    ["deploy-20260708-004", "login-nodes", "ubuntu24.04", "deploy", "排队", "0%"]
  ],
  discovery: [
    ["SN-GPU-0008", "02:00:00:AA:10:08", "192.0.2.233", "Redfish", "待确认"],
    ["SN-GPU-0009", "02:00:00:AA:10:09", "192.0.2.234", "PXE", "已发现"],
    ["SN-CMP-0019", "02:00:00:BB:20:19", "192.0.2.244", "IPMI", "已绑定"],
    ["SN-STO-0022", "02:00:00:CC:30:22", "192.0.2.247", "CSV", "失败"]
  ],
  audit: [
    ["2026-07-08 20:12", "admin", "执行节点电源操作", "gpu-node-001", "成功", "198.51.100.28"],
    ["2026-07-08 19:44", "operator", "创建部署任务", "deploy-20260708-001", "成功", "198.51.100.29"],
    ["2026-07-08 18:20", "admin", "修改 OS Profile", "rocky9-gpu", "成功", "198.51.100.28"],
    ["2026-07-08 17:48", "viewer", "查看节点详情", "compute-001", "成功", "198.51.100.30"]
  ]
};

export const toneByStatus: Record<string, StatusTone> = {
  在线: "success",
  正常: "success",
  成功: "success",
  已启用: "success",
  已绑定: "success",
  连接正常: "success",
  已连接: "success",
  通过: "success",
  已禁用: "warning",
  超时: "warning",
  不可用: "warning",
  警告: "warning",
  待确认: "warning",
  待验证: "warning",
  需重启: "warning",
  同步中: "info",
  提示: "info",
  部署中: "info",
  进行中: "info",
  已发现: "info",
  排队: "neutral",
  离线: "danger",
  失败: "danger",
  不可达: "danger",
  代理不可用: "warning",
  使用演示数据: "warning",
  已停用: "neutral"
};
