import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DashboardPage } from "./DashboardPage";

const dashboard = {
  metrics: { nodes: 7, nodeGroups: 4, nodeRoles: 6, osImages: 3 },
  services: [],
  nodeSummary: { running: 1, installing: 0, poweredOff: 0, maintenance: 6 },
  disk: { mount: "/", totalBytes: 100, usedBytes: 50, availableBytes: 50, usedPercent: 50 },
  activeTasks: [],
  recentTasks: [],
  alerts: [],
  sourceStatus: { confluent: "healthy", message: "" },
  updatedAt: "2026-07-13T08:00:00.000Z"
};

function ok(data: unknown) {
  return Promise.resolve(new Response(JSON.stringify({ success: true, data, message: "ok" }), { status: 200, headers: { "content-type": "application/json" } }));
}

describe("集群总览页面", () => {
  it("节点组仍在加载时先显示已经返回的总览主体", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/v2/dashboard")) return ok(dashboard);
      if (url.endsWith("/api/v2/resources/groups")) return new Promise<Response>(() => undefined);
      return ok([]);
    });

    render(<DashboardPage go={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "节点状态概览" })).toBeInTheDocument();
    expect(screen.getByText("正在读取节点组")).toBeInTheDocument();
    expect(screen.queryByText("正在汇总集群运行状态")).not.toBeInTheDocument();
  });

  it("刷新期间保留当前总览内容并禁用重复刷新", async () => {
    let dashboardRequests = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/api/v2/dashboard")) {
        dashboardRequests += 1;
        return dashboardRequests === 1 ? ok(dashboard) : new Promise<Response>(() => undefined);
      }
      if (url.endsWith("/api/v2/resources/groups")) return ok([]);
      return ok([]);
    });

    render(<DashboardPage go={vi.fn()} />);
    expect(await screen.findByRole("heading", { name: "节点状态概览" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));

    expect(screen.getByRole("heading", { name: "节点状态概览" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeDisabled();
  });
});
