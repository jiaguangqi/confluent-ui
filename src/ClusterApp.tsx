import {
  IconBell, IconBox, IconChevronDown, IconChevronRight, IconHelpCircle as IconCircleHelp, IconCloudComputing,
  IconLayoutDashboard, IconLogout, IconMenu2, IconPackages, IconPhoto, IconSearch,
  IconServer, IconSettings, IconTerminal2, IconUsersGroup
} from "@tabler/icons-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { PageKey } from "./platform/pages";
import { Button, Field, Loading, Modal, Toasts, type ToastItem } from "./platform/ui";
import { getV2Session, loginV2, logoutV2 } from "./v2/api";
import type { V2Session } from "./v2/types";

const loadDashboardPage = () => import("./v2/DashboardPage");
const loadResourcePage = () => import("./v2/ResourcePage");
const loadServicesPage = () => import("./v2/ServicesPage");
const loadSourcesPage = () => import("./v2/SourcesPage");
const loadPlatformPages = () => import("./platform/pages");
const DashboardPage = lazy(() => loadDashboardPage().then((module) => ({ default: module.DashboardPage })));
const ResourcePage = lazy(() => loadResourcePage().then((module) => ({ default: module.ResourcePage })));
const ServicesPage = lazy(() => loadServicesPage().then((module) => ({ default: module.ServicesPage })));
const SourcesPage = lazy(() => loadSourcesPage().then((module) => ({ default: module.SourcesPage })));
const DeploymentPage = lazy(() => loadPlatformPages().then((module) => ({ default: module.DeploymentPage })));
const AutomationPage = lazy(() => loadPlatformPages().then((module) => ({ default: module.AutomationPage })));
const OperationsPage = lazy(() => loadPlatformPages().then((module) => ({ default: module.OperationsPage })));

type AppPage = "dashboard" | "resources" | "templates" | "sources" | "services" | "operations";
const pagePaths: Record<AppPage, string> = {
  dashboard: "/",
  resources: "/resources",
  templates: "/templates",
  sources: "/sources",
  services: "/services",
  operations: "/operations"
};
const pathPages = new Map(Object.entries(pagePaths).map(([page, path]) => [path, page as AppPage]));

function pageFromPath(pathname: string): AppPage {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (normalized === "/deployment") return "resources";
  return pathPages.get(normalized) || "dashboard";
}

type UiPermission = "dashboard.read" | "resources.read" | "operations.read" | "catalog.read" | "repositories.read" | "services.read";
const pagePermissions: Record<AppPage, UiPermission> = {
  dashboard: "dashboard.read",
  resources: "resources.read",
  templates: "catalog.read",
  sources: "repositories.read",
  services: "services.read",
  operations: "operations.read"
};
const nav: Array<{ key: AppPage; label: string; icon: typeof IconServer; permission: UiPermission }> = [
  { key: "dashboard", label: "集群总览", icon: IconLayoutDashboard, permission: "dashboard.read" },
  { key: "resources", label: "资源管理", icon: IconServer, permission: "resources.read" },
  { key: "templates", label: "模板仓库", icon: IconBox, permission: "catalog.read" },
  { key: "sources", label: "软件源", icon: IconPackages, permission: "repositories.read" },
  { key: "services", label: "服务配置", icon: IconSettings, permission: "services.read" }
];

function hasPermission(session: V2Session | null, permission: UiPermission) {
  return Boolean(session?.permissions?.includes("*") || session?.permissions?.includes(permission));
}

function LoginScreen({ onLogin }: { onLogin: (session: V2Session) => void }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setLoading(true); setError("");
    const form = new FormData(event.currentTarget);
    try { onLogin(await loginV2(String(form.get("account") || ""), String(form.get("password") || ""))); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "登录失败"); }
    finally { setLoading(false); }
  }
  return (
    <main className="v2-login">
      <section className="v2-login__panel">
        <div className="v2-login__brand">
          <span><IconCloudComputing size={27} /></span>
          <div><strong>HPC 集群管理</strong><small>基于 Confluent</small></div>
        </div>
        <h1>登录集群管理平台</h1>
        <p>管理裸金属节点、PXE 系统部署、安装模板、脚本策略和局域网软件源。</p>
        <form aria-label="管理员登录" onSubmit={submit}>
          <Field label="管理员账号">
            <input name="account" autoComplete="username" defaultValue="admin" required autoFocus />
          </Field>
          <Field label="密码" error={error}>
            <input name="password" type="password" autoComplete="current-password" required />
          </Field>
          <Button variant="primary" type="submit" loading={loading}>登录</Button>
        </form>
        <small>Confluent、BMC 和 root 凭据只在服务端使用，不会发送到浏览器。</small>
      </section>
      <aside className="v2-login__visual">
        <img
          src="/visual/hpc-cluster-login-hero.webp"
          alt="HPC 集群机柜、超算和智算网络拓扑"
          decoding="async"
          fetchPriority="high"
        />
      </aside>
    </main>
  );
}

export default function ClusterApp() {
  const [session, setSession] = useState<V2Session | null>(null);
  const [page, setPage] = useState<AppPage>(() => pageFromPath(window.location.pathname));
  const [mobileNav, setMobileNav] = useState(false);
  const [search, setSearch] = useState("");
  const [resourceSearch, setResourceSearch] = useState("");
  const [helpOpen, setHelpOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [templateMode, setTemplateMode] = useState<"install" | "scripts">("install");
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const searchInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { getV2Session().then(setSession).catch(() => setSession({ authenticated: false })); }, []);
  useEffect(() => {
    if (!session?.authenticated) return;
    const timer = window.setTimeout(() => {
      void loadServicesPage();
      void loadPlatformPages();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [session?.authenticated]);
  useEffect(() => {
    const currentPage = pageFromPath(window.location.pathname);
    const canonicalPath = pagePaths[currentPage];
    if (window.location.pathname !== canonicalPath) window.history.replaceState({ page: currentPage }, "", canonicalPath);
    const restorePage = () => { setPage(pageFromPath(window.location.pathname)); setMobileNav(false); };
    window.addEventListener("popstate", restorePage);
    return () => window.removeEventListener("popstate", restorePage);
  }, []);
  useEffect(() => {
    function focusGlobalSearch(event: KeyboardEvent) {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName || "")) return;
      event.preventDefault();
      searchInputRef.current?.focus();
    }
    window.addEventListener("keydown", focusGlobalSearch);
    return () => window.removeEventListener("keydown", focusGlobalSearch);
  }, []);
  const notify = useCallback((tone: ToastItem["tone"], message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((items) => [...items, { id, tone, message }].slice(-4));
    window.setTimeout(() => setToasts((items) => items.filter((item) => item.id !== id)), 4500);
  }, []);
  const go = useCallback((target: string) => {
    const allowed: AppPage[] = ["dashboard", "resources", "templates", "sources", "services", "operations"];
    const requested = target === "deployment" ? "resources" : allowed.includes(target as AppPage) ? target as AppPage : "dashboard";
    const fallback = nav.find((item) => hasPermission(session,item.permission))?.key || "dashboard";
    const nextPage = hasPermission(session,pagePermissions[requested]) ? requested : fallback;
    setPage(nextPage);
    if (window.location.pathname !== pagePaths[nextPage]) window.history.pushState({ page: nextPage }, "", pagePaths[nextPage]);
    setMobileNav(false);
  }, [session]);
  useEffect(() => {
    if (!session?.authenticated || hasPermission(session,pagePermissions[page])) return;
    go(page);
  }, [go,page,session]);
  const goLegacy = useCallback((target: PageKey) => {
    if (target === "nodes") go("resources");
    else if (target === "deployment") go("resources");
    else if (target === "automation") { setTemplateMode("scripts"); go("templates"); }
    else if (target === "operations") go("operations");
    else go("dashboard");
  }, [go]);

  async function signOut() {
    if (!session?.csrfToken) return;
    try { await logoutV2(session.csrfToken); setSession({ authenticated: false }); setAccountOpen(false); }
    catch (error) { notify("error", error instanceof Error ? error.message : "退出失败"); }
  }
  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!search.trim()) { notify("info", "请输入节点名、节点组、IP、PXE MAC 或 BMC IP"); return; }
    if (!hasPermission(session,"resources.read")) { notify("error", "当前账号没有查看节点资源的权限。"); return; }
    setResourceSearch(search.trim()); go("resources");
  }

  if (!session) return <Loading label="正在检查登录状态" />;
  if (!session.authenticated) return <LoginScreen onLogin={setSession} />;
  const visibleNav = nav.filter((item) => hasPermission(session,item.permission));
  const common = { csrfToken: session.csrfToken || "", go: goLegacy, notify, globalSearch: resourceSearch };
  return <div className="v2-app v2-app--top-nav">
    <div className="v2-main">
      <header className="v2-topbar v2-topbar--navigation">
        <button className="v2-brand v2-brand--top" onClick={() => go("dashboard")} title="返回集群总览"><IconCloudComputing size={25} /><span><strong>HPC 集群管理</strong><small>Confluent</small></span></button>
        <button className="v2-mobile-nav-button" onClick={() => setMobileNav((value) => !value)} aria-label={mobileNav ? "关闭导航" : "打开导航"} aria-expanded={mobileNav}><IconMenu2 size={20} /></button>
        <nav className={`v2-top-navigation ${mobileNav ? "v2-top-navigation--open" : ""}`} aria-label="主导航">{visibleNav.map((item) => { const Icon = item.icon; return <button key={item.key} className={page === item.key ? "active" : ""} onClick={() => go(item.key)}><Icon size={17} stroke={1.8} /><span>{item.label}</span></button>; })}</nav>
        <form onSubmit={submitSearch}><IconSearch size={17} /><input ref={searchInputRef} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索节点、节点组、IP、服务..." aria-label="全局搜索" /><kbd title="按 / 聚焦搜索">/</kbd><button className="v2-search-submit" type="submit" aria-label="执行全局搜索" title="搜索"><IconChevronRight size={16} /></button></form>
        <div className="v2-top-actions">{hasPermission(session,"operations.read") && <button onPointerEnter={() => void loadPlatformPages()} onFocus={() => void loadPlatformPages()} onClick={() => go("operations")} aria-current={page === "operations" ? "page" : undefined} title="任务中心"><IconTerminal2 size={18} /><span>任务</span></button>}{hasPermission(session,"services.read") && <button onPointerEnter={() => void loadServicesPage()} onFocus={() => void loadServicesPage()} onClick={() => go("services")} aria-current={page === "services" ? "page" : undefined} title="告警与事件"><IconBell size={18} /><span>告警</span></button>}<button onClick={() => setHelpOpen(true)} title="帮助"><IconCircleHelp size={18} /><span>帮助</span></button><div className="v2-account"><button onClick={() => setAccountOpen((value) => !value)} aria-expanded={accountOpen}><IconUsersGroup size={18} /><span>{session.displayName || session.user}</span><IconChevronDown size={14} /></button>{accountOpen && <div><span>{session.role || "平台用户"}</span><button onClick={signOut}><IconLogout size={15} />退出登录</button></div>}</div></div>
      </header>
      {mobileNav && <button className="v2-mobile-mask" onClick={() => setMobileNav(false)} aria-label="关闭导航遮罩" />}
      <main className="v2-content">
        <Suspense fallback={<Loading label="正在加载业务页面" />}>
          {page === "dashboard" && <DashboardPage go={go} />}
          {page === "resources" && <ResourcePage csrfToken={session.csrfToken || ""} go={go} notify={notify} initialSearch={resourceSearch} />}
          {page === "templates" && <><div className="v2-template-switch"><button className={templateMode === "install" ? "active" : ""} onClick={() => setTemplateMode("install")}><IconPhoto size={16} />系统镜像与安装模板</button><button className={templateMode === "scripts" ? "active" : ""} onClick={() => setTemplateMode("scripts")}><IconTerminal2 size={16} />前置/后置脚本</button></div>{templateMode === "install" ? <DeploymentPage {...common} initialView="templates" /> : <AutomationPage {...common} />}</>}
          {page === "sources" && <SourcesPage csrfToken={session.csrfToken || ""} notify={notify} />}
          {page === "services" && <ServicesPage csrfToken={session.csrfToken || ""} notify={notify} />}
          {page === "operations" && <OperationsPage {...common} />}
        </Suspense>
      </main>
      <footer className="v2-footer"><span>© 2026 HPC 集群管理平台</span><div><span>版本：v2.0.0-rc.1</span><i /><span>集群：default-cluster</span><i /><span>时区：Asia/Shanghai</span></div></footer>
    </div>
    <Toasts items={toasts} dismiss={(id) => setToasts((items) => items.filter((item) => item.id !== id))} />
    <Modal title="集群部署工作流" description="平台把 Confluent 的零散命令组织成可检查、可重复、可审计的业务步骤。" open={helpOpen} onClose={() => setHelpOpen(false)} footer={<Button variant="primary" onClick={() => setHelpOpen(false)}>我知道了</Button>}><ol className="v2-help"><li><span>1</span><div><strong>录入或发现节点</strong><p>确认主机名、节点组、业务 IP、PXE MAC 与 BMC 凭据。</p></div></li><li><span>2</span><div><strong>完成硬件就绪检查</strong><p>核对 BIOS、RAID、启动模式和 PXE 网卡。</p></div></li><li><span>3</span><div><strong>选择安装模板</strong><p>绑定系统镜像、对应安装器的分区配置、软件包和脚本策略。</p></div></li><li><span>4</span><div><strong>小批验证后批量部署</strong><p>先验证代表节点，再按节点组控制并发和批次。</p></div></li><li><span>5</span><div><strong>安装验收</strong><p>检查网络、SSH、NTP、日志、软件源和集群基础服务。</p></div></li></ol></Modal>
  </div>;
}
