import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ResourcePage } from "./ResourcePage";

const nodes = [{
  id: "node-1", name: "gpu01", purpose: "GPU 计算", lifecycleState: "maintenance", powerState: "unknown", osProfile: "",
  syncStatus: "synced", groups: ["gpu"], pxeMac: "02:00:00:00:01:01", plannedIp: "192.0.2.250",
  bmcAddress: "198.51.100.250", bmcReady: false, rootReady: false, role: { id: "role-1", name: "GPU 计算节点" }, updatedAt: "2026-07-11T00:00:00.000Z"
}];
const groups = [{ id: "group-1", name: "gpu", description: "GPU 节点", memberExpression: "gpu[001-016]", source: "platform", syncStatus: "pending", members: ["gpu01"], updatedAt: "2026-07-11T00:00:00.000Z" }];
const roles = [{ id: "role-1", slug: "gpu-compute", name: "GPU 计算节点", description: "GPU 训练", nodeCount: 1 }];

function response(data: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(status < 400
    ? { success: true, data, message: "ok" }
    : { success: false, code: "ERROR", message: String(data), details: {} }), { status, headers: { "content-type": "application/json" } }));
}

describe("资源管理页", () => {
  it("从节点列表直接打开新增节点表单而不跳转部署中心", async () => {
    const go = vi.fn();
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/nodes")) return response(nodes);
      if (url.endsWith("/groups")) return response(groups);
      if (url.endsWith("/roles")) return response(roles);
      if (url.includes("node-status")) return response([]);
      if (url.endsWith("/api/v2/platform/workflows")) return Promise.resolve(new Response(JSON.stringify({ success: true, workflows: [{ id: "workflow-1", name: "节点管理", type: "add_nodes", status: "planning", currentStage: 1, templateId: "", config: {}, createdAt: "", updatedAt: "" }] }), { status: 200, headers: { "content-type": "application/json" } }));
      if (url.endsWith("/api/v2/platform/node-groups")) return Promise.resolve(new Response(JSON.stringify({ success: true, groups: [{ id: "group-1", name: "gpu", purpose: "GPU 节点", memberExpression: "", builtin: false, syncStatus: "synced", assignedNodes: [] }] }), { status: 200, headers: { "content-type": "application/json" } }));
      return response([]);
    });
    render(<ResourcePage csrfToken="csrf" go={go} notify={vi.fn()} />);
    await screen.findByText("gpu01");
    await userEvent.click(screen.getByRole("button", { name: "新增节点" }));
    expect(await screen.findByRole("dialog", { name: "新增节点" })).toBeInTheDocument();
    expect(screen.queryByLabelText("部署批次")).not.toBeInTheDocument();
    expect(go).not.toHaveBeenCalledWith("deployment");
  });

  it("打开新增节点组弹窗并提交真实 API", async () => {
    const requests: Array<{ url: string; method: string; body: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith("/nodes")) return response(nodes);
      if (url.endsWith("/groups") && (!init?.method || init.method === "GET")) return response(groups);
      if (url.endsWith("/roles")) return response(roles);
      requests.push({ url, method: String(init?.method || "GET"), body: String(init?.body || "") });
      return response({ id: "group-2", name: "bc01" }, 201);
    });
    const notify = vi.fn();
    render(<ResourcePage csrfToken="csrf" go={vi.fn()} notify={notify} />);
    await screen.findByText("gpu01");
    await userEvent.click(screen.getByRole("button", { name: /节点组 1/ }));
    await userEvent.click(screen.getByRole("button", { name: "新增节点组" }));
    expect(screen.getByRole("dialog", { name: "新增节点组" })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("节点组名"), "bc01");
    await userEvent.type(screen.getByLabelText("组用途"), "一号刀箱");
    await userEvent.click(screen.getByRole("button", { name: "保存节点组" }));
    await waitFor(() => expect(requests.some((item) => item.url.endsWith("/api/v2/resources/groups") && item.method === "POST" && item.body.includes("bc01"))).toBe(true));
    await waitFor(() => expect(notify).toHaveBeenCalledWith("success", "节点组已创建"));
  });

  it("编辑节点时保留多组并显示后端失败", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith("/nodes") && (!init?.method || init.method === "GET")) return response(nodes);
      if (url.endsWith("/groups")) return response(groups);
      if (url.endsWith("/roles")) return response(roles);
      if (url.includes("/nodes/node-1")) return response("业务 IP 已存在。", 409);
      return response([]);
    });
    const notify = vi.fn();
    render(<ResourcePage csrfToken="csrf" go={vi.fn()} notify={notify} />);
    await screen.findByText("gpu01");
    await userEvent.click(screen.getByTitle("编辑 gpu01"));
    expect(screen.getByRole("dialog", { name: "编辑 gpu01" })).toBeInTheDocument();
    expect(screen.getByText("基础规划")).toBeInTheDocument();
    expect(screen.getByText("装机网络")).toBeInTheDocument();
    expect(screen.getByText("带外管理")).toBeInTheDocument();
    expect(screen.getByText("部署归属")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "gpu" })).toBeChecked();
    expect(screen.getByLabelText("节点角色")).toHaveValue("role-1");
    await userEvent.click(screen.getByRole("button", { name: "保存节点" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith("error", "业务 IP 已存在。"));
    expect(screen.getByRole("dialog", { name: "编辑 gpu01" })).toBeInTheDocument();
  });

  it("从节点表直接打开电源操作并调用真实预览接口", async () => {
    const requests: Array<{ url: string; body: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith("/nodes")) return response(nodes);
      if (url.endsWith("/groups")) return response(groups);
      if (url.endsWith("/roles")) return response(roles);
      if (url.endsWith("/api/v2/platform/operations/preview")) {
        requests.push({ url, body: String(init?.body || "") });
        return Promise.resolve(new Response(JSON.stringify({ success: true, plan: { action: "power_on", label: "批量开机", target: "gpu01", nodes: ["gpu01"], nodeCount: 1, risk: "high", confirmText: "gpu01", commandPreview: "nodepower gpu01 on" } }), { status: 200, headers: { "content-type": "application/json" } }));
      }
      return response([]);
    });
    render(<ResourcePage csrfToken="csrf" go={vi.fn()} notify={vi.fn()} />);
    await screen.findByText("gpu01");
    expect(screen.getByText("GPU 计算节点")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "gpu01 电源操作" }));
    expect(screen.getByRole("dialog", { name: "gpu01 节点操作" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "生成执行预览" }));
    await waitFor(() => expect(requests[0]?.body).toContain('"target":"gpu01"'));
    expect(await screen.findByText("nodepower gpu01 on")).toBeInTheDocument();
  });

  it("更多操作菜单挂载到表格外层且可正常点击", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/nodes")) return response(nodes);
      if (url.endsWith("/groups")) return response(groups);
      if (url.endsWith("/roles")) return response(roles);
      if (url.includes("node-status")) return response([]);
      return response([]);
    });
    render(<ResourcePage csrfToken="csrf" go={vi.fn()} notify={vi.fn()} />);
    await screen.findByText("gpu01");
    expect(screen.getByRole("button", { name: "下载导入模板" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "导出节点表" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "同步节点数据" })).toHaveAttribute("title", "从 Confluent 读取节点、节点组和成员关系，增量更新到平台数据库");
    expect(screen.getByRole("button", { name: "新增节点" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "新增节点规划" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "gpu01 更多操作" }));
    const menu = screen.getByRole("menu");
    expect(menu).toBeInTheDocument();
    expect(menu.closest(".v2-resource-table")).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "重启节点" }));
    expect(screen.getByRole("dialog", { name: "gpu01 节点操作" })).toBeInTheDocument();
  });

  it("无可用 BMC 的节点默认使用 prepare-only PXE 重装", async () => {
    const go = vi.fn();
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/nodes")) return response(nodes);
      if (url.endsWith("/groups")) return response(groups);
      if (url.endsWith("/roles")) return response(roles);
      if (url.includes("node-status")) return response([]);
      if (url.includes("pxe-root-credential")) return response({ group: "everything", configured: false });
      return response([]);
    });
    render(<ResourcePage csrfToken="csrf" go={go} notify={vi.fn()} />);
    await screen.findByText("gpu01");
    await userEvent.click(screen.getByRole("button", { name: "gpu01 更多操作" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "重装系统" }));
    expect(screen.getByLabelText("操作类型")).toHaveValue("reinstall_prepare");
    expect(screen.getByText("统一的 PXE 安装 root 密码")).toBeInTheDocument();
    expect(screen.getByText("尚未在服务配置中设置，重装预检将阻止执行。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "生成执行预览" })).toBeDisabled();
    expect(screen.getByText("适用于 VMware 或无可用 BMC 的节点")).toBeInTheDocument();
    expect(screen.getByText(/不会自动重启/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "前往服务配置" }));
    expect(screen.queryByRole("dialog", { name: "gpu01 节点操作" })).not.toBeInTheDocument();
    expect(go).toHaveBeenCalledWith("services");
  });

  it("节点列表不再显示或编辑单节点 root 密码", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/nodes")) return response(nodes);
      if (url.endsWith("/groups")) return response(groups);
      if (url.endsWith("/roles")) return response(roles);
      if (url.includes("node-status")) return response([]);
      return response([]);
    });
    render(<ResourcePage csrfToken="csrf" go={vi.fn()} notify={vi.fn()} />);
    await screen.findByText("gpu01");
    expect(screen.getByRole("columnheader", { name: "系统模板" })).toBeInTheDocument();
    expect(screen.queryByText("root 密码缺失")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTitle("编辑 gpu01"));
    expect(screen.queryByLabelText(/^root 密码$/)).not.toBeInTheDocument();
  });

  it("节点编辑只发送 IPMI 凭据，不再提交单节点 root 密码", async () => {
    const requests: Array<{ url: string; body: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith("/nodes") && (!init?.method || init.method === "GET")) return response(nodes);
      if (url.endsWith("/groups")) return response(groups);
      if (url.endsWith("/roles")) return response(roles);
      if (url.includes("node-status")) return response([]);
      requests.push({ url, body: String(init?.body || "") });
      return response({ id: "node-1" });
    });
    render(<ResourcePage csrfToken="csrf" go={vi.fn()} notify={vi.fn()} />);
    await screen.findByText("gpu01");
    await userEvent.click(screen.getByTitle("编辑 gpu01"));
    await userEvent.type(screen.getByRole("textbox", { name: /^IPMI 用户/ }), "ADMIN");
    await userEvent.type(screen.getByLabelText("IPMI 密码"), "brand-password");
    await userEvent.click(screen.getByRole("button", { name: "保存节点" }));
    await waitFor(() => expect(requests.some((item) => item.url.endsWith("/bmc-credentials"))).toBe(true));
    const planning = requests.find((item) => item.url.endsWith("/nodes/node-1"));
    const credentials = requests.find((item) => item.url.endsWith("/bmc-credentials"));
    expect(planning?.body).not.toContain("brand-password");
    expect(planning?.body).not.toContain("root-secret-123");
    expect(credentials?.body).toContain('"username":"ADMIN"');
    expect(credentials?.body).toContain('"password":"brand-password"');
    expect(requests.some((item) => item.url.endsWith("/root-credential"))).toBe(false);
  });

  it("分别显示电源、系统网络和 IPMI 网络状态", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/nodes")) return response(nodes);
      if (url.endsWith("/groups")) return response(groups);
      if (url.endsWith("/roles")) return response(roles);
      if (url.includes("node-status")) return response([{ nodeId: "node-1", node: "gpu01", power: "on", osNetwork: "reachable", bmcNetwork: "unreachable", checkedAt: "2026-07-12T00:00:00Z" }]);
      return response([]);
    });
    render(<ResourcePage csrfToken="csrf" go={vi.fn()} notify={vi.fn()} />);
    await screen.findByText("gpu01");
    const power = screen.getByTitle("电源：开机");
    const osNetwork = screen.getByTitle("系统网络：可通");
    const bmcNetwork = screen.getByTitle("IPMI 网络：不通");
    expect(power).toHaveAccessibleName("电源：开机");
    expect(osNetwork).toHaveAccessibleName("系统网络：可通");
    expect(bmcNetwork).toHaveAccessibleName("IPMI 网络：不通");
    expect(power).not.toHaveTextContent("电源");
    expect(osNetwork).not.toHaveTextContent("系统网络");
    expect(bmcNetwork).not.toHaveTextContent("IPMI 网络");
    expect(screen.queryByText("待核验")).not.toBeInTheDocument();
  });

  it("手动检查运行状态时强制刷新真实探测结果", async () => {
    const statusRequests: string[] = [];
    const notify = vi.fn();
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/nodes")) return response(nodes);
      if (url.endsWith("/groups")) return response(groups);
      if (url.endsWith("/roles")) return response(roles);
      if (url.includes("node-status")) {
        statusRequests.push(url);
        return response([{ nodeId: "node-1", node: "gpu01", power: "on", osNetwork: "reachable", bmcNetwork: "reachable", checkedAt: "2026-07-12T10:00:00Z" }]);
      }
      return response([]);
    });
    render(<ResourcePage csrfToken="csrf" go={vi.fn()} notify={notify} />);
    await screen.findByText("gpu01");
    await userEvent.click(screen.getByRole("button", { name: "检查运行状态" }));
    await waitFor(() => expect(statusRequests.some((url) => url.includes("refresh=1"))).toBe(true));
    expect(notify).toHaveBeenCalledWith("success", "已检查 1 个节点的电源、系统网络和 IPMI 网络状态");
  });

  it("批量导入发现冲突后先询问并将异常行红色置顶暂存", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith("/nodes")) return response(nodes);
      if (url.endsWith("/groups")) return response(groups);
      if (url.endsWith("/roles")) return response(roles);
      if (url.includes("node-status")) return response([]);
      if (url.endsWith("/api/v2/platform/workflows")) return Promise.resolve(new Response(JSON.stringify({ success: true, workflows: [{ id: "workflow-1", name: "扩容节点", type: "add_nodes", status: "planning", currentStage: 1, templateId: "", config: {}, createdAt: "", updatedAt: "" }] }), { status: 200, headers: { "content-type": "application/json" } }));
      if (url.endsWith("/api/v2/platform/node-plans/import") && init?.method === "POST") return Promise.resolve(new Response(JSON.stringify({ success: false, code: "IMPORT_CREATE_ONLY_CONFLICT", message: "检测到既有数据冲突", conflicts: [{ row: 2, message: "主机名 gpu01 已存在。" }] }), { status: 409, headers: { "content-type": "application/json" } }));
      return response([]);
    });
    render(<ResourcePage csrfToken="csrf" go={vi.fn()} notify={vi.fn()} />);
    await screen.findByText("gpu01");
    await userEvent.click(screen.getByRole("button", { name: "批量导入" }));
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const csv = '主机名,用途,节点组,规划IP,PXE MAC,BMC/IPMI IP,IPMI用户,IPMI密码,root密码,IPMI协议,IPMI权限,启动模式\ngpu01,GPU,gpu,203.0.113.10,02:00:00:aa:bb:01,203.0.113.110,ADMIN,bmc-secret,root-secret-123,ipmi,operator,uefi\n';
    await userEvent.upload(fileInput, new File([csv], "nodes.csv", { type: "text/csv" }));
    await userEvent.click(screen.getByRole("button", { name: "校验导入数据" }));
    expect(await screen.findByText("发现 1 个阻塞问题")).toBeInTheDocument();
    expect(screen.queryByText("主机名 gpu01 已存在。")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "继续检查" }));
    const message = await screen.findByText("主机名 gpu01 已存在。");
    expect(message.closest("tr")).toHaveClass("is-conflict");
    expect(screen.getByRole("button", { name: "重新校验" })).toBeEnabled();
  });
});
