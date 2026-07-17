import { FormEvent, KeyboardEvent, MouseEvent, ReactNode, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Bell,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Database,
  Download,
  Eye,
  FileJson2,
  Filter,
  LockKeyhole,
  LogOut,
  Menu,
  Plus,
  Power,
  Radar,
  RefreshCw,
  Search,
  Send,
  Server,
  Settings,
  Shield,
  Upload,
  X
} from "lucide-react";
import { AttributeRecord, navItems, NodeRecord, toneByStatus } from "./data";

type ModalKind = "addNode" | "deploy" | "confirm" | "api" | "import" | "nodeDetail" | "nodeActions" | null;
type ToastTone = "success" | "error" | "info";

type Toast = {
  tone: ToastTone;
  text: string;
};

type AuditEvent = {
  timestamp: string;
  actor: string;
  role?: string;
  action: string;
  target?: string;
  result: string;
  requestId?: string;
  sourceIp?: string;
};

type AuthSession = {
  authenticated: boolean;
  configured?: boolean;
  user?: string;
  role?: string;
  csrfToken?: string;
};

type ProfileDiagnostic = {
  profile: string;
  ready: boolean;
  checks: Record<string, boolean>;
  repositoryChecks: { url: string; ok: boolean; status: number; message?: string }[];
  errors: { code: string; message: string; detail?: string }[];
  warnings: { code: string; message: string; detail?: string }[];
};

type DeploymentStatusRow = {
  node: string;
  state: string;
  profile: string;
  detail: string;
  progress: number | null;
};

type BackendGroup = {
  name: string;
  nodes: string[];
  attributes?: Record<string, string>;
};

type BackendOverview = {
  success: boolean;
  available: boolean;
  source: string;
  generatedAt: string;
  version?: string;
  message?: string;
  nodes: NodeRecord[];
  groups: BackendGroup[];
  profiles: string[];
  discovery: {
    count: number;
    rows: string[];
    raw: string;
  };
  hardware: {
    available: boolean;
    timedOut?: boolean;
    message: string;
    rows: { node: string; state: string; error?: boolean; message: string }[];
    raw?: string;
  };
  api: {
    http: string;
    httpEndpoint?: string;
    httpDetail?: string;
    httpAuthenticated?: boolean;
    httpUser?: string;
    httpRole?: string;
    httpChecks?: { path: string; status: number; ok: boolean }[];
    cli: string;
    pythonClient: string;
  };
  paths?: Record<string, string>;
  warnings: string[];
  commandMap: string[][];
};

type DiscoveryCandidate = {
  id: string;
  record: string;
  macIp: string;
  source: string;
  method: string;
  status: string;
  raw: string;
  serial?: string;
  uuid?: string;
  mac?: string;
};

type DiscoveryModalKind = "import" | "assign" | "detail" | null;

type OsProfileRecord = {
  name: string;
  os: string;
  mode: string;
  arch: string;
  ready: string;
  status: string;
  source: "Confluent 后端";
};

type ProfileModalKind = "detail" | "source" | "precheck" | "baseline" | null;

type ProfileBaseline = {
  success: boolean;
  executed?: boolean;
  message?: string;
  profile: string;
  ready: boolean;
  checks: { key: string; label: string; ready: boolean; detail: string }[];
  backup?: string;
};

type DeploymentInfo = {
  success: boolean;
  profiles: string[];
  profileDiagnostics?: ProfileDiagnostic[];
  osProfileDir: string;
};

type FirmwareRow = {
  name: string;
  type: string;
  status: string;
  updatedAt: string;
  command: string;
  purpose: string;
  risk: string;
  stdout?: string;
  stderr?: string;
};

type FirmwareStatus = {
  success: boolean;
  available: boolean;
  message: string;
  generatedAt: string;
  commands: {
    list: string;
    updatestatus: string;
    update: string;
  };
  rows: FirmwareRow[];
};

type FirmwareModalKind = "create" | "detail" | "delete" | null;

type PxePreflight = {
  success: boolean;
  ready: boolean;
  generatedAt: string;
  profiles: string[];
  readyProfiles: string[];
  profileFiles: ProfileDiagnostic[];
  checks: { key: string; label: string; status: string; detail: string }[];
  recommendedTemplate: {
    nodeName: string;
    mac: string;
    ip: string;
    gateway: string;
    groups: string;
    profile: string;
    ntpServers?: string;
    sshTrustNodes?: string;
  };
  commands: {
    define: string;
    prepareDeploy: string;
  };
};

let csrfToken = "";

async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}) {
  const method = String(init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  if (!["GET", "HEAD"].includes(method) && csrfToken) headers.set("x-csrf-token", csrfToken);
  const response = await fetch(input, { ...init, headers, credentials: "same-origin" });
  if (response.status === 401) window.dispatchEvent(new Event("confluent-auth-expired"));
  return response;
}

type PxeActionResult = {
  success: boolean;
  executed?: boolean;
  message: string;
  errors?: string[];
  warnings?: string[];
  commands?: {
    define: string[];
    prepareDeploy: string[];
  };
  command?: string;
  stdout?: string;
  stderr?: string;
};

const pageTitles: Record<string, string> = {
  dashboard: "集群总览 Dashboard",
  nodes: "节点列表",
  attributes: "节点属性管理",
  groups: "节点分组",
  discovery: "节点发现 / 自动纳管",
  profiles: "OS Profile 管理",
  deploy: "部署任务 / nodedeploy",
  power: "硬件电源管理",
  firmware: "固件管理",
  health: "传感器 / 健康状态",
  network: "网络配置",
  topology: "拓扑视图",
  storage: "存储管理",
  users: "用户与权限",
  api: "API Explorer",
  audit: "操作审计",
  console: "控制台管理 / nodeconsole",
  backup: "数据库备份恢复",
  ha: "Collective / HA 设置",
  events: "事件告警",
  activity: "运行视图",
  secrets: "凭据管理"
};

const groupedNav = navItems.reduce<Record<string, typeof navItems>>((acc, item) => {
  acc[item.group] = [...(acc[item.group] ?? []), item];
  return acc;
}, {});

const navGroupDescriptions: Record<string, string> = {
  运维总览: "集群状态、风险入口和日常运维工作台",
  节点资产: "节点清单、节点属性和节点分组",
  装机部署: "发现裸机、准备 OS Profile、执行 PXE 部署",
  硬件运维: "电源控制、固件状态和传感器健康",
  网络存储: "网络配置、拓扑关系和存储部署预览",
  权限审计: "用户权限、API 调试和操作审计",
  平台工具: "控制台、备份、高可用、事件和凭据"
};

const navGroupPreviews: Record<string, string> = {
  运维总览: "总览",
  节点资产: "节点 / 属性 / 分组",
  装机部署: "发现 / Profile / 部署",
  硬件运维: "电源 / 固件 / 健康",
  网络存储: "网络 / 拓扑 / 存储",
  权限审计: "用户 / API / 审计",
  平台工具: "控制台 / 备份 / 告警"
};

const navGroups = Object.entries(groupedNav).map(([group, items]) => ({
  id: group,
  label: group,
  description: navGroupDescriptions[group] ?? "Confluent 管理功能",
  preview: navGroupPreviews[group] ?? items.map((item) => item.label).join(" / "),
  icon: items[0]?.icon ?? Server,
  items
}));

const getGroupForPage = (page: string) => navItems.find((item) => item.id === page)?.group ?? navGroups[0]?.id ?? "运维总览";

const emptyNode: NodeRecord = {
  name: "未选择节点",
  status: "警告",
  ip: "未配置",
  role: "Management",
  model: "未读取",
  location: "未配置",
  bmc: "未配置",
  profile: "未设置"
};

function App() {
  const [signedIn, setSignedIn] = useState(false);
  const [authChecking, setAuthChecking] = useState(true);
  const [authConfigured, setAuthConfigured] = useState(true);
  const [activePage, setActivePage] = useState("dashboard");
  const [selectedNode, setSelectedNode] = useState(emptyNode);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [hoveredNavGroup, setHoveredNavGroup] = useState<string | null>(null);
  const [pinnedNavGroup, setPinnedNavGroup] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("全部");
  const [roleFilter, setRoleFilter] = useState("全部");
  const [modal, setModal] = useState<ModalKind>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [busyAction, setBusyAction] = useState("");
  const [pageLoading, setPageLoading] = useState(false);
  const [showEmpty, setShowEmpty] = useState(false);
  const [apiError, setApiError] = useState("");
  const [backendOverview, setBackendOverview] = useState<BackendOverview | null>(null);
  const [backendLoading, setBackendLoading] = useState(false);
  const [backendError, setBackendError] = useState("");

  useEffect(() => {
    let active = true;
    apiFetch("/api/auth/session", { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json() as AuthSession;
        if (!active) return;
        csrfToken = data.csrfToken || "";
        setSignedIn(Boolean(data.authenticated));
        setAuthConfigured(data.configured !== false);
      })
      .catch(() => {
        if (active) setAuthConfigured(false);
      })
      .finally(() => {
        if (active) setAuthChecking(false);
      });
    const expire = () => {
      csrfToken = "";
      setSignedIn(false);
    };
    window.addEventListener("confluent-auth-expired", expire);
    return () => {
      active = false;
      window.removeEventListener("confluent-auth-expired", expire);
    };
  }, []);

  const showToast = (tone: ToastTone, text: string) => {
    setToast({ tone, text });
    window.setTimeout(() => setToast(null), 2600);
  };

  const runAction = (key: string, successText: string, next?: () => void) => {
    if (busyAction) return;
    setBusyAction(key);
    window.setTimeout(() => {
      setBusyAction("");
      next?.();
      showToast("success", successText);
    }, 720);
  };

  const openPage = (page: string) => {
    setActivePage(page);
    setMobileNavOpen(false);
    if (!pinnedNavGroup) setHoveredNavGroup(null);
    setShowEmpty(false);
    setApiError("");
    setPageLoading(true);
    window.setTimeout(() => setPageLoading(false), 360);
  };

  const loadBackendOverview = async () => {
    setBackendLoading(true);
    setBackendError("");
    try {
      const response = await apiFetch("/api/confluent/overview", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as BackendOverview;
      setBackendOverview(data);
      if (data.nodes?.length) setSelectedNode(data.nodes[0]);
    } catch (error) {
      setBackendError(error instanceof Error ? error.message : "无法连接后端代理");
    } finally {
      setBackendLoading(false);
    }
  };

  useEffect(() => {
    if (!signedIn) return;
    void loadBackendOverview();
    const timer = window.setInterval(() => { void loadBackendOverview(); }, 60_000);
    return () => window.clearInterval(timer);
  }, [signedIn]);

  const login = async (account: string, password: string) => {
    if (busyAction) return "当前有操作正在进行，请稍后重试。";
    setBusyAction("login");
    try {
      const response = await apiFetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ account, password })
      });
      const data = await response.json() as AuthSession & { message?: string };
      if (!response.ok || !data.authenticated) return data.message || "登录失败。";
      csrfToken = data.csrfToken || "";
      setSignedIn(true);
      setAuthConfigured(true);
      showToast("success", "登录成功，已进入控制台");
      return "";
    } catch {
      return "无法连接认证服务，请检查服务状态。";
    } finally {
      setBusyAction("");
    }
  };

  const signOut = async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } finally {
      csrfToken = "";
      setSignedIn(false);
      setModal(null);
    }
  };

  if (authChecking) return <LoadingState />;

  if (!signedIn) {
    return <LoginPage busy={busyAction === "login"} configured={authConfigured} onLogin={login} />;
  }

  return (
    <div className={`app-shell ${pinnedNavGroup ? "is-nav-locked" : ""}`}>
      <Sidebar
        activePage={activePage}
        activeGroup={getGroupForPage(activePage)}
        hoveredGroup={hoveredNavGroup}
        pinnedGroup={pinnedNavGroup}
        mobileOpen={mobileNavOpen}
        onHoverGroup={setHoveredNavGroup}
        onPinGroup={(group) => {
          setPinnedNavGroup(group);
          setHoveredNavGroup(null);
        }}
        onUnpinGroup={() => setPinnedNavGroup(null)}
        onOpenPage={openPage}
        onCloseMobile={() => {
          setMobileNavOpen(false);
          setHoveredNavGroup(null);
        }}
      />
      <main className="workspace">
        <Topbar
          title={pageTitles[activePage]}
          onOpenMobile={() => setMobileNavOpen(true)}
          onRefresh={() => {
            void loadBackendOverview();
            runAction("refresh", "页面数据已刷新");
          }}
          onSignOut={() => setModal("confirm")}
          onSearch={(value) => { setQuery(value); openPage("nodes"); }}
          busy={busyAction === "refresh"}
        />
        <section className="content">
          {pageLoading ? (
            <LoadingState />
          ) : (
            <PageSwitch
              activePage={activePage}
              selectedNode={selectedNode}
              setSelectedNode={setSelectedNode}
              query={query}
              setQuery={setQuery}
              statusFilter={statusFilter}
              setStatusFilter={setStatusFilter}
              roleFilter={roleFilter}
              setRoleFilter={setRoleFilter}
              showEmpty={showEmpty}
              setShowEmpty={setShowEmpty}
              apiError={apiError}
              setApiError={setApiError}
              busyAction={busyAction}
              runAction={runAction}
              showToast={showToast}
              openPage={openPage}
              setModal={setModal}
              backendOverview={backendOverview}
              backendLoading={backendLoading}
              backendError={backendError}
              reloadBackend={loadBackendOverview}
            />
          )}
        </section>
      </main>
      <ModalHost
        modal={modal}
        busyAction={busyAction}
        close={() => setModal(null)}
        runAction={runAction}
        openPage={openPage}
        selectedNode={selectedNode}
        onSignOut={() => void signOut()}
        showToast={showToast}
      />
      {toast && <ToastMessage toast={toast} onClose={() => setToast(null)} />}
    </div>
  );
}

function LoginPage({ busy, configured, onLogin }: { busy: boolean; configured: boolean; onLogin: (account: string, password: string) => Promise<string> }) {
  const [form, setForm] = useState({ account: "", password: "" });
  const [error, setError] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!form.account.trim()) {
      setError("请输入用户名或邮箱");
      return;
    }
    if (form.password.length < 12) {
      setError("密码至少需要 12 位");
      return;
    }
    setError("");
    const message = await onLogin(form.account.trim(), form.password);
    if (message) setError(message);
  };

  return (
    <div className="login-page">
      <section className="login-panel">
        <div className="brand-lockup">
          <span className="brand-mark">C</span>
          <div>
            <strong>Confluent</strong>
            <small>裸金属集群管理平台</small>
          </div>
        </div>
        <div className="login-copy">
          <h1>Confluent 裸金属集群管理平台</h1>
          <p>现代化 · 安全 · 自动化的物理集群全生命周期管理控制台。</p>
        </div>
        <form className="login-form" onSubmit={submit}>
          <label>
            用户名 / 邮箱
            <input autoComplete="username" value={form.account} onChange={(event) => setForm({ ...form, account: event.target.value })} placeholder="请输入用户名或邮箱" disabled={busy} />
          </label>
          <label>
            密码
            <input autoComplete="current-password" type="password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} placeholder="请输入密码" disabled={busy} />
          </label>
          <div className="form-row">
            <label className="check-line">
              <input type="checkbox" defaultChecked /> 记住我
            </label>
            <button className="link-button" type="button" onClick={() => setError("请联系系统管理员重置密码")}>
              忘记密码
            </button>
          </div>
          <div className="mfa-note">
            <Shield size={16} />
            管理会话使用 HttpOnly Cookie、CSRF 校验和操作审计保护。
          </div>
          {!configured && <div className="inline-error">认证尚未配置，请先在管理服务器设置管理员密码哈希和会话密钥。</div>}
          {error && <div className="inline-error">{error}</div>}
          <button className="primary-button wide" type="submit" disabled={busy || !configured}>
            {busy ? "登录中..." : "登录"}
          </button>
        </form>
        <footer>© 2026 Confluent 管理控制台</footer>
      </section>
      <section className="login-visual" aria-label="服务器集群示意图">
        <div className="server-illustration">
          {["Management", "GPU", "Compute", "Storage"].map((label, index) => (
            <div className="server-blade" key={label} style={{ transform: `translateY(${index * 12}px)` }}>
              <span>{label}</span>
              <i />
              <i />
              <i />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function Sidebar({
  activePage,
  activeGroup,
  hoveredGroup,
  pinnedGroup,
  mobileOpen,
  onHoverGroup,
  onPinGroup,
  onUnpinGroup,
  onOpenPage,
  onCloseMobile
}: {
  activePage: string;
  activeGroup: string;
  hoveredGroup: string | null;
  pinnedGroup: string | null;
  mobileOpen: boolean;
  onHoverGroup: (group: string | null) => void;
  onPinGroup: (group: string) => void;
  onUnpinGroup: () => void;
  onOpenPage: (page: string) => void;
  onCloseMobile: () => void;
}) {
  const visibleGroupId = pinnedGroup ?? hoveredGroup ?? activeGroup;
  const visibleGroup = navGroups.find((group) => group.id === visibleGroupId) ?? navGroups[0];
  const panelOpen = Boolean(hoveredGroup || pinnedGroup || mobileOpen);
  const locked = Boolean(pinnedGroup);

  const openSecondaryPage = (page: string) => {
    onOpenPage(page);
    if (!locked) onHoverGroup(null);
  };

  return (
    <>
      <aside
        className={`sidebar ${mobileOpen ? "mobile-open" : ""} ${locked ? "is-locked" : ""} ${panelOpen ? "has-panel" : ""}`}
        onMouseLeave={() => onHoverGroup(null)}
      >
        <section className="primary-sidebar" aria-label="一级导航">
          <div className="sidebar-head">
            <span className="brand-mark">C</span>
            {!locked && (
              <div>
                <strong>Confluent</strong>
                <small>裸金属管理</small>
              </div>
            )}
            <button className="icon-button mobile-close" onClick={onCloseMobile} aria-label="关闭导航">
              <X size={18} />
            </button>
          </div>
          <nav className="primary-nav">
            {navGroups.map((group) => {
              const Icon = group.icon;
              const selected = activeGroup === group.id;
              const open = visibleGroup?.id === group.id && panelOpen;
              return (
                <button
                  className={`primary-nav-item ${selected ? "active" : ""} ${open ? "is-open" : ""}`}
                  key={group.id}
                  onMouseEnter={() => onHoverGroup(group.id)}
                  onFocus={() => onHoverGroup(group.id)}
                  onClick={() => onPinGroup(group.id)}
                  title={locked ? group.label : undefined}
                  aria-expanded={open}
                >
                  <Icon size={19} />
                  {!locked && (
                    <span>
                      <b>{group.label}</b>
                      <em>{group.preview}</em>
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </section>

        {visibleGroup && (
          <section className={`secondary-sidebar ${panelOpen ? "is-open" : ""} ${locked ? "is-pinned" : ""}`} aria-label={`${visibleGroup.label} 二级导航`}>
            <div className="secondary-head">
              <div>
                <span>{locked ? "已定格" : "二级菜单"}</span>
                <strong>{visibleGroup.label}</strong>
                <small>{visibleGroup.description}</small>
              </div>
              {locked && (
                <button className="icon-button" onClick={onUnpinGroup} aria-label="取消定格二级导航" title="取消定格">
                  <ChevronLeft size={18} />
                </button>
              )}
            </div>
            <nav className="secondary-nav">
              {visibleGroup.items.map((item) => {
                const Icon = item.icon;
                return (
                  <button className={`secondary-nav-item ${activePage === item.id ? "active" : ""}`} key={item.id} onClick={() => openSecondaryPage(item.id)}>
                    <Icon size={17} />
                    <span>{item.label}</span>
                    {activePage === item.id && <CheckCircle2 size={15} />}
                  </button>
                );
              })}
            </nav>
            <div className="secondary-foot">
              <span>{locked ? "点击左上箭头可恢复宽一级菜单" : "点击一级菜单可定格二级导航"}</span>
            </div>
          </section>
        )}
      </aside>
      {mobileOpen && <button className="mobile-mask" onClick={onCloseMobile} aria-label="关闭导航遮罩" />}
    </>
  );
}

function Topbar({
  title,
  onOpenMobile,
  onRefresh,
  onSignOut,
  onSearch,
  busy
}: {
  title: string;
  onOpenMobile: () => void;
  onRefresh: () => void;
  onSignOut: () => void;
  onSearch: (value: string) => void;
  busy: boolean;
}) {
  const [searchValue, setSearchValue] = useState("");
  return (
    <header className="topbar">
      <button className="icon-button mobile-menu" onClick={onOpenMobile} aria-label="打开导航">
        <Menu size={20} />
      </button>
      <div>
        <h1>{title}</h1>
        <p>当前环境：test / staging，数据每 60 秒自动刷新</p>
      </div>
      <div className="topbar-actions">
        <form className="global-search" onSubmit={(event) => { event.preventDefault(); onSearch(searchValue.trim()); }}>
          <Search size={16} />
          <input value={searchValue} onChange={(event) => setSearchValue(event.target.value)} placeholder="搜索节点、IP、角色、Profile" aria-label="全局搜索节点" />
        </form>
        <button className="icon-button" onClick={onRefresh} disabled={busy} aria-label="刷新数据" title="刷新数据">
          <RefreshCw size={18} className={busy ? "spin" : ""} />
        </button>
        <button className="icon-button" onClick={() => window.alert("帮助中心将在接入文档站后打开")} aria-label="帮助">
          <CircleHelp size={18} />
        </button>
        <button className="icon-button" onClick={() => window.alert("当前没有新的高优先级通知")} aria-label="通知">
          <Bell size={18} />
        </button>
        <button className="user-chip" onClick={onSignOut}>
          <span>admin</span>
          <LogOut size={16} />
        </button>
      </div>
    </header>
  );
}

type PageProps = {
  activePage: string;
  selectedNode: NodeRecord;
  setSelectedNode: (node: NodeRecord) => void;
  query: string;
  setQuery: (value: string) => void;
  statusFilter: string;
  setStatusFilter: (value: string) => void;
  roleFilter: string;
  setRoleFilter: (value: string) => void;
  showEmpty: boolean;
  setShowEmpty: (value: boolean) => void;
  apiError: string;
  setApiError: (value: string) => void;
  busyAction: string;
  runAction: (key: string, successText: string, next?: () => void) => void;
  showToast: (tone: ToastTone, text: string) => void;
  openPage: (page: string) => void;
  setModal: (modal: ModalKind) => void;
  backendOverview: BackendOverview | null;
  backendLoading: boolean;
  backendError: string;
  reloadBackend: () => Promise<void>;
};

function PageSwitch(props: PageProps) {
  if (props.activePage === "dashboard") return <Dashboard {...props} />;
  if (props.activePage === "nodes") return <NodesPage {...props} />;
  if (props.activePage === "attributes") return <AttributesPage {...props} />;
  if (props.activePage === "groups") return <GroupsPage {...props} />;
  if (props.activePage === "discovery") return <DiscoveryPage {...props} />;
  if (props.activePage === "profiles") return <ProfilesPage {...props} />;
  if (props.activePage === "deploy") return <DeployPage {...props} />;
  if (props.activePage === "api") return <ApiPage {...props} />;
  if (props.activePage === "topology") return <TopologyPage {...props} />;
  if (props.activePage === "health") return <HealthPage {...props} />;
  if (props.activePage === "power") return <PowerPage {...props} />;
  if (props.activePage === "firmware") return <FirmwarePage {...props} />;
  if (props.activePage === "audit") return <AuditPage {...props} />;
  return <GenericManagementPage {...props} />;
}

function getDisplayNodes(backendOverview: BackendOverview | null) {
  return backendOverview?.available ? backendOverview.nodes ?? [] : [];
}

function getDisplayProfiles(backendOverview: BackendOverview | null) {
  return backendOverview?.available ? backendOverview.profiles ?? [] : [];
}

function formatBackendTime(value?: string) {
  if (!value) return "未同步";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function formatHttpApiStatus(overview: BackendOverview | null) {
  if (!overview?.api?.http) return "未检测";
  if (/需要配置|未配置|credential|auth required/i.test(overview.api.http)) return "需配置认证";
  return overview.api.http;
}

function Dashboard({ runAction, openPage, setModal, busyAction, backendOverview, backendLoading, backendError, reloadBackend }: PageProps) {
  const liveNodes = getDisplayNodes(backendOverview);
  const profiles = getDisplayProfiles(backendOverview);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [auditError, setAuditError] = useState("");
  const onlineCount = liveNodes.filter((node) => node.status === "在线").length;
  const warningCount = liveNodes.filter((node) => node.status === "警告" || node.status === "离线").length;
  const usingBackend = Boolean(backendOverview?.available);
  const nodeStatusDistribution = buildDistribution(liveNodes.map((node) => node.status || "未知"), ["在线", "离线", "部署中", "警告"]);
  const osDistribution = buildDistribution(liveNodes.map((node) => node.profile || "未配置"));
  const roleDistribution = buildDistribution(liveNodes.map((node) => node.role || "未配置"));

  useEffect(() => {
    let cancelled = false;
    const loadAudit = async () => {
      try {
        const response = await apiFetch("/api/confluent/audit", { cache: "no-store" });
        const data = await response.json() as { success: boolean; events?: AuditEvent[]; message?: string };
        if (!response.ok || !data.success) throw new Error(data.message || "审计事件读取失败");
        if (!cancelled) {
          setAuditEvents(data.events ?? []);
          setAuditError("");
        }
      } catch (error) {
        if (!cancelled) setAuditError(error instanceof Error ? error.message : "审计事件读取失败");
      }
    };
    void loadAudit();
    return () => { cancelled = true; };
  }, [backendOverview?.generatedAt]);

  const kpis = [
    ["节点总数", String(liveNodes.length), usingBackend ? "来自 nodelist everything" : "后端未连接", "info"],
    ["在线节点", String(onlineCount), usingBackend ? "来自 nodepower status" : "尚未读取", "success"],
    ["OS Profile", String(profiles.length), usingBackend ? "来自 osdeploy list" : "尚未读取", "warning"],
    ["告警/不可达", String(warningCount), backendOverview?.hardware?.timedOut ? "BMC 状态超时" : "需要关注", "danger"],
    ["发现候选", String(backendOverview?.discovery?.count ?? 0), usingBackend ? "来自 nodediscover list" : "尚未读取", "info"]
  ];
  const downloadHostsPreview = () => {
    const hosts = liveNodes
      .filter((node) => node.ip && node.ip !== "未配置")
      .map((node) => `${node.ip}\t${node.name}`)
      .join("\n");
    const blob = new Blob([`# hosts preview generated from /api/confluent/overview\n${hosts}\n`], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "confluent-hosts-preview.txt";
    link.click();
    URL.revokeObjectURL(url);
  };
  const dashboardActions = [
    { label: "刷新资产", busyLabel: "刷新中...", run: () => void reloadBackend() },
    { label: "查看 BMC 诊断", run: () => openPage("health") },
    { label: "生成 hosts 预览", run: downloadHostsPreview },
    { label: "查看审计入口", run: () => openPage("audit") }
  ];

  return (
    <div className="page-grid">
      <div className="hero-strip">
        <div>
          <h2>从发现到部署，再到日常运维的 Confluent 控制台</h2>
          <p>面向 HPC/AI 裸金属集群管理员，把 nodediscover、nodegroupattrib、OS Profile、nodedeploy、nodepower 和 nodesensors 组织成一条可执行工作流。</p>
        </div>
        <div className="hero-actions">
          <button className="secondary-button" onClick={() => openPage("discovery")}>
            处理发现候选
          </button>
          <button className="primary-button" onClick={() => setModal("deploy")}>
            新建部署任务
          </button>
        </div>
      </div>
      <WorkflowPanel runAction={runAction} openPage={openPage} />
      <BackendConnectionPanel
        overview={backendOverview}
        loading={backendLoading}
        error={backendError}
        onRefresh={reloadBackend}
      />
      <div className="kpi-grid">
        {kpis.map(([label, value, hint, tone]) => (
          <button className="kpi-card" key={label} onClick={() => runAction(`kpi-${label}`, `${label}卡片已选中`)}>
            <span>{label}</span>
            <strong>{value}</strong>
            <em className={`text-${tone}`}>{hint}</em>
          </button>
        ))}
      </div>
      <div className="dashboard-grid">
        <ChartCard title="节点状态分布" labels={nodeStatusDistribution.labels} values={nodeStatusDistribution.values} />
        <ChartCard title="OS Profile 分布" labels={osDistribution.labels} values={osDistribution.values} />
        <ChartCard title="节点角色分布" labels={roleDistribution.labels} values={roleDistribution.values} />
        <Card title="实时能力状态">
          <div className="detail-grid">
            <Metric label="节点数据" value={usingBackend ? `${liveNodes.length} 台` : "未连接"} tone={usingBackend ? "success" : "warning"} />
            <Metric label="BMC 探测" value={backendOverview?.hardware?.message || "未执行"} tone={backendOverview?.hardware?.available ? "success" : "warning"} />
            <Metric label="发现候选" value={`${backendOverview?.discovery?.count ?? 0} 条`} />
            <Metric label="可用 Profile" value={`${profiles.length} 个`} />
          </div>
          <div className="inline-hint">资源利用率需要节点遥测数据源；当前未接入时不生成虚假 CPU、内存或网络趋势。</div>
        </Card>
        <Card title="最近事件" action={<button className="link-button" onClick={() => openPage("events")}>全部事件</button>}>
          <AuditTimeline events={auditEvents.slice(0, 4)} error={auditError} />
        </Card>
        <Card title="重点节点健康">
          <div className="health-list">
            {liveNodes.slice(0, 5).map((node) => (
              <button className="health-row" key={node.name} onClick={() => openPage("nodes")}>
                <span>{node.name}</span>
                <Badge label={node.status} />
              </button>
            ))}
          </div>
        </Card>
      </div>
      <div className="quick-actions">
        {dashboardActions.map((action) => (
          <button className="action-tile" key={action.label} onClick={action.run} disabled={action.label === "刷新资产" && backendLoading}>
            {action.label === "刷新资产" && backendLoading ? action.busyLabel : action.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function BackendConnectionPanel({
  overview,
  loading,
  error,
  onRefresh
}: {
  overview: BackendOverview | null;
  loading: boolean;
  error: string;
  onRefresh: () => Promise<void>;
}) {
  const stateLabel = loading ? "同步中" : overview?.available ? "已连接" : "代理不可用";
  const stateTone = loading ? "info" : overview?.available ? "success" : "warning";
  const warnings = overview?.warnings?.length ? overview.warnings : error ? [`后端代理请求失败：${error}`] : ["后端尚未返回数据，页面不会使用演示资产替代真实结果。"];

  return (
    <section className="backend-panel" aria-label="真实后端对接状态">
      <div className="backend-panel-head">
        <div>
          <h2>真实后端对接状态</h2>
          <p>代理通过 Confluent CLI 获取实时数据；受控写操作必须经过登录、CSRF 校验、二次确认和审计。</p>
        </div>
        <div className="backend-actions">
          <Badge label={stateLabel} />
          <button className="secondary-button" onClick={() => void onRefresh()} disabled={loading}>
            <RefreshCw size={16} />
            {loading ? "同步中..." : "重新同步"}
          </button>
        </div>
      </div>
      <div className="backend-status-grid">
        <Metric label="数据来源" value={overview?.source || "未连接"} tone={stateTone} />
        <Metric label="Confluent 版本" value={overview?.version || "未读取"} tone="info" />
        <Metric label="HTTP API" value={formatHttpApiStatus(overview)} tone={overview?.api?.httpAuthenticated || overview?.api?.http === "可用" ? "success" : "warning"} />
        <Metric label="最近同步" value={formatBackendTime(overview?.generatedAt)} tone="info" />
      </div>
      <div className="backend-warning-list">
        {warnings.map((item) => (
          <p key={item}>{item}</p>
        ))}
      </div>
    </section>
  );
}

function WorkflowPanel({ runAction, openPage }: Pick<PageProps, "runAction" | "openPage">) {
  const steps = [
    { title: "1. 发现纳管", text: "通过 Redfish / IPMI / PXE / Switch Port 收集候选设备。", page: "discovery", action: "查看发现列表" },
    { title: "2. 分组与属性", text: "用 everything、机柜、角色组承载继承属性，减少逐节点配置。", page: "groups", action: "检查继承关系" },
    { title: "3. 部署准备", text: "确认 DNS、网关、NTP、root 密码、Profile 与启动介质。", page: "profiles", action: "检查部署准备" },
    { title: "4. 批量部署", text: "通过 nodedeploy 执行 OS 安装、stateless 或 diskless 启动。", page: "deploy", action: "进入部署队列" },
    { title: "5. 运维排障", text: "结合 nodepower、nodeconsole、nodehealth、nodefirmware 闭环处理。", page: "health", action: "查看健康状态" }
  ];

  return (
    <section className="workflow-panel" aria-label="Confluent 运维闭环">
      <div className="workflow-head">
        <div>
          <h2>Confluent 运维闭环</h2>
          <p>把 CLI/API 的关键动作转译成可视化任务路径，降低大规模集群批量操作的认知成本。</p>
        </div>
        <button className="secondary-button" onClick={() => downloadWorkflowGuide()}>
          <Download size={16} />
          导出流程说明
        </button>
      </div>
      <div className="workflow-steps">
        {steps.map((step) => (
          <button className="workflow-step" key={step.title} onClick={() => openPage(step.page)}>
            <strong>{step.title}</strong>
            <span>{step.text}</span>
            <em>{step.action}</em>
          </button>
        ))}
      </div>
    </section>
  );
}

function downloadWorkflowGuide() {
  const body = [
    "# Confluent 运维闭环",
    "",
    "1. 发现纳管：nodediscover list",
    "2. 分组与属性：nodegroupattrib / nodeattrib -b",
    "3. 部署准备：osdeploy list / Profile 文件检查",
    "4. 批量部署：nodedeploy -n -p <node> <profile>",
    "5. 运维排障：nodepower / nodehealth / nodesensors / nodefirmware",
    ""
  ].join("\n");
  const blob = new Blob([body], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "confluent-workflow-guide.md";
  link.click();
  URL.revokeObjectURL(url);
}

function NodesPage({
  query,
  setQuery,
  statusFilter,
  setStatusFilter,
  roleFilter,
  setRoleFilter,
  selectedNode,
  setSelectedNode,
  showEmpty,
  setShowEmpty,
  setModal,
  runAction,
  busyAction,
  backendOverview,
  openPage
}: PageProps) {
  const nodeSource = getDisplayNodes(backendOverview);
  const selected = nodeSource.find((node) => node.name === selectedNode.name) ?? nodeSource[0] ?? selectedNode;
  const filtered = useMemo(() => {
    if (showEmpty) return [];
    return nodeSource.filter((node) => {
      const textMatch = `${node.name} ${node.ip} ${node.role} ${node.profile}`.toLowerCase().includes(query.toLowerCase());
      const statusMatch = statusFilter === "全部" || node.status === statusFilter;
      const roleMatch = roleFilter === "全部" || node.role === roleFilter;
      return textMatch && statusMatch && roleMatch;
    });
  }, [nodeSource, query, roleFilter, showEmpty, statusFilter]);

  return (
    <div className="page-grid">
      <div className="inline-hint">
        {backendOverview?.available
          ? `当前节点来自管理服务器 Confluent CLI：nodelist everything，共 ${nodeSource.length} 台。硬件状态：${backendOverview.hardware.message}。`
          : "当前未连接 Confluent 代理，节点页不会显示任何替代资产。请恢复代理连接后重试。"}
      </div>
      <Toolbar
        query={query}
        setQuery={setQuery}
        statusFilter={statusFilter}
        setStatusFilter={setStatusFilter}
        roleFilter={roleFilter}
        setRoleFilter={setRoleFilter}
        onAdd={() => setModal("addNode")}
        onImport={() => setModal("import")}
        onEmptyToggle={() => { setQuery(""); setStatusFilter("全部"); setRoleFilter("全部"); setShowEmpty(false); }}
        emptyActive={false}
      />
      {filtered.length === 0 ? (
        <EmptyState
          title="暂无符合条件的节点"
          description="可以调整筛选条件，或通过添加节点、导入 CSV 开始纳管。"
          action={<button className="primary-button" onClick={() => setModal("addNode")}>添加节点</button>}
        />
      ) : (
        <div className="split-layout">
          <Card title="裸金属节点">
            <DataTable
              headers={["节点名称", "状态", "IP 地址", "角色", "型号", "位置", "BMC 地址", "OS Profile", "操作"]}
              rows={filtered.map((node) => [
                node.name,
                <Badge label={node.status} key={`${node.name}-status`} />,
                node.ip,
                node.role,
                node.model,
                node.location,
                node.bmc,
                node.profile,
                <div className="table-actions" key={`${node.name}-actions`}>
                  <button className="link-button" onClick={() => { setSelectedNode(node); setModal("nodeDetail"); }}>详情</button>
                  <button className="link-button" onClick={() => { setSelectedNode(node); setModal("nodeActions"); }} disabled={busyAction === `power-${node.name}`}>
                    更多
                  </button>
                </div>
              ])}
            />
          </Card>
          <NodeDetailCard node={selected} openPage={openPage} />
        </div>
      )}
    </div>
  );
}

type AttributeTab = "全部属性" | "直接配置" | "继承属性" | "敏感属性" | "表达式";
type AttributeModalKind = "edit" | "source" | "new" | "import" | "clear" | null;

function AttributesPage({ selectedNode, showToast }: PageProps) {
  const [attributeHint, setAttributeHint] = useState("建议先用“查看继承来源”确认属性来自节点、组还是表达式，再决定编辑、覆盖或清除。");
  const [activeTab, setActiveTab] = useState<AttributeTab>("全部属性");
  const [attributeModal, setAttributeModal] = useState<AttributeModalKind>(null);
  const [selectedAttribute, setSelectedAttribute] = useState<AttributeRecord | null>(null);
  const [nodeAttributes, setNodeAttributes] = useState<AttributeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const loadAttributes = async () => {
    setLoading(true);
    setLoadError("");
    try {
      const response = await apiFetch(`/api/confluent/nodes/${encodeURIComponent(selectedNode.name)}/attributes`, { cache: "no-store" });
      const data = await response.json() as { success: boolean; raw?: string; message?: string };
      if (!response.ok || !data.success) throw new Error(data.message || "节点属性读取失败");
      setNodeAttributes(parseBackendAttributeRows(selectedNode.name, data.raw || ""));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "节点属性读取失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAttributes();
  }, [selectedNode.name]);

  const filteredAttributes = useMemo(() => {
    if (activeTab === "全部属性") return nodeAttributes;
    if (activeTab === "直接配置") return nodeAttributes.filter((item) => item.source === "节点");
    if (activeTab === "继承属性") return nodeAttributes.filter((item) => item.source === "组继承");
    if (activeTab === "敏感属性") return nodeAttributes.filter((item) => item.sensitive);
    return nodeAttributes.filter((item) => item.source === "表达式");
  }, [activeTab, nodeAttributes]);

  const explainInheritance = () => {
    setActiveTab("继承属性");
    setAttributeHint(`已通过 nodeattrib -b ${selectedNode.name} all 读取属性；未返回继承标记的值按节点当前有效值展示。`);
  };
  const clearOverride = () => {
    const direct = nodeAttributes.find((item) => item.source === "节点");
    if (!direct) {
      setAttributeHint("当前没有可清除的非空节点属性。");
      return;
    }
    setSelectedAttribute(direct);
    setActiveTab("直接配置");
    setAttributeModal("clear");
    setAttributeHint("清除节点覆盖会生成 nodeattrib -c 命令预览；真实执行前必须二次确认，避免误删节点直配值。");
  };
  const openAttributeModal = (kind: AttributeModalKind, item?: AttributeRecord) => {
    if (item) setSelectedAttribute(item);
    setAttributeModal(kind);
  };
  const switchTab = (tab: AttributeTab) => {
    setActiveTab(tab);
    setAttributeHint(`${tab}用于${attributeTabPurpose(tab)}。当前表格已按该分类过滤。`);
  };

  return (
    <div className="page-grid">
      <div className="concept-callout">
        <div>
          <h2>属性数据库是 Confluent 的配置核心</h2>
          <p>节点属性支持直接值、组继承、表达式和敏感值。批量配置时优先用 nodegroupattrib 管理组属性；只有确实需要覆盖时才对单个节点使用 nodeattrib。</p>
          <div className="inline-hint" aria-live="polite">{attributeHint}</div>
        </div>
        <div className="callout-actions">
          <button className="secondary-button" onClick={explainInheritance}>
            查看继承来源
          </button>
          <button className="secondary-button" onClick={clearOverride}>
            清除节点覆盖
          </button>
        </div>
      </div>
      <div className="tabs-line">
        {(["全部属性", "直接配置", "继承属性", "敏感属性", "表达式"] as AttributeTab[]).map((tab) => (
          <button className={activeTab === tab ? "active" : ""} key={tab} onClick={() => switchTab(tab)}>
            {tab}
          </button>
        ))}
      </div>
      <Card
        title={`${selectedNode.name} 属性`}
        action={
          <div className="card-actions">
            <button className="secondary-button" onClick={() => openAttributeModal("import")}>
              导入/导出
            </button>
            <button className="primary-button" onClick={() => openAttributeModal("new")}>
              新增属性
            </button>
          </div>
        }
      >
        {loading ? <LoadingState /> : loadError ? (
          <EmptyState title="属性读取失败" description={loadError} action={<button className="primary-button" onClick={() => void loadAttributes()}>重试</button>} />
        ) : filteredAttributes.length ? <DataTable
          headers={["属性名", "当前值", "来源", "来源对象", "说明", "操作"]}
          rows={filteredAttributes.map((item) => [
            <code key={`${item.key}-key`}>{item.key}</code>,
            item.sensitive ? "********" : item.value,
            <Badge key={`${item.key}-source`} label={item.source} />,
            item.object,
            item.description,
            <div className="table-actions" key={`${item.key}-actions`}>
              <button className="link-button" onClick={() => openAttributeModal("edit", item)} disabled={item.sensitive} title={item.sensitive ? "敏感属性需使用专用凭据流程" : "编辑属性"}>
                编辑
              </button>
              <button className="link-button" onClick={() => openAttributeModal("source", item)}>查看来源</button>
            </div>
          ])}
        /> : <EmptyState title="没有匹配属性" description="当前分类没有可显示的真实属性。" action={null} />}
      </Card>
      {attributeModal && (
        <AttributeActionModal
          kind={attributeModal}
          attribute={selectedAttribute}
          targetNode={selectedNode.name}
          onClose={() => setAttributeModal(null)}
          showResult={(message) => setAttributeHint(message)}
          onChanged={() => void loadAttributes()}
          showToast={showToast}
        />
      )}
    </div>
  );
}

function parseBackendAttributeRows(nodeName: string, raw: string): AttributeRecord[] {
  const prefix = `${nodeName}:`;
  const records: AttributeRecord[] = [];
  for (const line of raw.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
    const normalized = line.startsWith(prefix) ? line.slice(prefix.length).trim() : line;
    const separator = normalized.indexOf(":");
    if (separator === -1) continue;
    const key = normalized.slice(0, separator).trim();
    const value = normalized.slice(separator + 1).trim();
    if (!key || !value) continue;
    const sensitive = key.startsWith("secret.") || key.startsWith("crypted.");
    records.push({
      key,
      value: sensitive ? "********" : value,
      source: "节点",
      object: nodeName,
      description: "来自 nodeattrib -b 的当前有效值",
      sensitive
    });
  }
  return records;
}

function attributeTabPurpose(tab: AttributeTab) {
  if (tab === "全部属性") return "查看节点、组继承、发现和表达式所有配置";
  if (tab === "直接配置") return "定位会覆盖组继承的节点直配属性";
  if (tab === "继承属性") return "确认哪些值来自 nodegroupattrib";
  if (tab === "敏感属性") return "检查被掩码的凭据类配置，不在前端明文展示";
  return "识别由表达式或派生规则计算出来的属性";
}

function AttributeActionModal({
  kind,
  attribute,
  targetNode,
  onClose,
  showResult,
  onChanged,
  showToast
}: {
  kind: AttributeModalKind;
  attribute: AttributeRecord | null;
  targetNode: string;
  onClose: () => void;
  showResult: (message: string) => void;
  onChanged: () => void;
  showToast: PageProps["showToast"];
}) {
  const fallback = attribute ?? { key: "", value: "", source: "节点" as const, object: targetNode, description: "" };
  const [keyName, setKeyName] = useState(kind === "new" ? "" : fallback.key);
  const [value, setValue] = useState(kind === "new" ? "" : fallback.sensitive ? "" : fallback.value);
  const [target, setTarget] = useState(targetNode);
  const [confirmText, setConfirmText] = useState("");
  const [executing, setExecuting] = useState(false);
  const [result, setResult] = useState("");
  const isSensitive = fallback.sensitive || keyName.startsWith("secret.");
  const titleMap: Record<Exclude<AttributeModalKind, null>, string> = {
    edit: "编辑属性预览",
    source: "查看属性来源",
    new: "新增属性预览",
    import: "导入 / 导出属性",
    clear: "清除节点覆盖预览"
  };
  const previewCommand = kind === "clear"
    ? `nodeattrib -c ${target} ${keyName}`
    : `nodeattrib ${target} ${keyName}=${isSensitive ? "<通过安全输入写入，不在前端明文展示>" : value || "<value>"}`;
  const sourceCommand = `nodeattrib -b ${target} ${keyName}`;

  const isWrite = kind === "edit" || kind === "new" || kind === "clear";

  const confirmPreview = async () => {
    if ((kind === "edit" || kind === "new") && (!keyName.trim() || (!value.trim() && !isSensitive))) {
      setResult("请填写属性名和属性值；敏感属性需要通过后端安全输入流程写入。");
      return;
    }
    if (isWrite && confirmText !== target) {
      setResult(`请输入节点名 ${target} 确认操作。`);
      return;
    }
    if (isWrite && isSensitive) {
      setResult("敏感属性不能通过通用表单写入，请使用凭据管理专用流程。");
      return;
    }
    if (isWrite) {
      setExecuting(true);
      setResult("");
      try {
        const endpoint = kind === "clear" ? "/api/confluent/attributes/clear" : "/api/confluent/attributes/apply";
        const response = await apiFetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ target, key: keyName, value, execute: true, confirmText })
        });
        const data = await response.json() as { success: boolean; message: string };
        if (!response.ok || !data.success) throw new Error(data.message || "属性操作失败");
        showResult(data.message);
        showToast("success", data.message);
        onChanged();
        onClose();
        return;
      } catch (error) {
        setResult(error instanceof Error ? error.message : "属性操作失败");
        return;
      } finally {
        setExecuting(false);
      }
    }
    const message = kind === "source"
      ? `${keyName} 的来源查询命令已生成：${sourceCommand}`
      : "批量导入导出当前仅提供受控命令说明。";
    setResult(message);
    showResult(message);
  };

  return (
    <div className="modal-layer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="modal-card attribute-modal" role="dialog" aria-modal="true">
        <header>
          <h2>{kind ? titleMap[kind] : "属性操作"}</h2>
          <button className="icon-button" onClick={onClose} aria-label="关闭弹窗"><X size={18} /></button>
        </header>
        {kind === "source" ? (
          <div className="attribute-source-view">
            <div className="attribute-source-chain">
              <span className="active">节点直配</span>
              <span>高优先级组</span>
              <span>角色/位置组</span>
              <span>everything</span>
            </div>
            <p>{fallback.key} 当前来源：{fallback.source}，来源对象：{fallback.object}。</p>
            <pre>{sourceCommand}</pre>
          </div>
        ) : kind === "import" ? (
          <div className="attribute-source-view">
            <p>导入用于批量生成 nodeattrib/nodegroupattrib 变更；导出用于测试前备份当前属性。当前先提供命令目标说明，真实批量写入需要上传 CSV 后逐项校验。</p>
            <pre>{`nodeattrib <noderange> key=value\nnodegroupattrib <group> key=value\nnodeattrib -b <node> all > attributes-backup.txt`}</pre>
          </div>
        ) : (
          <div className="modal-form">
            <label>
              目标对象
              <input value={target} onChange={(event) => setTarget(event.target.value)} />
            </label>
            <label>
              属性名
              <input value={keyName} onChange={(event) => setKeyName(event.target.value)} disabled={kind === "clear"} />
            </label>
            {kind !== "clear" && (
              <label>
                属性值
                <input value={value} onChange={(event) => setValue(event.target.value)} placeholder={isSensitive ? "敏感值不在前端明文输入" : "请输入属性值"} disabled={isSensitive} />
              </label>
            )}
            {isSensitive && <div className="inline-alert">敏感属性需要通过后端安全输入流程写入，前端只展示命令预览，不接收明文密码。</div>}
            {isWrite && !isSensitive && <label>
              输入节点名确认
              <input value={confirmText} onChange={(event) => setConfirmText(event.target.value)} placeholder={target} disabled={executing} />
            </label>}
          </div>
        )}
        <div className="command-preview">
          <strong>后端命令目的</strong>
          <p>{kind === "source" ? "查询属性继承来源，不修改后端。" : kind === "clear" ? "清除节点直配覆盖，让节点重新继承组属性。" : "生成属性写入命令预览；真实执行前需要二次确认和审计。"}</p>
          <pre>{kind === "source" ? sourceCommand : previewCommand}</pre>
        </div>
        {result && <div className="inline-hint">{result}</div>}
        <div className="form-actions">
          <button className="secondary-button" onClick={onClose} disabled={executing}>关闭</button>
          <button className="primary-button" onClick={() => void confirmPreview()} disabled={executing || (isWrite && !isSensitive && confirmText !== target)}>
            {executing ? "正在执行..." : kind === "source" ? "确认查看来源" : isWrite ? "确认执行" : "生成命令预览"}
          </button>
        </div>
      </section>
    </div>
  );
}

function GroupsPage({ runAction, busyAction, setModal, backendOverview }: PageProps) {
  const [groupModal, setGroupModal] = useState<"detail" | "source" | "inheritance" | "new" | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<BackendGroup | null>(backendOverview?.groups?.[0] ?? null);
  const groups = backendOverview?.available ? backendOverview.groups : [];
  const emptyGroup: BackendGroup = { name: "新分组", nodes: [], attributes: {} };
  const openGroupModal = (kind: "detail" | "source" | "inheritance" | "new", group?: BackendGroup) => {
    if (group) setSelectedGroup(group);
    setGroupModal(kind);
  };
  const groupRows = groups.map((group) => [
        group.name,
        String(group.nodes.length),
        group.name === "everything" || group.name === "all" ? "内置/全局组" : "Confluent 组",
        group.nodes.slice(0, 4).join(", ") || "未列出",
        Object.keys(group.attributes ?? {}).filter((key) => key !== "nodes").slice(0, 3).join(", ") || "nodes",
        <GroupActions key={group.name} group={group} onOpen={openGroupModal} />
      ]);

  return (
    <div className="page-grid">
      <div className="concept-callout">
        <div>
          <h2>用组表达业务意图，而不是只维护静态名单</h2>
          <p>everything 提供全局默认；角色组承载 OS、BMC、部署策略；机柜/位置组承载 rack、U 位、PDU 和交换机端口。节点直接属性永远优先于组继承。</p>
        </div>
        <div className="callout-actions">
          <button className="primary-button" onClick={() => openGroupModal("new")}>新建分组</button>
          <button className="secondary-button" onClick={() => openGroupModal("inheritance", groups[0])} disabled={!groups.length}>预览继承结果</button>
        </div>
      </div>
      <div className="insight-grid">
        <Card title="继承优先级">
          <div className="priority-stack">
            {["节点直接属性", "最后匹配的高优先级组", "角色/位置组", "everything 全局组"].map((label, index) => (
              <button key={label} onClick={() => runAction(`priority-${index}`, `${label}已高亮`)}>
                <span>{index + 1}</span>
                <strong>{label}</strong>
              </button>
            ))}
          </div>
        </Card>
        <Card title="分组设计建议">
          <div className="advice-list">
            <p>把凭据、DNS、NTP 这类站点级默认值放在 everything。</p>
            <p>把 OS Profile、驱动、部署模式放在角色组，例如 gpu-nodes。</p>
            <p>把 PDU、switchport、rack/u 这类物理信息放在位置组。</p>
          </div>
        </Card>
      </div>
      {groupRows.length ? (
        <Card title="节点分组"><DataTable headers={["分组名称", "节点数量", "类型", "继承角色", "关键属性", "操作"]} rows={groupRows} /></Card>
      ) : (
        <EmptyState title="未读取到节点分组" description="后端未连接或 Confluent 当前没有可列出的分组。" action={<button className="secondary-button" onClick={() => openGroupModal("new")}>查看新建分组要求</button>} />
      )}
      {groupModal && (
        <GroupActionModal
          kind={groupModal}
          group={selectedGroup ?? groups[0] ?? emptyGroup}
          groups={groups}
          onClose={() => setGroupModal(null)}
        />
      )}
    </div>
  );
}

function GroupActions({
  group,
  onOpen
}: {
  group: BackendGroup;
  onOpen: (kind: "detail" | "source", group: BackendGroup) => void;
}) {
  return (
    <div className="table-actions">
      <button className="link-button" onClick={() => onOpen("detail", group)}>详情</button>
      <button className="link-button" onClick={() => onOpen("source", group)}>来源</button>
    </div>
  );
}

function GroupActionModal({
  kind,
  group,
  groups,
  onClose
}: {
  kind: "detail" | "source" | "inheritance" | "new";
  group: BackendGroup;
  groups: BackendGroup[];
  onClose: () => void;
}) {
  const [groupName, setGroupName] = useState(kind === "new" ? "vmware-test" : group.name);
  const [nodesValue, setNodesValue] = useState(kind === "new" ? "" : group.nodes.join(","));
  const attrs = Object.entries(group.attributes ?? {}).filter(([key]) => key !== "nodes");
  const groupAttribCommand = `nodegroupattrib ${groupName} nodes=${nodesValue || "<node1,node2>"}`;
  const sourceCommand = `nodegroupattrib ${group.name}`;
  const inheritanceCommand = `nodeattrib -b <node> all`;

  return (
    <div className="modal-layer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="modal-card group-modal" role="dialog" aria-modal="true">
        <header>
          <h2>{kind === "detail" ? "分组详情" : kind === "source" ? "分组来源" : kind === "new" ? "新建分组预览" : "继承结果预览"}</h2>
          <button className="icon-button" onClick={onClose} aria-label="关闭弹窗"><X size={18} /></button>
        </header>
        {kind === "detail" ? (
          <div className="group-modal-body">
            <div className="group-summary">
              <Metric label="分组名称" value={group.name} />
              <Metric label="节点数量" value={String(group.nodes.length)} />
              <Metric label="关键属性数" value={String(attrs.length || Object.keys(group.attributes ?? {}).length)} />
            </div>
            <div className="group-list-block">
              <strong>成员节点</strong>
              <p>{group.nodes.length ? group.nodes.join(", ") : "当前分组未列出成员节点"}</p>
            </div>
            <div className="group-list-block">
              <strong>属性摘要</strong>
              <p>{attrs.length ? attrs.map(([key, value]) => `${key}=${value}`).join("；") : "当前仅读取到 nodes 成员属性"}</p>
            </div>
            <div className="command-preview">
              <strong>后端 API/命令目的</strong>
              <p>查看分组成员和组属性，用于判断节点会继承哪些默认配置。</p>
              <pre>{sourceCommand}</pre>
            </div>
          </div>
        ) : kind === "source" ? (
          <div className="group-modal-body">
            <div className="attribute-source-chain">
              <span>节点直配</span>
              <span className="active">当前组</span>
              <span>其他匹配组</span>
              <span>everything</span>
            </div>
            <p className="modal-copy">来源按钮的目的不是修改分组，而是解释当前组属性如何参与节点继承。真实后端查询应使用 nodegroupattrib 和 nodeattrib -b。</p>
            <div className="command-preview">
              <strong>分组属性查询</strong>
              <pre>{sourceCommand}</pre>
            </div>
            <div className="command-preview">
              <strong>节点继承链查询</strong>
              <pre>{inheritanceCommand}</pre>
            </div>
          </div>
        ) : kind === "new" ? (
          <div className="group-modal-body">
            <div className="modal-form">
              <label>
                分组名称
                <input value={groupName} onChange={(event) => setGroupName(event.target.value)} />
              </label>
              <label>
                成员节点
                <input value={nodesValue} onChange={(event) => setNodesValue(event.target.value)} placeholder="node01,node02" />
              </label>
            </div>
            <div className="command-preview">
              <strong>后端写入预览</strong>
              <p>新建分组会修改 Confluent 配置，真实执行前必须二次确认和审计。</p>
              <pre>{groupAttribCommand}</pre>
            </div>
          </div>
        ) : (
          <div className="group-modal-body">
            <p className="modal-copy">继承预览用于说明节点最终属性的优先级：节点直配优先，其次是高优先级匹配组，最后是 everything 全局默认。</p>
            <div className="group-inheritance-list">
              {groups.slice(0, 5).map((item, index) => (
                <span key={item.name}><b>{index + 1}</b>{item.name}</span>
              ))}
            </div>
            <div className="command-preview">
              <strong>后端查询方式</strong>
              <pre>{inheritanceCommand}</pre>
            </div>
          </div>
        )}
        <div className="form-actions">
          <button className="secondary-button" onClick={onClose}>关闭</button>
          <button className="primary-button" onClick={onClose}>确认</button>
        </div>
      </section>
    </div>
  );
}

function ProfilesPage({ runAction, setModal, backendOverview, backendLoading, backendError, reloadBackend, showToast, openPage }: PageProps) {
  const [profileModal, setProfileModal] = useState<ProfileModalKind>(null);
  const [selectedProfile, setSelectedProfile] = useState<OsProfileRecord | null>(null);
  const [deploymentInfo, setDeploymentInfo] = useState<DeploymentInfo | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState("");

  const profiles = getProfileRecords(backendOverview, deploymentInfo);
  const waitingForProfiles = backendLoading && !backendOverview;
  const profilesUnavailable = Boolean(backendOverview && !backendOverview.available);
  const selectedOrFirst = selectedProfile ?? profiles[0] ?? null;

  const loadDeploymentInfo = async () => {
    setProfileLoading(true);
    setProfileError("");
    try {
      const response = await apiFetch("/api/confluent/deployment", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as DeploymentInfo;
      setDeploymentInfo(data);
    } catch (error) {
      const message = error instanceof Error ? error.message : "无法读取 Profile 来源";
      setProfileError(message);
      showToast("error", `Profile 来源读取失败：${message}`);
    } finally {
      setProfileLoading(false);
    }
  };

  useEffect(() => {
    if (backendOverview?.available) void loadDeploymentInfo();
  }, [backendOverview?.generatedAt]);

  const openProfileModal = (kind: ProfileModalKind, profile?: OsProfileRecord) => {
    setSelectedProfile(profile ?? profiles[0] ?? null);
    setProfileModal(kind);
    if (kind === "source" || kind === "precheck") void loadDeploymentInfo();
  };

  const closeProfileModal = () => {
    setProfileModal(null);
    setSelectedProfile(null);
    setProfileError("");
  };

  const openDeployForProfile = () => {
    if (selectedOrFirst) showToast("info", `${selectedOrFirst.name} 已带入部署页，请在 PXE 向导中选择该 Profile`);
    closeProfileModal();
    openPage("deploy");
  };

  const profileRows = profiles.map((profile) => [
    profile.name,
    profile.os,
    profile.mode,
    profile.arch,
    <Badge key={`ready-${profile.name}`} label={profile.ready} />,
    <Badge key={`status-${profile.name}`} label={profile.status} />,
    <ProfileActions key={`profile-${profile.name}`} profile={profile} onOpen={openProfileModal} />
  ]);

  return (
    <div className="page-grid">
      <div className="concept-callout">
        <div>
          <h2>OS Profile 不是镜像仓库，而是部署前置条件的集合</h2>
          <p>Confluent OS 部署依赖 Profile、网络属性、DNS/hosts、NTP、root 密码策略和启动介质。这里把“能不能部署”放在 Profile 列表之前。</p>
        </div>
        <div className="callout-actions">
          <button className="primary-button" onClick={() => setModal("deploy")}>新建部署任务</button>
          <button className="secondary-button" onClick={() => openProfileModal("precheck")}>运行预检查</button>
        </div>
      </div>
      <ReadinessGrid deploymentInfo={deploymentInfo} />
      <Card title="OS Profile 管理">
        {waitingForProfiles ? (
          <div className="loading-state profile-loading">
            <RefreshCw className="spin" size={28} />
            <span>正在读取 osdeploy list...</span>
          </div>
        ) : profiles.length ? (
          <DataTable
            headers={["Profile 名称", "操作系统", "部署模式", "架构", "部署准备", "状态", "操作"]}
            rows={profileRows}
          />
        ) : (
          <EmptyState
            title={profilesUnavailable ? "OS Profile 后端暂不可用" : "当前没有 OS Profile"}
            description={profilesUnavailable ? ((backendOverview?.message ?? backendError) || "无法读取 osdeploy list。") : "osdeploy list 当前没有返回可部署 Profile，请先在 Confluent 中准备 OS Profile。"}
            action={
              <div className="empty-actions">
                <button className="primary-button" onClick={() => void reloadBackend()}>重新读取</button>
                <button className="secondary-button" onClick={() => openProfileModal("precheck")}>查看预检查</button>
              </div>
            }
          />
        )}
      </Card>
      {profileModal && selectedOrFirst && (
        <ProfileModal
          modal={profileModal}
          profile={selectedOrFirst}
          profiles={profiles}
          deploymentInfo={deploymentInfo}
          loading={profileLoading}
          error={profileError}
          showToast={showToast}
          onClose={closeProfileModal}
          onOpen={openProfileModal}
          onDeploy={openDeployForProfile}
        />
      )}
    </div>
  );
}

function getProfileRecords(backendOverview: BackendOverview | null, deploymentInfo: DeploymentInfo | null): OsProfileRecord[] {
  if (backendOverview?.available && backendOverview.profiles.length) {
    return backendOverview.profiles.map((profile) => {
      const diagnostic = deploymentInfo?.profileDiagnostics?.find((item) => item.profile === profile);
      return {
        name: profile,
        os: inferProfileOs(profile),
        mode: "Confluent Profile",
        arch: "x86_64",
        ready: diagnostic ? diagnostic.ready ? "正常" : "失败" : "检查中",
        status: diagnostic ? diagnostic.ready ? "可部署" : "已阻止" : "待检查",
        source: "Confluent 后端"
      };
    });
  }
  return [];
}

function inferProfileOs(profile: string) {
  const value = profile.toLowerCase();
  if (value.includes("rhel")) return "RHEL";
  if (value.includes("rocky")) return "Rocky Linux";
  if (value.includes("ubuntu")) return "Ubuntu";
  if (value.includes("alma")) return "AlmaLinux";
  if (value.includes("sles")) return "SLES";
  return "未知发行版";
}

function ProfileActions({ profile, onOpen }: { profile: OsProfileRecord; onOpen: (kind: ProfileModalKind, profile: OsProfileRecord) => void }) {
  return (
    <div className="table-actions">
      <button className="link-button" onClick={() => onOpen("detail", profile)}>详情</button>
      <button className="link-button" onClick={() => onOpen("baseline", profile)}>安装基线</button>
      <button className="link-button" onClick={() => onOpen("source", profile)}>来源</button>
    </div>
  );
}

function ProfileModal({
  modal,
  profile,
  profiles,
  deploymentInfo,
  loading,
  error,
  showToast,
  onClose,
  onOpen,
  onDeploy
}: {
  modal: ProfileModalKind;
  profile: OsProfileRecord;
  profiles: OsProfileRecord[];
  deploymentInfo: DeploymentInfo | null;
  loading: boolean;
  error: string;
  showToast: PageProps["showToast"];
  onClose: () => void;
  onOpen: (kind: ProfileModalKind, profile?: OsProfileRecord) => void;
  onDeploy: () => void;
}) {
  const [baseline, setBaseline] = useState<ProfileBaseline | null>(null);
  const [baselineBusy, setBaselineBusy] = useState(false);
  const [baselineConfirm, setBaselineConfirm] = useState("");
  const [baselineError, setBaselineError] = useState("");
  const profileDir = deploymentInfo?.osProfileDir ? `${deploymentInfo.osProfileDir}/${profile.name}` : `/var/lib/confluent/public/os/${profile.name}`;
  const profileChecks = [
    ["Profile 清单", deploymentInfo?.profiles?.includes(profile.name) ? "通过" : profile.source === "Confluent 后端" ? "通过" : "待验证"],
    ["profile.yaml", "需后端文件检查"],
    ["boot.ipxe", "需后端文件检查"],
    ["部署命令", "使用 nodedeploy -n 预览"]
  ];

  const loadBaseline = async () => {
    setBaselineBusy(true);
    setBaselineError("");
    try {
      const response = await apiFetch(`/api/confluent/profiles/${encodeURIComponent(profile.name)}/baseline`, { cache: "no-store" });
      const data = await response.json() as ProfileBaseline;
      if (!response.ok || !data.success) throw new Error(data.message || "安装基线读取失败");
      setBaseline(data);
    } catch (cause) {
      setBaselineError(cause instanceof Error ? cause.message : "安装基线读取失败");
    } finally {
      setBaselineBusy(false);
    }
  };

  useEffect(() => {
    setBaselineConfirm("");
    setBaseline(null);
    setBaselineError("");
    if (modal === "baseline") void loadBaseline();
  }, [modal, profile.name]);

  const applyBaseline = async () => {
    if (baselineConfirm !== profile.name) return;
    setBaselineBusy(true);
    setBaselineError("");
    try {
      const response = await apiFetch(`/api/confluent/profiles/${encodeURIComponent(profile.name)}/baseline`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ execute: true, confirmText: baselineConfirm })
      });
      const data = await response.json() as ProfileBaseline;
      if (!response.ok || !data.success) throw new Error(data.message || "安装基线应用失败");
      setBaseline(data);
      setBaselineConfirm("");
      showToast("success", data.message || "安装基线已应用");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "安装基线应用失败";
      setBaselineError(message);
      showToast("error", message);
    } finally {
      setBaselineBusy(false);
    }
  };

  return (
    <div className="modal-layer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="modal-card profile-modal" role="dialog" aria-modal="true">
        <header>
          <h2>{modal === "detail" ? `${profile.name} 详情` : modal === "source" ? `${profile.name} 来源` : modal === "baseline" ? `${profile.name} 安装基线` : "Profile 部署前检查"}</h2>
          <button className="icon-button" onClick={onClose} aria-label="关闭弹窗"><X size={18} /></button>
        </header>
        {modal === "detail" ? (
          <div className="profile-modal-body">
            <div className="node-modal-grid">
              <Metric label="Profile 名称" value={profile.name} />
              <Metric label="操作系统" value={profile.os} />
              <Metric label="架构" value={profile.arch} />
              <Metric label="状态" value={profile.status} />
            </div>
            <div className="inline-hint">
              详情用于判断该 Profile 能否作为 nodedeploy 的目标。它不是镜像仓库页面，而是部署前置条件的汇总入口。
            </div>
            <div className="command-preview">
              <p>后端执行目的</p>
              <pre>{[
                "osdeploy list",
                `ls -la ${profileDir}`,
                `nodedeploy -n -p <node> ${profile.name}`
              ].join("\n")}</pre>
            </div>
            <div className="form-actions">
              <button className="secondary-button" onClick={() => onOpen("source", profile)}>查看来源</button>
              <button className="secondary-button" onClick={onClose}>关闭</button>
              <button className="primary-button" onClick={onDeploy}>用此 Profile 部署</button>
            </div>
          </div>
        ) : modal === "baseline" ? (
          <div className="profile-modal-body">
            <p className="modal-copy">安装基线决定节点首次启动后是否具备可运维条件。应用后，后续使用该 Profile 重装的节点会同步 hosts、启用 chrony，并把 rsyslog 日志发送到 Confluent 管理节点。</p>
            {baselineBusy && <div className="inline-hint">正在检查安装基线...</div>}
            {baselineError && <div className="inline-error">{baselineError}</div>}
            {baseline && <DataTable
              headers={["基线能力", "状态", "实现位置"]}
              rows={baseline.checks.map((check) => [
                check.label,
                <Badge key={check.key} label={check.ready ? "已配置" : "未配置"} />,
                check.detail
              ])}
            />}
            {baseline?.backup && <div className="inline-hint">本次修改已备份到：{baseline.backup}</div>}
            <div className="command-preview">
              <p>应用后的真实链路</p>
              <pre>{["Profile syncfiles: /etc/hosts", "firstboot.custom: chronyd + rsyslog 转发", "管理节点 rsyslog TCP/514: /var/log/confluent-nodes/<hostname>/"].join("\n")}</pre>
            </div>
            <label className="confirm-line">
              输入 Profile 名称确认
              <input value={baselineConfirm} onChange={(event) => setBaselineConfirm(event.target.value)} placeholder={profile.name} disabled={baselineBusy} />
            </label>
            <div className="form-actions">
              <button className="secondary-button" onClick={onClose} disabled={baselineBusy}>取消</button>
              <button className="secondary-button" onClick={() => void loadBaseline()} disabled={baselineBusy}>{baselineBusy ? "检查中..." : "重新检查"}</button>
              <button className="primary-button" onClick={() => void applyBaseline()} disabled={baselineBusy || baselineConfirm !== profile.name}>{baselineBusy ? "应用中..." : baseline?.ready ? "重新应用基线" : "应用安装基线"}</button>
            </div>
          </div>
        ) : modal === "source" ? (
          <div className="profile-modal-body">
            {loading && <div className="inline-hint">正在读取 /api/confluent/deployment...</div>}
            {error && <div className="inline-error">读取失败：{error}</div>}
            <div className="node-modal-grid">
              <Metric label="列表来源" value={profile.source} />
              <Metric label="后端 API" value="/api/confluent/deployment" />
              <Metric label="Confluent 命令" value="osdeploy list" />
              <Metric label="Profile 目录" value={deploymentInfo?.osProfileDir ?? "/var/lib/confluent/public/os"} />
            </div>
            <div className="command-preview">
              <p>来源链路</p>
              <pre>{[
                "GET /api/confluent/deployment",
                "osdeploy list",
                `test -d ${profileDir}`,
                `test -f ${profileDir}/profile.yaml`,
                `test -f ${profileDir}/boot.ipxe`
              ].join("\n")}</pre>
            </div>
            <div className="inline-hint">
              这个弹窗的目的不是修改 Profile，而是让你知道页面上的 Profile 名称来自哪里，以及部署前应该检查哪些文件。
            </div>
            <div className="form-actions">
              <button className="secondary-button" onClick={onClose}>关闭</button>
              <button className="primary-button" onClick={() => onOpen("detail", profile)}>返回详情</button>
            </div>
          </div>
        ) : (
          <div className="profile-modal-body">
            {loading && <div className="inline-hint">正在读取 Profile 清单和目录...</div>}
            {error && <div className="inline-error">读取失败：{error}</div>}
            <div className="profile-check-grid">
              <Metric label="Profile 数量" value={String(profiles.length)} />
              <Metric label="真实后端" value={deploymentInfo?.success ? "已连接" : "待确认"} />
              <Metric label="部署目录" value={deploymentInfo?.osProfileDir ?? "/var/lib/confluent/public/os"} />
            </div>
            <DataTable
              headers={["检查项", "结果"]}
              rows={profileChecks.map(([name, result]) => [name, <Badge key={name} label={result === "通过" ? "通过" : result === "待验证" ? "待验证" : "提示"} />])}
            />
            <div className="command-preview">
              <p>预检查应覆盖的后端动作</p>
              <pre>{[
                "osdeploy list",
                "find /var/lib/confluent/public/os -maxdepth 2 -type f",
                "nodedeploy -n -p <node> <profile>"
              ].join("\n")}</pre>
            </div>
            <div className="form-actions">
              <button className="secondary-button" onClick={onClose}>关闭</button>
              <button className="primary-button" onClick={onDeploy}>进入部署向导</button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function DeployPage({ setModal, backendOverview, showToast, reloadBackend }: PageProps) {
  const [deployModal, setDeployModal] = useState<{ kind: "detail" | "source" | "cancel"; row: string[] } | null>(null);
  const [deploymentRows, setDeploymentRows] = useState<DeploymentStatusRow[]>([]);
  const [deploymentLoading, setDeploymentLoading] = useState(true);
  const [deploymentError, setDeploymentError] = useState("");
  const deploySpec = {
    description: "状态直接来自 nodedeploy everything；pending、installing 和 completed 均以 Confluent 返回为准。",
    command: "nodedeploy <noderange> / nodedeploy -c <noderange>",
    api: "/api/confluent/deployment/status",
    writePolicy: "取消会清除待部署动作，必须输入目标节点名称确认。"
  };

  const loadDeploymentStatus = async () => {
    setDeploymentLoading(true);
    setDeploymentError("");
    try {
      const response = await apiFetch("/api/confluent/deployment/status", { cache: "no-store" });
      const data = await response.json() as { success: boolean; rows?: DeploymentStatusRow[]; message?: string };
      if (!response.ok || !data.success) throw new Error(data.message || `HTTP ${response.status}`);
      setDeploymentRows(data.rows || []);
    } catch (error) {
      setDeploymentError(error instanceof Error ? error.message : "部署状态读取失败");
    } finally {
      setDeploymentLoading(false);
    }
  };

  useEffect(() => {
    void loadDeploymentStatus();
  }, [backendOverview?.generatedAt]);

  const openDeployModal = (kind: "detail" | "source" | "cancel", row: string[]) => setDeployModal({ kind, row });
  const activeCount = deploymentRows.filter((row) => ["pending", "installing", "staged", "ready"].includes(row.state)).length;
  const failedCount = deploymentRows.filter((row) => row.state === "failed").length;
  const completedCount = deploymentRows.filter((row) => row.state === "completed").length;
  const tableRows = deploymentRows.map((item) => {
    const status = deploymentStateLabel(item.state);
    const row = [item.node, item.node, item.profile || "未设置", "PXE", status, item.progress == null ? "由 Confluent 报告" : `${item.progress}%`, item.detail];
    return [
      item.node,
      item.profile || "未设置",
      <Badge key={`${item.node}-state`} label={status} />,
      item.progress == null ? "由 Confluent 报告" : `${item.progress}%`,
      item.detail,
      <div className="table-actions" key={`${item.node}-actions`}>
        <button className="link-button" onClick={() => openDeployModal("detail", row)}>详情</button>
        <button className="link-button" onClick={() => openDeployModal("source", row)}>来源</button>
        {["pending", "installing", "staged", "ready"].includes(item.state) && <button className="link-button danger-text" onClick={() => openDeployModal("cancel", row)}>取消</button>}
      </div>
    ];
  });

  return (
    <div className="page-grid">
      <div className="concept-callout">
        <div>
          <h2>部署管理要回答三个问题：谁、用什么 Profile、卡在哪里</h2>
          <p>nodedeploy 的核心不是任务列表本身，而是批量目标、Profile 适配、进度和失败恢复。失败任务必须能重试、取消或跳转到节点日志。</p>
        </div>
        <div className="callout-actions">
          <button className="primary-button" onClick={() => setModal("deploy")}>新建部署任务</button>
          <button className="secondary-button" onClick={() => void loadDeploymentStatus()} disabled={deploymentLoading}>
            <RefreshCw size={16} className={deploymentLoading ? "spin" : ""} />
            {deploymentLoading ? "正在读取" : "刷新状态"}
          </button>
        </div>
      </div>
      <VmPxeWizard backendOverview={backendOverview} showToast={showToast} reloadBackend={reloadBackend} />
      <div className="insight-grid three">
        <Card title="目标范围">
          <Metric label="部署中" value={`${activeCount} 台`} tone={activeCount ? "info" : "neutral"} />
          <p className="muted">来自 nodedeploy everything。</p>
        </Card>
        <Card title="Profile 匹配">
          <Metric label="已完成" value={`${completedCount} 台`} tone={completedCount ? "success" : "neutral"} />
          <p className="muted">只有 Confluent 报告 completed 才计入。</p>
        </Card>
        <Card title="失败恢复">
          <Metric label="失败" value={`${failedCount} 台`} tone={failedCount ? "danger" : "success"} />
          <p className="muted">失败时先检查 PXE、安装源和节点控制台。</p>
        </Card>
      </div>
      <Card title="部署任务 / nodedeploy">
        {deploymentLoading ? <LoadingState /> : deploymentError ? (
          <EmptyState title="部署状态读取失败" description={deploymentError} action={<button className="primary-button" onClick={() => void loadDeploymentStatus()}>重试</button>} />
        ) : tableRows.length ? (
          <DataTable headers={["节点", "Profile", "状态", "进度", "Confluent 详情", "操作"]} rows={tableRows} />
        ) : (
          <EmptyState title="当前没有部署状态" description="nodedeploy everything 没有返回节点记录。" action={null} />
        )}
      </Card>
      {deployModal && (
        <DeploymentActionModal
          modal={deployModal}
          spec={deploySpec}
          onClose={() => setDeployModal(null)}
          onChanged={() => {
            setDeployModal(null);
            void loadDeploymentStatus();
            void reloadBackend();
          }}
          showToast={showToast}
        />
      )}
    </div>
  );
}

function DeploymentActionModal({
  modal,
  spec,
  onClose,
  onChanged,
  showToast
}: {
  modal: { kind: "detail" | "source" | "cancel"; row: string[] };
  spec: { description: string; command: string; api: string; writePolicy: string };
  onClose: () => void;
  onChanged: () => void;
  showToast: PageProps["showToast"];
}) {
  const row = modal.row;
  const [confirmText, setConfirmText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isCancel = modal.kind === "cancel";
  const isSource = modal.kind === "source";
  const commandPreview = isCancel
    ? [
        `nodedeploy -c ${row[1]}`,
        `nodedeploy ${row[1]}`,
        "# 取消后会重新读取该节点部署状态。"
      ].join("\n")
    : isSource
      ? [
          "GET /api/confluent/deployment/status",
          `nodedeploy ${row[1]}`,
          `# 节点 ${row[0]} 的状态来自 Confluent 实时输出`
        ].join("\n")
      : [
          `# 查看部署任务 ${row[0]}`,
          `目标节点: ${row[1]}`,
          `Profile: ${row[2]}`,
          `状态: ${row[4]} / ${row[5]}`,
          spec.command
        ].join("\n");

  const cancelDeployment = async () => {
    if (confirmText !== row[1]) {
      setError(`请输入节点名 ${row[1]}。`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await apiFetch("/api/confluent/deployment/cancel", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ target: row[1], execute: true, confirmText })
      });
      const data = await response.json() as { success: boolean; message: string };
      if (!response.ok || !data.success) throw new Error(data.message || "取消失败");
      showToast("success", data.message);
      onChanged();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "取消部署失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-layer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="modal-card deployment-modal" role="dialog" aria-modal="true">
        <header>
          <h2>{isCancel ? `取消 ${row[0]} 部署` : isSource ? `${row[0]} 来源` : `${row[0]} 详情`}</h2>
          <button className="icon-button" onClick={onClose} aria-label="关闭弹窗"><X size={18} /></button>
        </header>
        <div className="generic-action-body">
          <div className={isCancel ? "inline-alert" : "inline-hint"}>{isCancel ? spec.writePolicy : spec.description}</div>
          <div className="node-modal-grid">
            <Metric label="任务 ID" value={row[0]} />
            <Metric label="目标节点" value={row[1]} />
            <Metric label="Profile" value={row[2]} />
            <Metric label="状态" value={row[4]} tone={row[4] === "失败" ? "danger" : "info"} />
          </div>
          <div className="command-preview">
            <p>后端命令 / API 对应关系</p>
            <pre>{commandPreview}</pre>
          </div>
          {isCancel && <label className="modal-form">
            输入节点名确认
            <input value={confirmText} onChange={(event) => setConfirmText(event.target.value)} placeholder={row[1]} disabled={busy} />
          </label>}
          {error && <div className="inline-error">{error}</div>}
          <div className="form-actions">
            <button className="secondary-button" onClick={onClose} disabled={busy}>关闭</button>
            {isCancel && <button className="primary-button danger-button" onClick={() => void cancelDeployment()} disabled={busy || confirmText !== row[1]}>{busy ? "正在取消..." : "确认取消部署"}</button>}
          </div>
        </div>
      </section>
    </div>
  );
}

function deploymentStateLabel(state: string) {
  const labels: Record<string, string> = {
    none: "未部署",
    pending: "待启动",
    installing: "安装中",
    completed: "已完成",
    failed: "失败",
    staged: "已暂存",
    ready: "已准备",
    unknown: "未知"
  };
  return labels[state] || state;
}

function VmPxeWizard({
  backendOverview,
  showToast,
  reloadBackend
}: {
  backendOverview: BackendOverview | null;
  showToast: PageProps["showToast"];
  reloadBackend: PageProps["reloadBackend"];
}) {
  const [preflight, setPreflight] = useState<PxePreflight | null>(null);
  const [form, setForm] = useState({
    nodeName: "example-node-001",
    mac: "",
    ip: "",
    gateway: "",
    groups: "vmware,test",
    profile: "",
    hostname: "example-node-001",
    ntpServers: "ntp.example.com",
    sshTrustNodes: "everything",
    rootPassword: "",
    rootPasswordConfirm: "",
    bmcAddress: "",
    bmcMethod: "",
    bmcUser: "",
    bmcPassword: "",
    allowUpdate: false,
    confirmText: ""
  });
  const [result, setResult] = useState<PxeActionResult | null>(null);
  const [busy, setBusy] = useState("");

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await apiFetch("/api/confluent/pxe/preflight", { cache: "no-store" });
        const data = (await response.json()) as PxePreflight;
        if (cancelled) return;
        setPreflight(data);
        setForm((value) => ({
          ...value,
          profile: data.readyProfiles.includes(value.profile) ? value.profile : data.recommendedTemplate.profile || data.readyProfiles[0] || "",
          groups: value.groups || data.recommendedTemplate.groups,
          gateway: value.gateway || data.recommendedTemplate.gateway,
          ntpServers: value.ntpServers || data.recommendedTemplate.ntpServers || "ntp.example.com",
          sshTrustNodes: value.sshTrustNodes || data.recommendedTemplate.sshTrustNodes || "everything"
        }));
      } catch {
        if (!cancelled) showToast("error", "PXE 预检查读取失败");
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [backendOverview?.profiles, showToast]);

  const postPxe = async (path: string, action: string, execute = false) => {
    const clientErrors = [
      /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,62}$/.test(form.nodeName.trim()) ? "" : "节点名称需为 2-63 位字母、数字、点、下划线或连字符。",
      /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(form.mac.trim()) ? "" : "MAC 地址格式应为 02:00:00:aa:bb:cc。",
      /^(\d{1,3}\.){3}\d{1,3}$/.test(form.ip.trim()) ? "" : "请输入有效的 IPv4 装机地址。",
      /^(\d{1,3}\.){3}\d{1,3}$/.test(form.gateway.trim()) ? "" : "请输入有效的 IPv4 网关。",
      form.profile.trim() ? "" : "请选择已通过预检查的 OS Profile。",
      /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,253}$/.test(form.hostname.trim()) ? "" : "请输入有效的主机名。",
      form.ntpServers.trim() ? "" : "请填写至少一个 NTP 服务器。",
      form.rootPassword.length >= 12 ? "" : "root 密码至少需要 12 位。",
      form.rootPassword === form.rootPasswordConfirm ? "" : "两次输入的 root 密码不一致。",
      (form.bmcAddress || form.bmcMethod || form.bmcUser || form.bmcPassword) && !(form.bmcAddress && form.bmcMethod && form.bmcUser && form.bmcPassword) ? "BMC 信息必须填写完整，或全部留空。" : ""
    ].filter(Boolean);
    if (clientErrors.length) {
      setResult({ success: false, message: "请先修正表单参数，尚未请求后端。", errors: clientErrors });
      showToast("error", clientErrors[0]);
      return;
    }
    setBusy(action);
    setResult(null);
    try {
      const response = await apiFetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, execute })
      });
      const data = (await response.json()) as PxeActionResult;
      setResult(data);
      if (!response.ok || !data.success) {
        showToast("error", data.message || "操作未通过校验");
      } else {
        showToast(data.executed ? "success" : "info", data.message);
        if (data.executed) void reloadBackend();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "请求失败";
      setResult({ success: false, message });
      showToast("error", message);
    } finally {
      setBusy("");
    }
  };

  const canExecute = form.confirmText === form.nodeName && form.nodeName.trim() && form.profile.trim() && form.rootPassword.length >= 12 && form.rootPassword === form.rootPasswordConfirm;

  return (
    <section className="pxe-wizard" aria-label="虚拟机 PXE 测试向导">
      <div className="pxe-head">
        <div>
          <h2>虚拟机 PXE 测试向导</h2>
          <p>先完成节点身份、网络、root 凭据和安装基线校验，再受控写入节点定义与 prepare-only 部署状态。密码只通过服务端受保护通道写入。</p>
        </div>
        <button className="secondary-button" onClick={() => void postPxe("/api/confluent/pxe/validate-node", "validate")} disabled={busy === "validate"}>
          {busy === "validate" ? "校验中..." : "运行校验"}
        </button>
      </div>
      <div className="preflight-grid">
        {(preflight?.checks ?? []).map((check) => (
          <button className="preflight-card" key={check.key} onClick={() => setResult({ success: true, message: check.detail })}>
            <span>{check.label}</span>
            <Badge label={check.status} />
            <p>{check.detail}</p>
          </button>
        ))}
      </div>
      <div className="pxe-form-grid">
        <label>
          节点名称
          <input value={form.nodeName} onChange={(event) => setForm({ ...form, nodeName: event.target.value, hostname: event.target.value, confirmText: "" })} placeholder="example-node-001" />
        </label>
        <label>
          VM MAC 地址
          <input value={form.mac} onChange={(event) => setForm({ ...form, mac: event.target.value })} placeholder="02:00:00:aa:bb:cc" />
        </label>
        <label>
          VM 装机 IP
          <input value={form.ip} onChange={(event) => setForm({ ...form, ip: event.target.value })} placeholder="例如 192.0.2.50" />
        </label>
        <label>
          网关
          <input value={form.gateway} onChange={(event) => setForm({ ...form, gateway: event.target.value })} placeholder="例如 192.0.2.1" />
        </label>
        <label>
          OS Profile
          <select value={form.profile} onChange={(event) => setForm({ ...form, profile: event.target.value })}>
            <option value="">请选择 Profile</option>
            {(preflight?.readyProfiles?.length ? preflight.readyProfiles : []).map((profile) => (
              <option key={profile} value={profile}>{profile}</option>
            ))}
          </select>
        </label>
        <label>
          分组
          <input value={form.groups} onChange={(event) => setForm({ ...form, groups: event.target.value })} placeholder="vmware,test" />
        </label>
        <label>
          安装后主机名
          <input value={form.hostname} onChange={(event) => setForm({ ...form, hostname: event.target.value })} placeholder="compute-node-01" />
        </label>
        <label>
          NTP 服务器
          <input value={form.ntpServers} onChange={(event) => setForm({ ...form, ntpServers: event.target.value })} placeholder="ntp.example.com" />
        </label>
        <label>
          SSH 信任节点范围
          <input value={form.sshTrustNodes} onChange={(event) => setForm({ ...form, sshTrustNodes: event.target.value })} placeholder="everything" />
        </label>
        <label>
          root 密码
          <input type="password" autoComplete="new-password" value={form.rootPassword} onChange={(event) => setForm({ ...form, rootPassword: event.target.value })} placeholder="至少 12 位" />
        </label>
        <label>
          确认 root 密码
          <input type="password" autoComplete="new-password" value={form.rootPasswordConfirm} onChange={(event) => setForm({ ...form, rootPasswordConfirm: event.target.value })} placeholder="再次输入 root 密码" />
        </label>
      </div>
      <div className="form-section-head">
        <div>
          <strong>BMC / IPMI（物理机可选）</strong>
          <p>虚拟机可以全部留空；物理机填写后用于 Redfish/IPMI 电源和硬件管理。BMC 账号权限需在 BMC 控制器侧授予管理员或运维角色。</p>
        </div>
      </div>
      <div className="pxe-form-grid">
        <label>
          BMC 地址
          <input value={form.bmcAddress} onChange={(event) => setForm({ ...form, bmcAddress: event.target.value })} placeholder="例如 198.51.100.20" />
        </label>
        <label>
          管理协议
          <select value={form.bmcMethod} onChange={(event) => setForm({ ...form, bmcMethod: event.target.value })}>
            <option value="">虚拟机 / 不配置</option>
            <option value="redfish">Redfish（推荐）</option>
            <option value="ipmi">IPMI</option>
          </select>
        </label>
        <label>
          BMC 用户名
          <input value={form.bmcUser} onChange={(event) => setForm({ ...form, bmcUser: event.target.value })} autoComplete="off" placeholder="管理员账号" />
        </label>
        <label>
          BMC 密码
          <input type="password" value={form.bmcPassword} onChange={(event) => setForm({ ...form, bmcPassword: event.target.value })} autoComplete="new-password" placeholder="不会显示在命令或审计中" />
        </label>
      </div>
      <label className="check-line pxe-check">
        <input type="checkbox" checked={form.allowUpdate} onChange={(event) => setForm({ ...form, allowUpdate: event.target.checked })} />
        如果节点已存在，允许更新这个测试节点的属性
      </label>
      <label className="confirm-line">
        执行确认
        <input value={form.confirmText} onChange={(event) => setForm({ ...form, confirmText: event.target.value })} placeholder={`输入节点名 ${form.nodeName} 后才允许真实写入`} />
      </label>
      <div className="pxe-actions">
        <button className="secondary-button" onClick={() => void postPxe("/api/confluent/pxe/define-node", "preview-define", false)} disabled={Boolean(busy)}>
          预览节点定义命令
        </button>
        <button className="primary-button" onClick={() => void postPxe("/api/confluent/pxe/define-node", "define", true)} disabled={Boolean(busy) || !canExecute || !preflight?.ready}>
          {busy === "define" ? "写入中..." : "写入节点定义"}
        </button>
        <button className="secondary-button" onClick={() => void postPxe("/api/confluent/pxe/prepare-deploy", "preview-deploy", false)} disabled={Boolean(busy)}>
          预览 PXE 准备命令
        </button>
        <button className="primary-button" onClick={() => void postPxe("/api/confluent/pxe/prepare-deploy", "prepare", true)} disabled={Boolean(busy) || !canExecute || !preflight?.ready}>
          {busy === "prepare" ? "准备中..." : "准备 PXE 部署"}
        </button>
      </div>
      {result && (
        <div className={result.success ? "pxe-result" : "pxe-result error"}>
          <strong>{result.message}</strong>
          {Boolean(result.errors?.length) && result.errors?.map((item) => <p key={item}>{item}</p>)}
          {Boolean(result.warnings?.length) && result.warnings?.map((item) => <p key={item}>{item}</p>)}
          {result.commands && (
            <pre>{[result.commands.define.join(" "), result.commands.prepareDeploy.join(" ")].join("\n")}</pre>
          )}
          {result.command && <pre>{result.command}</pre>}
          {result.stdout && <pre>{result.stdout}</pre>}
          {result.stderr && <pre>{result.stderr}</pre>}
        </div>
      )}
    </section>
  );
}

function ReadinessGrid({ deploymentInfo }: { deploymentInfo: DeploymentInfo | null }) {
  const diagnostics = deploymentInfo?.profileDiagnostics ?? [];
  const items = diagnostics.length ? diagnostics.map((item) => [
    item.profile,
    item.ready
      ? item.repositoryChecks.length
        ? `${item.repositoryChecks.length} 个启动/安装资源已检查。`
        : "启动文件、安装配置和服务可用性检查通过。"
      : item.errors.map((error) => error.message).join("；"),
    item.ready ? "正常" : "失败"
  ]) : [["Profile 诊断", "正在读取真实 Profile 文件和安装源状态。", "检查中"]];

  return (
    <div className="readiness-grid">
      {items.map(([title, text, status]) => (
        <div key={title} className="readiness-card">
          <span>{title}</span>
          <p>{text}</p>
          <Badge label={status} />
        </div>
      ))}
    </div>
  );
}

function PowerPage({ busyAction, backendOverview }: PageProps) {
  const [powerModal, setPowerModal] = useState<{ action: string; node?: NodeRecord } | null>(null);
  const actions = ["开机", "关机", "重启", "强制断电", "PXE 启动", "硬盘启动", "定位灯"];
  const liveNodes = getDisplayNodes(backendOverview).slice(0, 5);
  const hardwareUnavailable = Boolean(backendOverview?.hardware?.timedOut || (backendOverview?.available && !backendOverview.hardware.available));
  return (
    <div className="page-grid">
      <div className={hardwareUnavailable ? "inline-alert" : "inline-hint"}>
        {hardwareUnavailable
          ? "当前 nodepower status 访问 BMC 超时，真实开关机/重启操作未开放执行。请先排查 BMC 网络、hardwaremanagement.manager 和凭据。"
          : "当前页面只读取电源状态；开机、关机、重启等写操作仍处于受控模拟状态。"}
      </div>
      <div className="power-actions">
        {actions.map((label) => (
          <button className={`power-tile ${label.includes("强制") || label === "关机" ? "danger" : ""}`} key={label} onClick={() => setPowerModal({ action: label })} disabled={busyAction === label || hardwareUnavailable}>
            <Power size={20} />
            <span>{busyAction === label ? "执行中..." : hardwareUnavailable ? `${label}不可用` : label}</span>
          </button>
        ))}
      </div>
      <Card title="节点电源状态">
        <DataTable
          headers={["节点名称", "电源状态", "健康状态", "BMC 协议", "最后操作", "操作"]}
          rows={liveNodes.map((node) => [
            node.name,
            <Badge key={`${node.name}-power`} label={hardwareUnavailable ? "不可达" : node.status === "离线" ? "关机" : "开机"} />,
            <Badge key={`${node.name}-health`} label={hardwareUnavailable ? "警告" : node.status === "警告" ? "警告" : "正常"} />,
            node.role === "Management" ? "IPMI" : "Redfish",
            backendOverview?.available ? formatBackendTime(backendOverview.generatedAt) : "未同步",
            <button className="link-button" key={`${node.name}-exec`} onClick={() => setPowerModal({ action: "节点电源操作", node })} disabled={hardwareUnavailable}>
              {hardwareUnavailable ? "不可执行" : "执行"}
            </button>
          ])}
        />
      </Card>
      {powerModal && (
        <PowerActionModal
          action={powerModal.action}
          node={powerModal.node}
          onClose={() => setPowerModal(null)}
        />
      )}
    </div>
  );
}

function PowerActionModal({ action, node, onClose }: { action: string; node?: NodeRecord; onClose: () => void }) {
  const target = node?.name ?? "<noderange>";
  const command = node
    ? `nodepower ${target} status\nnodepower ${target} <on|off|reset|bootdev>`
    : `nodepower ${target} status\nnodepower ${target} ${action}`;
  return (
    <div className="modal-layer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="modal-card generic-action-modal" role="dialog" aria-modal="true">
        <header>
          <h2>{action}审批预览</h2>
          <button className="icon-button" onClick={onClose} aria-label="关闭弹窗"><X size={18} /></button>
        </header>
        <div className="generic-action-body">
          <div className="inline-alert">
            电源操作会影响真实节点运行状态，必须确认 BMC 可达、目标范围正确并写入审计。本页面当前只生成审批预览，不直接执行。
          </div>
          <div className="node-modal-grid">
            <Metric label="目标" value={target} />
            <Metric label="动作" value={action} />
            <Metric label="协议" value={node?.role === "Management" ? "IPMI" : "Redfish/IPMI"} />
            <Metric label="执行策略" value="审批后执行" tone="warning" />
          </div>
          <div className="command-preview">
            <p>后端命令预览</p>
            <pre>{command}</pre>
          </div>
          <div className="form-actions">
            <button className="secondary-button" onClick={onClose}>关闭</button>
            <button className="primary-button" onClick={onClose}>确认仅保存预览</button>
          </div>
        </div>
      </section>
    </div>
  );
}

function FirmwarePage({ showToast }: PageProps) {
  const [firmware, setFirmware] = useState<FirmwareStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [modal, setFirmwareModal] = useState<FirmwareModalKind>(null);
  const [selectedRow, setSelectedRow] = useState<FirmwareRow | null>(null);
  const [taskPreview, setTaskPreview] = useState("");
  const [taskForm, setTaskForm] = useState({
    target: "everything",
    firmwareType: "BMC/BIOS",
    packagePath: "/var/lib/confluent/firmware/<vendor>/<package>",
    window: "待安排维护窗口"
  });

  const loadFirmware = async () => {
    setLoading(true);
    setError("");
    try {
      const response = await apiFetch("/api/confluent/firmware", { cache: "no-store" });
      const data = (await response.json()) as FirmwareStatus;
      if (!response.ok || !data.success) throw new Error(data.message || `HTTP ${response.status}`);
      setFirmware(data);
    } catch (fetchError) {
      const message = fetchError instanceof Error ? fetchError.message : "固件接口读取失败";
      setError(message);
      showToast("error", `固件接口读取失败：${message}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadFirmware();
  }, []);

  const openFirmwareModal = (kind: FirmwareModalKind, row?: FirmwareRow) => {
    setSelectedRow(row ?? firmware?.rows[0] ?? null);
    setTaskPreview("");
    setFirmwareModal(kind);
  };

  const closeFirmwareModal = () => {
    setFirmwareModal(null);
    setSelectedRow(null);
    setTaskPreview("");
  };

  const refreshFirmware = async () => {
    await loadFirmware();
    showToast("success", "固件状态已重新读取");
  };

  const buildTaskPreview = () => {
    if (!taskForm.target.trim()) {
      setTaskPreview("请先填写目标节点范围，例如 everything、test 或具体节点名。");
      return;
    }
    setTaskPreview([
      "# 只生成固件任务预览，不会执行",
      `nodefirmware ${taskForm.target} list`,
      `nodefirmware ${taskForm.target} updatestatus`,
      `nodefirmware ${taskForm.target} update --parameterfile <已审核参数文件>`,
      "",
      `维护窗口：${taskForm.window}`,
      `固件类型：${taskForm.firmwareType}`,
      `固件包路径：${taskForm.packagePath}`
    ].join("\n"));
  };

  const rows = firmware?.rows ?? [];
  const selected = selectedRow ?? rows[0] ?? null;

  return (
    <div className="page-grid">
      <div className="page-toolbar compact firmware-toolbar">
        <div>
          <h2>固件管理</h2>
          <p>固件页用于查看 nodefirmware 只读状态、规划固件升级任务，并阻止无维护窗口的危险操作。</p>
        </div>
        <div className="toolbar-actions">
          <button className="primary-button" onClick={() => openFirmwareModal("create")}>
            <Plus size={16} />
            新增
          </button>
          <button className="secondary-button" onClick={() => void refreshFirmware()} disabled={loading}>
            <RefreshCw className={loading ? "spin" : ""} size={16} />
            {loading ? "刷新中..." : "刷新"}
          </button>
        </div>
      </div>

      <div className={firmware?.available ? "inline-hint" : "inline-alert"}>
        {loading && !firmware
          ? "正在读取 nodefirmware list 和 nodefirmware updatestatus..."
          : error
            ? `固件接口读取失败：${error}`
            : firmware?.message ?? "固件管理依赖真实 BMC 和 Confluent nodefirmware 能力；虚拟机环境通常只能做流程预览。"}
      </div>

      <div className="firmware-status-grid">
        <Metric label="后端接口" value="/api/confluent/firmware" />
        <Metric label="真实执行" value="禁用 update" tone="warning" />
        <Metric label="最近刷新" value={firmware?.generatedAt ? formatBackendTime(firmware.generatedAt) : "未读取"} />
      </div>

      <Card title="固件管理">
        {loading && !firmware ? (
          <div className="loading-state firmware-loading">
            <RefreshCw className="spin" size={28} />
            <span>正在读取固件状态...</span>
          </div>
        ) : rows.length ? (
          <DataTable
            headers={["名称", "类型", "状态", "更新时间", "操作"]}
            rows={rows.map((row) => [
              row.name,
              row.type,
              <Badge key={`${row.name}-status`} label={row.status} />,
              row.updatedAt,
              <div className="table-actions" key={`${row.name}-actions`}>
                <button className="link-button" onClick={() => openFirmwareModal("detail", row)}>详情</button>
                <button className="link-button danger-text" onClick={() => openFirmwareModal("delete", row)}>删除</button>
              </div>
            ])}
          />
        ) : (
          <EmptyState
            title="暂无固件状态"
            description="当前没有读取到 nodefirmware 返回结果。可以刷新接口，或先新建一个受控任务预览。"
            action={
              <div className="empty-actions">
                <button className="primary-button" onClick={() => openFirmwareModal("create")}>新增任务预览</button>
                <button className="secondary-button" onClick={() => void refreshFirmware()}>重新读取</button>
              </div>
            }
          />
        )}
      </Card>

      {modal && (
        <FirmwareModal
          modal={modal}
          row={selected}
          firmware={firmware}
          taskForm={taskForm}
          taskPreview={taskPreview}
          setTaskForm={setTaskForm}
          buildTaskPreview={buildTaskPreview}
          onOpen={openFirmwareModal}
          onClose={closeFirmwareModal}
        />
      )}
    </div>
  );
}

function FirmwareModal({
  modal,
  row,
  firmware,
  taskForm,
  taskPreview,
  setTaskForm,
  buildTaskPreview,
  onOpen,
  onClose
}: {
  modal: FirmwareModalKind;
  row: FirmwareRow | null;
  firmware: FirmwareStatus | null;
  taskForm: { target: string; firmwareType: string; packagePath: string; window: string };
  taskPreview: string;
  setTaskForm: (value: { target: string; firmwareType: string; packagePath: string; window: string }) => void;
  buildTaskPreview: () => void;
  onOpen: (kind: FirmwareModalKind, row?: FirmwareRow) => void;
  onClose: () => void;
}) {
  return (
    <div className="modal-layer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="modal-card firmware-modal" role="dialog" aria-modal="true">
        <header>
          <h2>{modal === "create" ? "新增固件任务预览" : modal === "delete" ? "删除操作已拦截" : `${row?.name ?? "固件项"} 详情`}</h2>
          <button className="icon-button" onClick={onClose} aria-label="关闭弹窗"><X size={18} /></button>
        </header>
        {modal === "create" ? (
          <div className="firmware-modal-body">
            <div className="inline-alert">
              固件升级会修改硬件固件，必须有维护窗口、固件包校验、回滚方案和审计记录。本页面当前只生成任务预览，不直接执行 update。
            </div>
            <div className="firmware-form-grid">
              <label>
                目标节点范围
                <input value={taskForm.target} onChange={(event) => setTaskForm({ ...taskForm, target: event.target.value })} />
              </label>
              <label>
                固件类型
                <select value={taskForm.firmwareType} onChange={(event) => setTaskForm({ ...taskForm, firmwareType: event.target.value })}>
                  <option>BMC/BIOS</option>
                  <option>网卡 / HCA</option>
                  <option>RAID / 存储适配器</option>
                  <option>GPU 固件</option>
                </select>
              </label>
              <label>
                固件包路径
                <input value={taskForm.packagePath} onChange={(event) => setTaskForm({ ...taskForm, packagePath: event.target.value })} />
              </label>
              <label>
                维护窗口
                <input value={taskForm.window} onChange={(event) => setTaskForm({ ...taskForm, window: event.target.value })} />
              </label>
            </div>
            <div className="command-preview">
              <p>后端命令预览</p>
              <pre>{taskPreview || "点击“生成预览”后显示 nodefirmware 命令，不会执行真实升级。"}</pre>
            </div>
            <div className="form-actions">
              <button className="secondary-button" onClick={onClose}>取消</button>
              <button className="primary-button" onClick={buildTaskPreview}>生成预览</button>
            </div>
          </div>
        ) : modal === "delete" ? (
          <div className="firmware-modal-body">
            <div className="inline-error">
              固件记录不是普通业务数据，不能从页面直接删除。对于正在执行的真实固件任务，应在维护窗口和审计流程中处理。
            </div>
            <div className="node-modal-grid">
              <Metric label="对象" value={row?.name ?? "未选择"} />
              <Metric label="类型" value={row?.type ?? "未知"} />
              <Metric label="当前状态" value={row?.status ?? "未知"} />
              <Metric label="风险级别" value={row?.risk ?? "高风险"} tone="warning" />
            </div>
            <div className="command-preview">
              <p>允许的替代动作</p>
              <pre>{[
                "nodefirmware everything list",
                "nodefirmware everything updatestatus",
                "# 删除/取消/回滚固件任务需要后端审批接口和审计记录，当前不开放。"
              ].join("\n")}</pre>
            </div>
            <div className="form-actions">
              <button className="secondary-button" onClick={onClose}>关闭</button>
              <button className="primary-button" onClick={() => row && onOpen("detail", row)}>查看详情</button>
            </div>
          </div>
        ) : (
          <div className="firmware-modal-body">
            <div className="node-modal-grid">
              <Metric label="名称" value={row?.name ?? "未选择"} />
              <Metric label="类型" value={row?.type ?? "未知"} />
              <Metric label="状态" value={row?.status ?? "未知"} />
              <Metric label="风险" value={row?.risk ?? "未知"} />
            </div>
            <div className="inline-hint">{row?.purpose ?? "该项用于说明固件管理后端能力。"}</div>
            <div className="command-preview">
              <p>对应后端命令</p>
              <pre>{row?.command ?? firmware?.commands.list ?? "nodefirmware list"}</pre>
            </div>
            {(row?.stdout || row?.stderr) && (
              <div className="command-preview">
                <p>命令返回</p>
                <pre>{[row?.stdout, row?.stderr].filter(Boolean).join("\n")}</pre>
              </div>
            )}
            <div className="form-actions">
              <button className="secondary-button" onClick={onClose}>关闭</button>
              <button className="secondary-button" onClick={() => row && onOpen("delete", row)}>删除</button>
              <button className="primary-button" onClick={() => onOpen("create")}>新增任务预览</button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function HealthPage({ runAction, backendOverview, openPage, reloadBackend, backendLoading }: PageProps) {
  const liveNodes = getDisplayNodes(backendOverview);
  const hardwareUnavailable = Boolean(backendOverview?.hardware?.timedOut || (backendOverview?.available && !backendOverview.hardware.available));
  const warningCount = liveNodes.filter((node) => node.status === "警告" || node.status === "离线").length;
  const diagnosis = hardwareUnavailable
    ? "当前节点是虚拟机或未配置 BMC，Confluent 已能读取节点配置，但不能读取真实硬件传感器。"
    : "Confluent 已能读取硬件健康数据，可以继续查看传感器和节点健康。";
  const nextSteps = [
    ["虚拟机 PXE 测试", "不依赖 BMC，继续在部署页完成节点定义和 prepare-only PXE 准备。", "deploy"],
    ["真实物理机健康", "接入物理机后先确认 hardwaremanagement.manager、账号、网络和 Redfish/IPMI 连通。", "nodes"],
    ["电源/传感器验证", "BMC 可达后再开放 nodepower、nodehealth、nodesensors、nodefirmware。", "power"]
  ];
  return (
    <div className="health-layout">
      <section className={hardwareUnavailable ? "health-summary unavailable" : "health-summary"}>
        <div>
          <span>诊断结论</span>
          <h2>{hardwareUnavailable ? "虚拟机或未配置 BMC，硬件健康暂不可评估" : "硬件健康数据可读取"}</h2>
          <p>{diagnosis}</p>
        </div>
        <div className="health-score">
          <strong>{hardwareUnavailable ? "不可评估" : "92"}</strong>
          <em>{hardwareUnavailable ? "等待真实 BMC" : "健康评分"}</em>
        </div>
      </section>

      <div className="health-diagnostic-grid">
        <Card title="当前可用能力">
          <div className="stat-stack">
            <Metric label="节点配置读取" value={`${liveNodes.length} 台`} tone="success" />
            <Metric label="OS Profile" value={backendOverview?.profiles?.join(", ") || "未读取"} tone="success" />
            <Metric label="PXE 装机准备" value="可继续测试" tone="info" />
          </div>
        </Card>
        <Card title="当前不可用能力">
          <div className="stat-stack">
            <Metric label="BMC 状态" value={hardwareUnavailable ? "超时" : "可读"} tone={hardwareUnavailable ? "danger" : "success"} />
            <Metric label="警告/不可达节点" value={String(warningCount)} tone={warningCount ? "warning" : "success"} />
            <Metric label="传感器评分" value={hardwareUnavailable ? "暂停" : "可用"} tone={hardwareUnavailable ? "warning" : "success"} />
          </div>
        </Card>
        <Card
          title="页面目标"
          action={<button className="link-button" onClick={() => void reloadBackend()} disabled={backendLoading}>{backendLoading ? "同步中..." : "重新诊断"}</button>}
        >
          <div className="advice-list">
            <p>这个页面用于判断 Confluent 是否能拿到真实硬件健康数据。</p>
            <p>在虚拟机测试阶段，它应该明确提示“无 BMC，不影响 PXE 装机测试”。</p>
            <p>接入物理机后，它才展示 CPU 温度、风扇、电源、固件等真实传感器状态。</p>
          </div>
        </Card>
      </div>

      <Card title="健康命令探测结果">
        <DataTable
          headers={["检查项", "当前结果", "判定", "对 PXE 测试影响", "操作"]}
          rows={hardwareUnavailable ? [
            ["nodehealth", "timeout", <Badge key="nodehealth" label="警告" />, "不影响 VM PXE prepare-only 测试", <button className="link-button" key="nodehealth-action" onClick={() => runAction("nodehealth", "nodehealth 依赖 BMC，虚拟机环境可忽略")}>说明</button>],
            ["nodesensors", "timeout", <Badge key="nodesensors" label="警告" />, "不影响 OS Profile 和 PXE 文件准备", <button className="link-button" key="nodesensors-action" onClick={() => runAction("nodesensors", "nodesensors 需要真实硬件传感器")}>说明</button>],
            ["nodeinventory", "timeout", <Badge key="nodeinventory" label="警告" />, "不影响手动启动虚拟机 PXE", <button className="link-button" key="nodeinventory-action" onClick={() => runAction("nodeinventory", "nodeinventory 需要 BMC 资产接口")}>说明</button>]
          ] : [
            ["CPU 温度", "62°C", <Badge key="cpu" label="正常" />, "可作为物理机健康参考", <button className="link-button" key="cpu-action" onClick={() => void reloadBackend()} disabled={backendLoading}>{backendLoading ? "同步中" : "重新诊断"}</button>],
            ["GPU 温度", "78°C", <Badge key="gpu" label="警告" />, "需要关注散热", <button className="link-button" key="gpu-action" onClick={() => openPage("api")}>查看 API</button>],
            ["风扇转速", "8,200 RPM", <Badge key="fan" label="正常" />, "可作为物理机健康参考", <button className="link-button" key="fan-action" onClick={() => void reloadBackend()} disabled={backendLoading}>{backendLoading ? "同步中" : "重新诊断"}</button>]
          ]}
        />
      </Card>

      <Card title="下一步怎么做">
        <div className="health-next-steps">
          {nextSteps.map(([title, text, page]) => (
            <button key={title} onClick={() => openPage(page)}>
              <strong>{title}</strong>
              <span>{text}</span>
            </button>
          ))}
        </div>
      </Card>
    </div>
  );
}

function TopologyPage({ runAction, backendOverview }: PageProps) {
  const liveNodes = getDisplayNodes(backendOverview);
  return (
    <div className="topology-layout">
      <Card title="机柜列表">
        <div className="rack-list">
          {["R01", "R02", "R03", "R04"].map((rack, index) => (
            <button className={index === 0 ? "active" : ""} key={rack} onClick={() => runAction(rack, `已切换到机柜 ${rack}`)}>
              {rack}
            </button>
          ))}
        </div>
      </Card>
      <Card title="R01 机柜 U 位视图">
        <div className="rack-view">
          {liveNodes.slice(0, 7).map((node, index) => (
            <button className={`rack-unit ${toneByStatus[node.status]}`} key={node.name} onClick={() => runAction(`rack-${node.name}`, `${node.name} 已选中`)}>
              <span>U{String(42 - index * 2).padStart(2, "0")}</span>
              <b>{node.name}</b>
            </button>
          ))}
        </div>
      </Card>
      <Card title="图例与统计">
        <div className="legend-list">
          {["在线", "故障", "警告", "空闲", "管理节点"].map((label) => (
            <span key={label}>
              <i />
              {label}
            </span>
          ))}
        </div>
      </Card>
    </div>
  );
}

function ApiPage({ apiError, setApiError, busyAction, runAction, showToast }: PageProps) {
  const [method, setMethod] = useState("GET");
  const [path, setPath] = useState("/overview");
  const [response, setResponse] = useState("{\n  \"message\": \"当前 API Explorer 连接的是本项目只读代理 /api/confluent/*，不是浏览器直连 Confluent 4005 端口。\"\n}");

  const sendRequest = async () => {
    if (!path.startsWith("/")) {
      setApiError("接口路径必须以 / 开头");
      return;
    }
    if (method !== "GET") {
      setApiError("当前只读代理仅开放 GET。POST/PUT/DELETE 等写操作需要权限、二次确认和审计后再接入。");
      return;
    }
    setApiError("");
    try {
      const proxyPath = path.startsWith("/api/confluent") ? path : `/api/confluent${path}`;
      const result = await apiFetch(proxyPath, { cache: "no-store" });
      const text = await result.text();
      try {
        setResponse(JSON.stringify(JSON.parse(text), null, 2));
      } catch {
        setResponse(text);
      }
      if (!result.ok) throw new Error(`HTTP ${result.status}`);
      runAction("api-send", "只读代理请求已完成");
    } catch (error) {
      const message = error instanceof Error ? error.message : "请求失败";
      setApiError(`请求失败：${message}`);
      showToast("error", `请求失败：${message}`);
    }
  };

  const copyResponse = async () => {
    try {
      await navigator.clipboard?.writeText(response);
      showToast("success", "响应结果已复制");
    } catch {
      showToast("error", "复制失败，请手动选择 JSON 内容");
    }
  };

  return (
    <div className="api-layout">
      <Card title="API 资源树">
        <div className="api-tree">
          {["/overview", "/nodes", "/nodegroups", "/deployment", "/discovery", "/version", "/command-map"].map((item) => (
            <button key={item} onClick={() => setPath(item)}>
              <Database size={16} />
              {item}
            </button>
          ))}
        </div>
      </Card>
      <Card title="请求配置">
        <div className="api-form">
          <label>
            请求方法
            <select value={method} onChange={(event) => setMethod(event.target.value)}>
              <option>GET</option>
              <option>POST</option>
              <option>PUT</option>
              <option>DELETE</option>
            </select>
          </label>
          <label>
            接口路径
            <input value={path} onChange={(event) => setPath(event.target.value)} />
          </label>
          {apiError && <div className="inline-error">{apiError}</div>}
          <div className="form-actions">
            <button className="primary-button" onClick={sendRequest} disabled={busyAction === "api-send"}>
              <Send size={16} />
              {busyAction === "api-send" ? "发送中..." : "发送请求"}
            </button>
            <button className="secondary-button" onClick={copyResponse}>
              复制结果
            </button>
          </div>
        </div>
      </Card>
      <Card title="响应结果">
        <pre className="code-panel">{response}</pre>
      </Card>
    </div>
  );
}

function DiscoveryPage({ backendOverview, backendLoading, reloadBackend, showToast, openPage }: PageProps) {
  const [modal, setDiscoveryModal] = useState<DiscoveryModalKind>(null);
  const [selectedCandidate, setSelectedCandidate] = useState<DiscoveryCandidate | null>(null);
  const [refreshMessage, setRefreshMessage] = useState("尚未手动刷新，页面加载时已读取 nodediscover list。");
  const [csvText, setCsvText] = useState("nodeName,mac,ip,profile,groups,gateway\ncompute001,02:00:00:00:01:01,192.0.2.101,rhel-9-x86_64-default,compute,192.0.2.1");
  const [csvResult, setCsvResult] = useState("");
  const [rescanArmed, setRescanArmed] = useState(false);
  const [rescanBusy, setRescanBusy] = useState(false);
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignForm, setAssignForm] = useState({ nodeName: "", groups: "compute", confirmText: "" });

  const candidates = getDiscoveryCandidates(backendOverview);
  const usingBackend = Boolean(backendOverview?.available);
  const waitingForBackend = backendLoading && !backendOverview;
  const backendUnavailable = Boolean(backendOverview && !backendOverview.available);
  const hasCandidates = candidates.length > 0;
  const selectedOrFirst = selectedCandidate ?? candidates[0] ?? null;

  const openModal = (kind: DiscoveryModalKind, candidate?: DiscoveryCandidate) => {
    setSelectedCandidate(candidate ?? null);
    if (kind === "assign") setAssignForm({ nodeName: candidate?.record && candidate.record !== "未命名候选" ? candidate.record : "", groups: "compute", confirmText: "" });
    setCsvResult("");
    setDiscoveryModal(kind);
  };

  const closeModal = () => {
    setDiscoveryModal(null);
    setSelectedCandidate(null);
    setCsvResult("");
  };

  const refreshDiscovery = async () => {
    setRefreshMessage("正在通过后端代理重新读取 nodediscover list...");
    await reloadBackend();
    const time = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date());
    setRefreshMessage(`已刷新：${time} 已重新请求 nodediscover list；当前页面显示 ${candidates.length} 条候选。`);
    showToast("success", "节点发现数据已刷新");
  };

  const rescanDiscovery = async () => {
    if (!rescanArmed) {
      setRescanArmed(true);
      setRefreshMessage("主动扫描会重新探测管理网络。请再次点击“确认主动扫描”执行。");
      return;
    }
    setRescanBusy(true);
    try {
      const response = await apiFetch("/api/confluent/discovery/rescan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ execute: true, confirmText: "RESCAN" })
      });
      const data = await response.json() as { success: boolean; message: string };
      if (!response.ok || !data.success) throw new Error(data.message || "主动扫描失败");
      setRefreshMessage(data.message);
      setRescanArmed(false);
      await reloadBackend();
      showToast("success", data.message);
    } catch (error) {
      const message = error instanceof Error ? error.message : "主动扫描失败";
      setRefreshMessage(message);
      showToast("error", message);
    } finally {
      setRescanBusy(false);
    }
  };

  const assignCandidate = async () => {
    if (!selectedOrFirst) return;
    if (assignForm.confirmText !== assignForm.nodeName) return;
    setAssignBusy(true);
    setCsvResult("");
    try {
      const response = await apiFetch("/api/confluent/discovery/assign", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          nodeName: assignForm.nodeName,
          groups: assignForm.groups,
          serial: selectedOrFirst.serial,
          uuid: selectedOrFirst.serial ? "" : selectedOrFirst.uuid,
          mac: selectedOrFirst.serial || selectedOrFirst.uuid ? "" : selectedOrFirst.mac,
          execute: true,
          confirmText: assignForm.confirmText
        })
      });
      const data = await response.json() as { success: boolean; message: string };
      if (!response.ok || !data.success) throw new Error(data.message || "候选绑定失败");
      showToast("success", data.message);
      closeModal();
      await reloadBackend();
    } catch (error) {
      setCsvResult(error instanceof Error ? error.message : "候选绑定失败");
    } finally {
      setAssignBusy(false);
    }
  };

  const downloadCsvTemplate = () => {
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "confluent-discovery-template.csv";
    link.click();
    URL.revokeObjectURL(url);
    setCsvResult("CSV 模板已生成。导入前请确认 MAC、IP、Profile 与节点分组准确，真实写入前必须先走 dry-run。");
  };

  const validateCsv = () => {
    const lines = csvText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const required = ["nodeName", "mac", "ip", "profile", "groups", "gateway"];
    const headers = lines[0]?.split(",").map((item) => item.trim()) ?? [];
    const missing = required.filter((field) => !headers.includes(field));
    if (lines.length < 2) {
      setCsvResult("CSV 至少需要一行表头和一行节点数据。");
      return;
    }
    if (missing.length) {
      setCsvResult(`CSV 缺少字段：${missing.join("、")}。`);
      return;
    }
    setCsvResult(`预检查通过：识别到 ${lines.length - 1} 条候选。下一步应生成 nodedefine 与 nodeattrib dry-run，不会直接写入 Confluent。`);
  };

  const assignmentPreview = selectedOrFirst
    ? [
        `nodedefine ${assignForm.nodeName || "<node>"} groups=${assignForm.groups || "everything"},everything`,
        `nodediscover assign ${selectedOrFirst.serial ? `-s ${selectedOrFirst.serial}` : selectedOrFirst.uuid ? `-u ${selectedOrFirst.uuid}` : `-e ${selectedOrFirst.mac || "<mac>"}`} -n ${assignForm.nodeName || "<node>"}`,
        `nodeattrib -b ${assignForm.nodeName || "<node>"} all`
      ].join("\n")
    : [
        "nodediscover list",
        "# 当前没有发现候选，不能生成 nodedefine/nodeattrib 写入预览。",
        "# 请先导入 CSV，或让新虚拟机从 PXE 网络启动并等待 Confluent 发现记录。"
      ].join("\n");

  const rows = candidates.map((candidate) => [
    candidate.record,
    candidate.macIp,
    candidate.source,
    candidate.method,
    <Badge key={`${candidate.id}-status`} label={candidate.status} />,
    <div className="table-actions" key={`${candidate.id}-actions`}>
      <button className="link-button" onClick={() => openModal("detail", candidate)}>详情</button>
      <button className="link-button" onClick={() => openModal("assign", candidate)}>分配</button>
    </div>
  ]);

  return (
    <div className="page-grid">
      <div className="page-toolbar compact discovery-toolbar">
        <div>
          <h2>节点发现 / 自动纳管</h2>
          <p>用于处理 nodediscover list 或 CSV 导入产生的候选设备，把 MAC/IP、OS Profile 和分组转换为 Confluent 节点定义。</p>
        </div>
        <div className="toolbar-actions">
          <button className="secondary-button" onClick={() => openModal("import")}>
            <Upload size={16} />
            导入 CSV
          </button>
          <button className="primary-button" onClick={() => openModal("assign")} aria-describedby="discovery-assign-purpose">
            <Plus size={16} />
            批量分配
          </button>
          <button className="secondary-button" onClick={() => void refreshDiscovery()} disabled={backendLoading}>
            <RefreshCw className={backendLoading ? "spin" : ""} size={16} />
            {backendLoading ? "刷新中..." : "刷新"}
          </button>
          <button className="secondary-button" onClick={() => void rescanDiscovery()} disabled={rescanBusy}>
            <Radar size={16} />
            {rescanBusy ? "扫描中..." : rescanArmed ? "确认主动扫描" : "主动扫描"}
          </button>
        </div>
      </div>

      <div className="discovery-purpose-grid">
        <button className="preflight-card" onClick={() => openModal("assign")}>
          <span>批量分配目标</span>
          <strong>{waitingForBackend ? "正在读取后端" : hasCandidates ? `${candidates.length} 条候选待处理` : "暂无候选，不能执行"}</strong>
          <p id="discovery-assign-purpose">把发现候选映射为 nodedefine 与 nodeattrib 预览，没有真实候选时不会假装提交。</p>
        </button>
        <button className="preflight-card" onClick={() => openModal("import")}>
          <span>CSV 纳管入口</span>
          <strong>模板 + 预检查</strong>
          <p>适合虚拟机测试或没有自动发现记录时，先用 CSV 生成候选，再走分配预览。</p>
        </button>
        <button className="preflight-card" onClick={() => openPage("deploy")}>
          <span>PXE 测试入口</span>
          <strong>部署向导</strong>
          <p>新建虚拟机做 PXE 安装时，先在部署页准备节点定义和 nodedeploy -n。</p>
        </button>
      </div>

      <Card title="发现候选">
        <div className="discovery-status-bar">
          <div>
            <strong>{waitingForBackend ? "正在读取 Confluent 后端" : usingBackend ? "已连接 Confluent 后端" : "Confluent 后端暂不可用"}</strong>
            <span>{waitingForBackend ? "正在通过后端代理执行 nodediscover list，请稍候。" : backendUnavailable ? backendOverview?.message ?? "后端代理不可用，无法读取真实发现候选。" : refreshMessage}</span>
          </div>
          <code>nodediscover list</code>
        </div>
        {waitingForBackend ? (
          <div className="loading-state discovery-loading">
            <RefreshCw className="spin" size={28} />
            <span>正在读取发现候选...</span>
          </div>
        ) : hasCandidates ? (
          <DataTable headers={["发现记录", "MAC / IP", "来源", "读取方式", "状态", "操作"]} rows={rows} />
        ) : (
          <EmptyState
            title={backendUnavailable ? "后端暂不可用" : "当前没有发现候选"}
            description={backendUnavailable ? "当前无法连接 Confluent 后端代理，所以不能读取 nodediscover list。请先检查服务或稍后刷新。" : "nodediscover list 当前未返回候选设备，所以批量分配不能真实执行。虚拟机 PXE 测试可以先导入 CSV，或到部署页创建虚拟机节点并准备 Profile。"}
            action={
              <div className="empty-actions">
                <button className="primary-button" onClick={() => openModal("import")}>导入 CSV</button>
                <button className="secondary-button" onClick={() => openPage("deploy")}>去 PXE 测试向导</button>
                <button className="secondary-button" onClick={() => void refreshDiscovery()} disabled={backendLoading}>
                  {backendLoading ? "刷新中..." : "重新发现"}
                </button>
              </div>
            }
          />
        )}
      </Card>

      {modal && (
        <div className="modal-layer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && closeModal()}>
          <section className="modal-card discovery-modal" role="dialog" aria-modal="true">
            <header>
              <h2>{modal === "import" ? "导入发现 CSV" : modal === "detail" ? "发现候选详情" : "批量分配候选"}</h2>
              <button className="icon-button" onClick={closeModal} aria-label="关闭弹窗"><X size={18} /></button>
            </header>
            {modal === "import" ? (
              <div className="discovery-modal-body">
                <p className="modal-copy">CSV 导入用于没有自动发现记录的虚拟机测试场景。此处只做模板下载和字段预检查，真实写入 Confluent 前必须生成 dry-run 命令并再次确认。</p>
                <label className="csv-editor">
                  CSV 内容
                  <textarea value={csvText} onChange={(event) => setCsvText(event.target.value)} rows={5} />
                </label>
                <div className="command-preview">
                  <p>预期后端执行路径</p>
                  <pre>{["# 读取 CSV 后生成预览", "nodedefine <nodeName> groups=<groups>", "nodeattrib <nodeName> net.hwaddr=<mac> net.ipv4_address=<ip> deployment.pendingprofile=<profile>"].join("\n")}</pre>
                </div>
                {csvResult && <div className={csvResult.includes("通过") || csvResult.includes("已生成") ? "inline-hint" : "inline-error"}>{csvResult}</div>}
                <div className="form-actions">
                  <button className="secondary-button" onClick={downloadCsvTemplate}>
                    <Download size={16} />
                    下载模板
                  </button>
                  <button className="secondary-button" onClick={closeModal}>取消</button>
                  <button className="primary-button" onClick={validateCsv}>预检查 CSV</button>
                </div>
              </div>
            ) : modal === "detail" && selectedOrFirst ? (
              <div className="discovery-modal-body">
                <div className="node-modal-grid">
                  <Metric label="发现记录" value={selectedOrFirst.record} />
                  <Metric label="MAC / IP" value={selectedOrFirst.macIp} />
                  <Metric label="读取方式" value={selectedOrFirst.method} />
                  <Metric label="状态" value={selectedOrFirst.status} />
                </div>
                <div className="command-preview">
                  <p>来源命令</p>
                  <pre>{["nodediscover list", "", selectedOrFirst.raw].join("\n")}</pre>
                </div>
                <div className="form-actions">
                  <button className="secondary-button" onClick={closeModal}>关闭</button>
                  <button className="primary-button" onClick={() => openModal("assign", selectedOrFirst)}>分配该候选</button>
                </div>
              </div>
            ) : (
              <div className="discovery-modal-body">
                {!hasCandidates && (
                  <div className="inline-error">
                    当前没有发现候选，不能批量分配。这样处理是为了避免在没有 MAC/IP/Profile 映射时创建错误节点。
                  </div>
                )}
                <div className="discovery-assignment-summary">
                  <Metric label="候选数量" value={String(candidates.length)} tone={hasCandidates ? "info" : "warning"} />
                  <Metric label="后端来源" value={usingBackend ? "Confluent CLI" : "后端未连接"} />
                  <Metric label="写入策略" value="输入节点名确认后执行" />
                </div>
                {hasCandidates && selectedOrFirst && <div className="modal-form">
                  <label>
                    节点名称
                    <input value={assignForm.nodeName} onChange={(event) => setAssignForm({ ...assignForm, nodeName: event.target.value, confirmText: "" })} placeholder="node01" disabled={assignBusy} />
                  </label>
                  <label>
                    节点分组
                    <input value={assignForm.groups} onChange={(event) => setAssignForm({ ...assignForm, groups: event.target.value })} placeholder="compute,test" disabled={assignBusy} />
                  </label>
                  <label>
                    输入节点名确认
                    <input value={assignForm.confirmText} onChange={(event) => setAssignForm({ ...assignForm, confirmText: event.target.value })} placeholder={assignForm.nodeName || "先填写节点名"} disabled={assignBusy} />
                  </label>
                </div>}
                <div className="command-preview">
                  <p>{hasCandidates ? "分配命令预览" : "无法分配时的诊断命令"}</p>
                  <pre>{assignmentPreview}</pre>
                </div>
                <div className="form-actions">
                  <button className="secondary-button" onClick={closeModal}>关闭</button>
                  <button className="secondary-button" onClick={() => openModal("import")}>导入 CSV</button>
                  {hasCandidates ? (
                    <button className="primary-button" onClick={() => void assignCandidate()} disabled={assignBusy || !assignForm.nodeName || assignForm.confirmText !== assignForm.nodeName}>{assignBusy ? "绑定中..." : "确认绑定候选"}</button>
                  ) : (
                    <button className="primary-button" onClick={() => openPage("deploy")}>去 PXE 测试向导</button>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function getDiscoveryCandidates(backendOverview: BackendOverview | null): DiscoveryCandidate[] {
  if (backendOverview?.available) {
    return backendOverview.discovery.rows.map((row, index) => {
      const [node = "", model = "", serial = "", uuid = "", mac = "", type = "", addresses = ""] = row.split("|").map((item) => item.trim());
      return {
        id: `backend-${index}`,
        record: node || serial || uuid || mac || "未命名候选",
        macIp: [mac, addresses].filter(Boolean).join(" / ") || "未报告 MAC/IP",
        source: model || type || "Confluent",
        method: type || "nodediscover list",
        status: node ? "已绑定" : "待确认",
        raw: row,
        serial,
        uuid,
        mac
      };
    });
  }
  return [];
}

function AuditPage({ showToast }: PageProps) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadEvents = async () => {
    setLoading(true);
    setError("");
    try {
      const response = await apiFetch("/api/confluent/audit", { cache: "no-store" });
      const data = await response.json() as { success: boolean; events?: AuditEvent[]; message?: string };
      if (!response.ok || !data.success) throw new Error(data.message || "审计日志读取失败");
      setEvents(data.events ?? []);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "审计日志读取失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void loadEvents(); }, []);

  const exportEvents = () => {
    if (!events.length) {
      showToast("info", "当前没有可导出的审计记录");
      return;
    }
    const quote = (value: string | undefined) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const lines = [
      ["时间", "用户", "角色", "操作", "对象", "结果", "来源 IP", "请求 ID"].map(quote).join(","),
      ...events.map((event) => [event.timestamp, event.actor, event.role, event.action, event.target, event.result, event.sourceIp, event.requestId].map(quote).join(","))
    ];
    const blob = new Blob([`\ufeff${lines.join("\n")}\n`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `confluent-ui-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    showToast("success", `已导出 ${events.length} 条审计记录`);
  };

  const rows = events.map((event) => [
    formatAuditTime(event.timestamp),
    event.actor || "未知用户",
    event.action,
    event.target || "-",
    <Badge key={`${event.requestId}-result`} label={event.result === "success" ? "成功" : event.result === "failed" ? "失败" : event.result} />,
    event.sourceIp || "-",
    event.requestId || "-"
  ]);

  return (
    <div className="page-grid">
      <div className="page-toolbar compact">
        <div>
          <h2>操作审计</h2>
          <p>记录登录、部署、发现绑定和属性变更等受控操作；敏感字段在后端写入前已脱敏。</p>
        </div>
        <div className="toolbar-actions">
          <button className="secondary-button" onClick={() => void loadEvents()} disabled={loading}><RefreshCw size={16} className={loading ? "spin" : ""} />{loading ? "读取中..." : "刷新"}</button>
          <button className="primary-button" onClick={exportEvents} disabled={loading || !events.length}><Download size={16} />导出 CSV</button>
        </div>
      </div>
      {error && <div className="inline-error">{error}</div>}
      {loading ? <LoadingState /> : rows.length ? (
        <Card title={`审计记录（${rows.length}）`}><DataTable headers={["时间", "用户", "操作", "对象", "结果", "来源 IP", "请求 ID"]} rows={rows} /></Card>
      ) : (
        <EmptyState title="暂无审计记录" description="执行登录或受控写操作后，记录会追加到服务器审计文件。" action={<button className="secondary-button" onClick={() => void loadEvents()}>重新读取</button>} />
      )}
    </div>
  );
}

function GenericManagementPage({ activePage, busyAction, backendOverview, openPage, showToast }: PageProps) {
  const [actionModal, setActionModal] = useState<{ kind: "detail" | "delete" | "toolbar"; action: string; row?: ReactNode[] } | null>(null);
  const [statusMessage, setStatusMessage] = useState("尚未执行本页操作。");
  const config = { actions: ["刷新状态", "查看后端对应"] };
  const moduleSpec = getGenericModuleSpec(activePage);

  const openActionModal = (kind: "detail" | "delete" | "toolbar", action: string, row?: ReactNode[]) => {
    setActionModal({ kind, action, row });
    if (action.includes("刷新")) {
      const time = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date());
      setStatusMessage(`${pageTitles[activePage]} 已在前端刷新状态：${time}。真实后端能力：${moduleSpec.command}`);
      showToast("success", `${pageTitles[activePage]} 状态已刷新`);
    }
  };

  return (
    <div className="page-grid">
      <div className="page-toolbar compact">
        <div>
          <h2>{pageTitles[activePage]}</h2>
          <p>{moduleSpec.description}</p>
        </div>
        <div className="toolbar-actions">
          {config.actions.map((action) => (
            <button className="secondary-button" key={action} onClick={() => openActionModal("toolbar", action)} disabled={busyAction === action}>
              {action.includes("刷新") ? <RefreshCw size={16} /> : <Eye size={16} />}
              {busyAction === action ? "处理中..." : action}
            </button>
          ))}
        </div>
      </div>
      <div className="inline-hint">
        {statusMessage}
      </div>
      <EmptyState
        title={`${pageTitles[activePage]}尚未接入可执行后端`}
        description={`${moduleSpec.command} 尚未形成受认证、可回滚的专用 API，因此本页不会展示虚构记录或提供无保护写操作。`}
        action={<button className="secondary-button" onClick={() => openActionModal("toolbar", "查看后端对应")}>查看接入说明</button>}
      />
      {actionModal && (
        <GenericActionModal
          pageId={activePage}
          title={pageTitles[activePage]}
          spec={moduleSpec}
          modal={actionModal}
          onClose={() => setActionModal(null)}
          onOpenPage={openPage}
        />
      )}
    </div>
  );
}

function getGenericModuleSpec(pageId: string) {
  const specs: Record<string, { description: string; command: string; api: string; writePolicy: string; nextPage?: string }> = {
    network: {
      description: "网络管理用于查看 PXE、网关、DNS、VLAN 等配置意图。当前先做只读说明和配置预览，避免误改节点网络。",
      command: "nodeattrib <node> net.* / nodegroupattrib <group> net.*",
      api: "/api/confluent/nodes",
      writePolicy: "网络写入需要节点范围、维护窗口和回滚计划。"
    },
    storage: {
      description: "存储管理用于描述 Lustre/本地盘/挂载策略等部署意图。当前环境先展示配置预览，不执行格式化或挂载变更。",
      command: "nodeattrib <node> storage.*",
      api: "/api/confluent/nodes",
      writePolicy: "存储变更可能破坏数据，必须通过专用任务和审批。"
    },
    users: {
      description: "用户权限用于管理控制台访问角色。当前没有接入认证后端写接口，所有修改操作都会被拦截并说明原因。",
      command: "Confluent RBAC / 控制台认证配置",
      api: "/api/confluent/health",
      writePolicy: "用户权限写入必须接入真实身份源和审计。"
    },
    audit: {
      description: "操作审计用于查看和导出管理动作。导出会生成前端预览，真实日志归档需要后端审计存储。",
      command: "journalctl / Confluent audit log",
      api: "/api/confluent/command-map",
      writePolicy: "审计日志只允许追加和导出，不允许从页面删除。"
    },
    console: {
      description: "控制台管理用于说明 nodeconsole 远程控制台入口。当前仅做入口预览，未接入真实串口/WebSocket。",
      command: "nodeconsole <node>",
      api: "/api/confluent/nodes",
      writePolicy: "控制台连接需要会话鉴权、审计和超时回收。"
    },
    backup: {
      description: "备份恢复用于规划 confluent 数据库备份。当前允许生成备份命令预览，恢复操作默认禁用。",
      command: "confluentdbutil dump / restore",
      api: "/api/confluent/version",
      writePolicy: "restore 属于高风险操作，必须离线确认和备份校验。"
    },
    ha: {
      description: "Collective / HA 用于查看高可用设计状态。当前只展示检查项，写入需真实 collective 配置。",
      command: "confluent collective / database HA checks",
      api: "/api/confluent/version",
      writePolicy: "HA 配置变更必须逐节点滚动执行。"
    },
    events: {
      description: "事件告警用于规划传感器、部署和电源事件。当前只做规则预览，不直接发送告警。",
      command: "nodehealth / nodesensors / event pipeline",
      api: "/api/confluent/health",
      writePolicy: "告警规则写入需要通知渠道和去重策略。"
    },
    activity: {
      description: "运行视图用于查看部署、电源和健康任务活动。当前以只读任务视图为主。",
      command: "nodedeploy status / nodepower status / nodehealth",
      api: "/api/confluent/overview",
      writePolicy: "运行中任务取消需要专用后端接口和审计。"
    },
    secrets: {
      description: "凭据管理用于说明 secret.* 属性和敏感数据策略。当前不展示明文，不允许页面直接删除或导出密钥。",
      command: "nodeattrib <node> secret.*",
      api: "/api/confluent/nodes",
      writePolicy: "凭据写入必须通过安全输入和审计，前端不保存明文。"
    }
  };
  return specs[pageId] ?? {
    description: "该模块当前提供受控管理预览。所有按钮都会打开明确的操作结果，不再静默或只显示 toast。",
    command: "待接入 Confluent 命令",
    api: "/api/confluent/overview",
    writePolicy: "写操作需要后端接口、权限和审计。"
  };
}

function GenericActionModal({
  pageId,
  title,
  spec,
  modal,
  onClose,
  onOpenPage
}: {
  pageId: string;
  title: string;
  spec: { description: string; command: string; api: string; writePolicy: string; nextPage?: string };
  modal: { kind: "detail" | "delete" | "toolbar"; action: string; row?: ReactNode[] };
  onClose: () => void;
  onOpenPage: (page: string) => void;
}) {
  const rowLabel = modal.row?.find((cell) => typeof cell === "string") ?? title;
  const isDelete = modal.kind === "delete";
  const isToolbar = modal.kind === "toolbar";
  const commandPreview = isDelete
    ? [spec.command, "# 删除/取消类操作需要专用后端接口、权限校验和审计；当前已拦截。"].join("\n")
    : isToolbar
      ? [
          `# ${modal.action} 操作预览`,
          spec.command,
          `GET ${spec.api}`,
          "# 当前只生成预览或刷新状态，不执行危险写操作。"
        ].join("\n")
      : [
          `# 查看 ${rowLabel} 详情`,
          spec.command,
          `GET ${spec.api}`
        ].join("\n");

  return (
    <div className="modal-layer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section className="modal-card generic-action-modal" role="dialog" aria-modal="true">
        <header>
          <h2>{isDelete ? "危险操作已拦截" : isToolbar ? `${modal.action}预览` : `${rowLabel} 详情`}</h2>
          <button className="icon-button" onClick={onClose} aria-label="关闭弹窗"><X size={18} /></button>
        </header>
        <div className="generic-action-body">
          <div className={isDelete ? "inline-error" : "inline-hint"}>
            {isDelete ? spec.writePolicy : spec.description}
          </div>
          <div className="node-modal-grid">
            <Metric label="模块" value={title} />
            <Metric label="对象" value={String(rowLabel)} />
            <Metric label="动作" value={modal.action} />
            <Metric label="执行策略" value={isDelete ? "已拦截" : "预览/只读"} tone={isDelete ? "warning" : "info"} />
          </div>
          <div className="command-preview">
            <p>后端命令 / API 对应关系</p>
            <pre>{commandPreview}</pre>
          </div>
          <div className="form-actions">
            <button className="secondary-button" onClick={onClose}>关闭</button>
            {pageId !== "api" && (
              <button className="primary-button" onClick={() => { onClose(); onOpenPage("api"); }}>去 API Explorer 验证</button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

function Toolbar({
  query,
  setQuery,
  statusFilter,
  setStatusFilter,
  roleFilter,
  setRoleFilter,
  onAdd,
  onImport,
  onEmptyToggle,
  emptyActive
}: {
  query: string;
  setQuery: (value: string) => void;
  statusFilter: string;
  setStatusFilter: (value: string) => void;
  roleFilter: string;
  setRoleFilter: (value: string) => void;
  onAdd: () => void;
  onImport: () => void;
  onEmptyToggle: () => void;
  emptyActive: boolean;
}) {
  return (
    <div className="page-toolbar">
      <div className="filter-field">
        <Search size={16} />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索节点名称、IP、角色、Profile" />
      </div>
      <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="节点状态筛选">
        {["全部", "在线", "离线", "警告", "部署中"].map((item) => <option key={item}>{item}</option>)}
      </select>
      <select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)} aria-label="节点角色筛选">
        {["全部", "GPU", "Compute", "Storage", "Login", "Management"].map((item) => <option key={item}>{item}</option>)}
      </select>
      <button className="secondary-button" onClick={onEmptyToggle}>
        <Filter size={16} />
        清除筛选
      </button>
      <button className="secondary-button" onClick={onImport}>
        <Upload size={16} />
        导入节点
      </button>
      <button className="primary-button" onClick={onAdd}>
        <Plus size={16} />
        添加节点
      </button>
    </div>
  );
}

function NodeDetailCard({ node, openPage }: { node: NodeRecord; openPage: PageProps["openPage"] }) {
  const actions = [
    { label: "电源操作", page: "power", style: "secondary-button" },
    { label: "部署准备", page: "deploy", style: "primary-button" },
    { label: "重启审批", page: "power", style: "secondary-button" }
  ];
  return (
    <Card title="节点详情" action={<Badge label={node.status} />}>
      <div className="node-summary">
        <div>
          <Server size={42} />
          <h3>{node.name}</h3>
          <p>{node.role} · {node.location}</p>
        </div>
        <div className="button-row">
          {actions.map((action) => (
            <button className={action.style} key={action.label} onClick={() => openPage(action.page)}>
              {action.label}
            </button>
          ))}
        </div>
      </div>
      <div className="detail-grid">
        <Metric label="IP 地址" value={node.ip} />
        <Metric label="BMC 地址" value={node.bmc} />
        <Metric label="OS Profile" value={node.profile} />
        <Metric label="健康状态" value={node.status === "警告" ? "需关注" : "正常"} tone={node.status === "警告" ? "warning" : "success"} />
      </div>
      <div className="inline-hint">当前节点详情来自 Confluent 资产与电源状态。CPU、内存、GPU 和网络利用率需接入真实遥测数据源后展示。</div>
    </Card>
  );
}

function Card({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const [selected, setSelected] = useState(false);
  const triggerFeedback = () => {
    setSelected(true);
    window.setTimeout(() => setSelected(false), 1200);
  };
  const handleCardClick = (event: MouseEvent<HTMLElement>) => {
    if (isNestedInteractive(event.target)) return;
    triggerFeedback();
  };
  const handleCardKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (isNestedInteractive(event.target)) return;
    event.preventDefault();
    triggerFeedback();
  };

  return (
    <article className={`card interactive-card ${selected ? "is-selected" : ""}`} tabIndex={0} onClick={handleCardClick} onKeyDown={handleCardKeyDown} aria-label={`${title}卡片，点击查看交互反馈`}>
      <header className="card-head">
        <h2>{title}</h2>
        {action}
      </header>
      {children}
      <span className="card-feedback" aria-live="polite">{selected ? `${title}已选中` : ""}</span>
    </article>
  );
}

function DataTable({ headers, rows }: { headers: string[]; rows: ReactNode[][] }) {
  const [pageHint, setPageHint] = useState("第 1 页 / 共 1 页");
  const showPageHint = (message: string) => {
    setPageHint(message);
    window.setTimeout(() => setPageHint("第 1 页 / 共 1 页"), 1400);
  };
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>{headers.map((header) => <th key={header}>{header}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="pagination">
        <button className="icon-button" aria-label="上一页" onClick={() => showPageHint("已经是第一页")}><ChevronLeft size={16} /></button>
        <span aria-live="polite">{pageHint}</span>
        <button className="icon-button" aria-label="下一页" onClick={() => showPageHint("已经是最后一页")}><ChevronRight size={16} /></button>
      </div>
    </div>
  );
}

function isNestedInteractive(target: EventTarget) {
  return target instanceof HTMLElement && Boolean(target.closest("button, a, input, select, textarea, pre, code, [data-card-ignore]"));
}

function Badge({ label }: { label: string }) {
  const tone = toneByStatus[label] ?? "neutral";
  return <span className={`badge ${tone}`}>{label}</span>;
}

function Metric({ label, value, tone = "info" }: { label: string; value: string; tone?: string }) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong className={`text-${tone}`}>{value}</strong>
    </div>
  );
}

function Progress({ label, value }: { label: string; value: number }) {
  return (
    <div className="progress-line">
      <div>
        <span>{label}</span>
        <b>{value}%</b>
      </div>
      <i><em style={{ width: `${value}%` }} /></i>
    </div>
  );
}

function buildDistribution(items: string[], preferredOrder: string[] = []) {
  const counts = new Map<string, number>();
  items.forEach((item) => counts.set(item, (counts.get(item) ?? 0) + 1));
  const labels = [...preferredOrder.filter((label) => counts.has(label)), ...[...counts.keys()].filter((label) => !preferredOrder.includes(label))].slice(0, 5);
  if (!labels.length) return { labels: ["暂无数据"], values: [0] };
  const total = items.length || 1;
  return { labels, values: labels.map((label) => Math.round(((counts.get(label) ?? 0) / total) * 100)) };
}

function formatAuditTime(value: string) {
  if (!value) return "未知时间";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(date);
}

function ChartCard({ title, labels, values }: { title: string; labels: string[]; values: number[] }) {
  const colors = ["#1677ff", "#16a34a", "#f59e0b", "#ef4444", "#7c3aed"];
  let offset = 0;
  const stops = values.map((value, index) => {
    const start = offset;
    offset += value;
    return `${colors[index % colors.length]} ${start}% ${offset}%`;
  });
  if (offset < 100) stops.push(`#e5e7eb ${offset}% 100%`);
  return (
    <Card title={title}>
      <div className="donut-card">
        <div className="donut" style={{ background: `conic-gradient(${stops.join(", ")})` }}>
          <span>{values[0]}%</span>
        </div>
        <div className="chart-legend">
          {labels.map((label, index) => (
            <span key={label}><i style={{ background: colors[index % colors.length] }} />{label} {values[index]}%</span>
          ))}
        </div>
      </div>
    </Card>
  );
}

function AuditTimeline({ events, error }: { events: AuditEvent[]; error: string }) {
  if (error) return <div className="inline-error">{error}</div>;
  if (!events.length) return <div className="inline-hint">暂无审计事件。登录或执行受控操作后会在这里显示。</div>;
  return (
    <div className="timeline">
      {events.map((event) => (
        <div key={event.requestId || `${event.timestamp}-${event.action}`}>
          <i />
          <span>{event.action}{event.target ? `：${event.target}` : ""}（{event.result === "success" ? "成功" : "失败"}）</span>
          <em>{formatAuditTime(event.timestamp)}</em>
        </div>
      ))}
    </div>
  );
}

function EmptyState({ title, description, action }: { title: string; description: string; action: ReactNode }) {
  return (
    <div className="empty-state">
      <FileJson2 size={52} />
      <h2>{title}</h2>
      <p>{description}</p>
      {action}
    </div>
  );
}

function LoadingState() {
  return (
    <div className="loading-state">
      <RefreshCw className="spin" size={28} />
      <span>正在加载页面数据...</span>
    </div>
  );
}

function ModalHost({
  modal,
  busyAction,
  close,
  runAction,
  openPage,
  selectedNode,
  onSignOut,
  showToast
}: {
  modal: ModalKind;
  busyAction: string;
  close: () => void;
  runAction: PageProps["runAction"];
  openPage: PageProps["openPage"];
  selectedNode: NodeRecord;
  onSignOut: () => void;
  showToast: PageProps["showToast"];
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  if (!modal) return null;

  const submitNode = () => {
    if (name.trim().length < 3) {
      setError("节点名称至少需要 3 个字符");
      return;
    }
    setError("");
    close();
    openPage("deploy");
    showToast("info", "添加节点需要 MAC、IP、Profile 和分组信息，已进入 PXE 测试向导。");
  };
  const openNodePage = (page: string, message: string) => {
    close();
    openPage(page);
    showToast("info", message);
  };
  const copyNodeName = async () => {
    try {
      await navigator.clipboard?.writeText(selectedNode.name);
      showToast("success", "节点名称已复制");
    } catch {
      showToast("error", "复制失败，请手动复制节点名称");
    }
  };

  return (
    <div className="modal-layer" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <section className="modal-card" role="dialog" aria-modal="true">
        <header>
          <h2>{modalTitle(modal)}</h2>
          <button className="icon-button" onClick={close} aria-label="关闭弹窗"><X size={18} /></button>
        </header>
        {modal === "nodeDetail" ? (
          <div className="node-modal">
            <div className="node-modal-hero">
              <Server size={34} />
              <div>
                <h3>{selectedNode.name}</h3>
                <p>{selectedNode.role} · {selectedNode.location}</p>
              </div>
              <Badge label={selectedNode.status} />
            </div>
            <div className="node-modal-grid">
              <Metric label="IP 地址" value={selectedNode.ip} />
              <Metric label="BMC 地址" value={selectedNode.bmc} />
              <Metric label="OS Profile" value={selectedNode.profile} />
              <Metric label="节点型号" value={selectedNode.model} />
            </div>
            <div className="inline-hint">
              该节点来自 Confluent CLI 读取结果。虚拟机或未配置 BMC 时，电源和健康状态可能显示为警告或不可达。
            </div>
            <div className="form-actions">
              <button className="secondary-button" onClick={copyNodeName}>复制节点名</button>
              <button className="secondary-button" onClick={() => openNodePage("attributes", `${selectedNode.name} 属性页已打开`)}>查看属性</button>
              <button className="secondary-button" onClick={() => openNodePage("deploy", `${selectedNode.name} 部署页已打开`)}>部署准备</button>
            <button className="primary-button" onClick={close}>关闭</button>
            </div>
          </div>
        ) : modal === "nodeActions" ? (
          <div className="node-modal">
            <div className="node-modal-hero">
              <Server size={34} />
              <div>
                <h3>{selectedNode.name}</h3>
                <p>选择要对该节点执行的管理动作</p>
              </div>
              <Badge label={selectedNode.status} />
            </div>
            <div className="node-action-grid">
              <button onClick={() => openNodePage("attributes", `${selectedNode.name} 属性管理已打开`)}>
                <Settings size={18} />
                <strong>属性管理</strong>
                <span>查看 nodeattrib / 继承来源</span>
              </button>
              <button onClick={() => openNodePage("deploy", `${selectedNode.name} 部署准备已打开`)}>
                <Upload size={18} />
                <strong>部署准备</strong>
                <span>检查 Profile 与 PXE 参数</span>
              </button>
              <button onClick={() => openNodePage("power", `${selectedNode.name} 电源页已打开`)}>
                <Power size={18} />
                <strong>电源状态</strong>
                <span>虚拟机环境可能不可用</span>
              </button>
              <button onClick={() => openNodePage("health", `${selectedNode.name} 健康页已打开`)}>
                <RefreshCw size={18} />
                <strong>健康诊断</strong>
                <span>查看 BMC 超时和传感器状态</span>
              </button>
              <button onClick={() => openNodePage("api", `${selectedNode.name} API Explorer 已打开`)}>
                <Database size={18} />
                <strong>API 查询</strong>
                <span>通过只读代理查看返回结果</span>
              </button>
              <button onClick={() => openNodePage("audit", `${selectedNode.name} 审计入口已打开`)}>
                <FileJson2 size={18} />
                <strong>审计记录</strong>
                <span>记录本次节点操作入口</span>
              </button>
            </div>
            <div className="form-actions">
              <button className="secondary-button" onClick={close}>取消</button>
              <button className="primary-button" onClick={() => openNodePage("deploy", `${selectedNode.name} 部署向导已打开`)}>进入部署向导</button>
            </div>
          </div>
        ) : modal === "confirm" ? (
          <>
            <p className="modal-copy">请确认是否执行该操作。危险或退出类操作会在真实接入后写入审计日志。</p>
            <div className="form-actions">
              <button className="secondary-button" onClick={close}>取消</button>
              <button className="danger-button" onClick={onSignOut}>确认退出</button>
            </div>
          </>
        ) : modal === "addNode" ? (
          <div className="modal-form">
            <label>
              节点名称
              <input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如 gpu-node-003" disabled={busyAction === "modal-submit"} />
            </label>
            <label>
              资源组
              <select disabled={busyAction === "modal-submit"}>
                <option>gpu-nodes</option>
                <option>compute-nodes</option>
                <option>storage-nodes</option>
              </select>
            </label>
            {error && <div className="inline-error">{error}</div>}
            <div className="form-actions">
              <button className="secondary-button" onClick={close}>取消</button>
              <button className="primary-button" onClick={submitNode} disabled={busyAction === "modal-submit"}>
                进入 PXE 向导
              </button>
            </div>
          </div>
        ) : modal === "import" ? (
          <>
            <p className="modal-copy">节点导入需要 CSV 字段预检查，再生成 nodedefine / nodeattrib dry-run。请进入“节点发现”页面使用 CSV 导入入口。</p>
            <div className="command-preview">
              <p>后端对接路径</p>
              <pre>{["GET /api/confluent/discovery", "nodedefine <nodeName> groups=<groups>", "nodeattrib <nodeName> net.hwaddr=<mac> net.ipv4_address=<ip> deployment.pendingprofile=<profile>"].join("\n")}</pre>
            </div>
            <div className="form-actions">
              <button className="secondary-button" onClick={close}>取消</button>
              <button className="primary-button" onClick={() => openNodePage("discovery", "已进入节点发现 CSV 导入入口")}>进入节点发现</button>
            </div>
          </>
        ) : modal === "deploy" ? (
          <>
            <p className="modal-copy">部署任务必须经过 Profile、MAC/IP、节点名和确认文本校验。请进入“部署管理”页面使用 PXE 测试向导，那里会调用真实后端接口。</p>
            <div className="command-preview">
              <p>后端对接路径</p>
              <pre>{["GET /api/confluent/pxe/preflight", "POST /api/confluent/pxe/validate-node", "POST /api/confluent/pxe/define-node", "POST /api/confluent/pxe/prepare-deploy"].join("\n")}</pre>
            </div>
            <div className="form-actions">
              <button className="secondary-button" onClick={close}>取消</button>
              <button className="primary-button" onClick={() => openNodePage("deploy", "已进入部署管理 PXE 向导")}>进入部署向导</button>
            </div>
          </>
        ) : modal === "api" ? (
          <>
            <p className="modal-copy">API 调试请进入 API Explorer。当前仅开放只读代理接口，写操作需要后端权限、确认和审计。</p>
            <div className="form-actions">
              <button className="secondary-button" onClick={close}>取消</button>
              <button className="primary-button" onClick={() => openNodePage("api", "已进入 API Explorer")}>进入 API Explorer</button>
            </div>
          </>
        ) : (
          <>
            <p className="modal-copy">该操作尚未接入专用后端接口，当前只允许关闭或跳转到 API Explorer 查看已开放的只读接口。</p>
            <div className="form-actions">
              <button className="secondary-button" onClick={() => { showToast("info", "已取消操作"); close(); }}>取消</button>
              <button className="primary-button" onClick={() => openNodePage("api", "已进入 API Explorer")}>查看可用 API</button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function modalTitle(modal: ModalKind) {
  if (modal === "addNode") return "添加节点";
  if (modal === "deploy") return "新建部署任务";
  if (modal === "api") return "保存 API 请求";
  if (modal === "import") return "导入 / 上传";
  if (modal === "nodeDetail") return "节点详情";
  if (modal === "nodeActions") return "节点操作";
  return "操作确认";
}

function ToastMessage({ toast, onClose }: { toast: Toast; onClose: () => void }) {
  const Icon = toast.tone === "success" ? CheckCircle2 : toast.tone === "error" ? AlertCircle : Eye;
  return (
    <button className={`toast ${toast.tone}`} onClick={onClose}>
      <Icon size={18} />
      {toast.text}
    </button>
  );
}

export default App;
