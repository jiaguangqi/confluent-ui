import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { OperationsPage } from "./pages";

function response(payload: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } }));
}

describe("批量运维安全预览", () => {
  it("任务记录就绪后立即显示页面，不等待节点与 Profile 全量诊断", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/v2/platform/operations/actions")) return response({ success: true, actions: [{ value: "power_on", label: "批量开机", risk: "high" }] });
      if (url.endsWith("/api/v2/platform/jobs")) return response({ success: true, jobs: [] });
      if (url.endsWith("/api/v2/confluent/overview")) return new Promise<Response>(() => undefined);
      return response({ success: false, message: "未处理请求" }, 404);
    });

    render(<OperationsPage csrfToken="csrf" go={vi.fn()} notify={vi.fn()} />);
    expect(await screen.findByRole("heading", { name: "任务中心" })).toBeInTheDocument();
    expect(screen.getByText("暂无批量任务")).toBeInTheDocument();
  });

  it("预览后修改命令会清空旧预览和确认入口", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith("/api/v2/platform/operations/actions")) return response({ success: true, actions: [{ value: "power_on", label: "批量开机", risk: "high" }, { value: "run_command", label: "批量执行命令", risk: "critical" }] });
      if (url.endsWith("/api/v2/platform/jobs")) return response({ success: true, jobs: [] });
      if (url.endsWith("/api/v2/confluent/overview")) return response({ success: true, backend: "confluent-cli", version: "test", nodes: [], groups: [], profiles: ["legacy-rhel"], discovery: { count: 0, rows: [] }, hardware: { available: true, timedOut: false, message: "ok" }, warnings: [] });
      if (url.endsWith("/api/v2/platform/operations/preview") && init?.method === "POST") return response({ success: true, plan: { action: "run_command", label: "批量执行命令", target: "everything", nodes: ["node01"], nodeCount: 1, risk: "critical", confirmText: "everything", commandPreview: "nodeshell everything hostname" } });
      return response({ success: false, message: "未处理请求" }, 404);
    });

    render(<OperationsPage csrfToken="csrf" go={vi.fn()} notify={vi.fn()} />);
    const action = await screen.findByRole("combobox", { name: "操作类型" });
    await userEvent.selectOptions(action, "run_command");
    await userEvent.click(screen.getByRole("button", { name: "解析目标并预览" }));
    expect(await screen.findByText("nodeshell everything hostname")).toBeInTheDocument();
    const command = screen.getByRole("textbox", { name: /Bash 命令/ });
    await userEvent.clear(command);
    await userEvent.type(command, "uptime");
    await waitFor(() => expect(screen.getByText("等待操作预览")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "确认并执行" })).not.toBeInTheDocument();
  });
});
