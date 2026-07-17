import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ClusterApp from "./ClusterApp";

const apiMocks = vi.hoisted(() => ({
  getV2Session: vi.fn(),
  loginV2: vi.fn()
}));

vi.mock("./v2/api", () => ({
  getV2Session: apiMocks.getV2Session,
  loginV2: apiMocks.loginV2,
  logoutV2: async () => undefined
}));
vi.mock("./v2/DashboardPage", () => ({ DashboardPage: () => <div>总览内容</div> }));
vi.mock("./v2/ResourcePage", () => ({ ResourcePage: ({ initialSearch }: { initialSearch?: string }) => <div>资源页 {initialSearch}</div> }));
vi.mock("./v2/ServicesPage", () => ({ ServicesPage: () => <div>服务页</div> }));
vi.mock("./v2/SourcesPage", () => ({ SourcesPage: () => <div>软件源页</div> }));
vi.mock("./platform/pages", () => ({
  DeploymentPage: () => <div>部署页</div>,
  AutomationPage: () => <div>脚本页</div>,
  OperationsPage: () => <div>运维页</div>
}));

const administratorSession = {
  authenticated: true,
  user: "admin",
  displayName: "平台管理员",
  role: "Administrator",
  roles: ["platform_admin"],
  permissions: ["*"],
  csrfToken: "csrf"
};

describe("平台壳层交互", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    apiMocks.getV2Session.mockReset();
    apiMocks.loginV2.mockReset();
    apiMocks.getV2Session.mockResolvedValue(administratorSession);
    apiMocks.loginV2.mockResolvedValue(administratorSession);
  });

  it("未登录时显示紧凑登录表单和 HPC 集群主视觉", async () => {
    apiMocks.getV2Session.mockResolvedValueOnce({ authenticated: false });
    render(<ClusterApp />);

    expect(await screen.findByRole("heading", { name: "登录集群管理平台" })).toBeInTheDocument();
    expect(screen.getByRole("form", { name: "管理员登录" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "HPC 集群机柜、超算和智算网络拓扑" })).toHaveAttribute(
      "src",
      "/visual/hpc-cluster-login-hero.webp"
    );
    expect(screen.queryByText("从规划到交付的一套工作流")).not.toBeInTheDocument();
  });

  it("登录表单提交成功后进入集群总览", async () => {
    apiMocks.getV2Session.mockResolvedValueOnce({ authenticated: false });
    render(<ClusterApp />);

    await userEvent.type(await screen.findByLabelText("密码"), "test-password");
    await userEvent.click(screen.getByRole("button", { name: "登录" }));

    expect(apiMocks.loginV2).toHaveBeenCalledWith("admin", "test-password");
    expect(await screen.findByText("总览内容")).toBeInTheDocument();
  });

  it("登录失败时在密码字段旁显示服务端中文原因", async () => {
    apiMocks.getV2Session.mockResolvedValueOnce({ authenticated: false });
    apiMocks.loginV2.mockRejectedValueOnce(new Error("用户名或密码不正确。"));
    render(<ClusterApp />);

    await userEvent.type(await screen.findByLabelText("密码"), "wrong-password");
    await userEvent.click(screen.getByRole("button", { name: "登录" }));

    expect(await screen.findByText("用户名或密码不正确。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "登录" })).toBeEnabled();
  });

  it("刷新或直接访问时根据 URL 保持当前业务页面", async () => {
    window.history.replaceState({}, "", "/resources");
    render(<ClusterApp />);
    expect(await screen.findByText("资源页")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/resources");
  });

  it("旧部署中心地址回到资源管理且主导航不再显示部署中心", async () => {
    window.history.replaceState({}, "", "/deployment");
    render(<ClusterApp />);
    expect(await screen.findByText("资源页")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/resources");
    expect(screen.queryByRole("button", { name: "部署中心" })).not.toBeInTheDocument();
  });

  it("导航写入 URL 并响应浏览器前进后退状态", async () => {
    render(<ClusterApp />);
    await screen.findByText("总览内容");
    await userEvent.click(screen.getByRole("button", { name: "服务配置" }));
    expect(await screen.findByText("服务页")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/services");
    window.history.replaceState({}, "", "/resources");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(await screen.findByText("资源页")).toBeInTheDocument();
  });

  it("通过可见搜索按钮进入资源页并传递检索词", async () => {
    render(<ClusterApp />);
    const input = await screen.findByRole("textbox", { name: "全局搜索" });
    await userEvent.type(input, "compute001");
    await userEvent.click(screen.getByRole("button", { name: "执行全局搜索" }));
    expect(await screen.findByText("资源页 compute001")).toBeInTheDocument();
  });

  it("按斜杠快捷键聚焦全局搜索", async () => {
    render(<ClusterApp />);
    const input = await screen.findByRole("textbox", { name: "全局搜索" });
    fireEvent.keyDown(document.body, { key: "/" });
    expect(input).toHaveFocus();
  });

  it("窄屏菜单按钮可以展开和收起顶部主导航", async () => {
    render(<ClusterApp />);
    const menu = await screen.findByRole("button", { name: "打开导航" });
    expect(menu).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(menu);
    expect(screen.getByRole("button", { name: "关闭导航" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("navigation", { name: "主导航" })).toHaveClass("v2-top-navigation--open");
    await userEvent.click(screen.getByRole("button", { name: "关闭导航" }));
    expect(screen.getByRole("button", { name: "打开导航" })).toHaveAttribute("aria-expanded", "false");
  });

  it("只读账号仅显示已授权导航并阻止直接访问未授权页面", async () => {
    window.history.replaceState({}, "", "/resources");
    apiMocks.getV2Session.mockResolvedValueOnce({
      ...administratorSession,
      user: "auditor",
      displayName: "只读审计员",
      roles: ["auditor"],
      permissions: ["dashboard.read"]
    });
    render(<ClusterApp />);

    expect(await screen.findByText("总览内容")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
    expect(screen.queryByRole("button", { name: "资源管理" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "集群总览" })).toBeInTheDocument();
  });
});
