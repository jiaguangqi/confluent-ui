import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ServicesPage } from "./ServicesPage";

function ok(data: unknown) {
  return Promise.resolve(new Response(JSON.stringify({ success: true, data, message: "ok" }), { status: 200, headers: { "content-type": "application/json" } }));
}

describe("服务配置页面", () => {
  it("通过独立健康接口立即显示服务，不等待完整集群总览", async () => {
    const requests: string[] = [];
    const service = { key: "confluent", name: "Confluent", status: "healthy", summary: "核心服务正常", latencyMs: 2, evidence: { units: { "confluent.service": "active" }, ports: [4005] } };
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input); requests.push(url);
      if (url.endsWith("/api/v2/services/health")) return ok([service]);
      if (url.endsWith("/api/v2/dashboard")) return new Promise<Response>(() => undefined);
      if (url.includes("migrations")) return ok(null);
      if (url.includes("service-configs")) return ok([]);
      return ok([]);
    });

    render(<ServicesPage csrfToken="csrf" notify={vi.fn()} />);
    expect(await screen.findByRole("heading", { name: "Confluent" })).toBeInTheDocument();
    expect(requests.some((url) => url.endsWith("/api/v2/dashboard"))).toBe(false);
  });

  it("显示真实迁移盘点并可打开和关闭问题详情", async () => {
    const dashboard = { services: [{ key: "confluent", name: "Confluent", status: "healthy", summary: "核心服务正常", latencyMs: 2, evidence: { units: { "confluent.service": "active" }, ports: [4273] } }] };
    const migration = {
      source: { databaseName: "platform.db", sizeBytes: 1024, updatedAt: "2026-07-11T00:00:00.000Z" }, scannedAt: "2026-07-11T01:00:00.000Z", ready: false,
      totals: { legacyRecords: 10, newRecords: 3, mergeRecords: 7, blockingIssues: 1, warnings: 0 },
      resources: [{ key: "nodes", label: "节点规划", legacyCount: 7, platformCount: 7, newCount: 0, mergeCount: 7, conflictCount: 1, status: "blocked" }],
      issues: [{ severity: "blocking", code: "PLATFORM_UNIQUE_CONFLICT", resource: "节点规划", legacyId: "legacy-1", field: "ip_address", value: "192.0.2.250", message: "业务 IP 已被其他平台节点占用。" }],
      notes: []
    };
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => String(input).includes("migrations") ? ok(migration) : String(input).includes("service-configs") ? ok([]) : ok(dashboard.services));
    render(<ServicesPage csrfToken="csrf" notify={vi.fn()} />);
    expect(await screen.findByText("旧版数据迁移盘点")).toBeInTheDocument();
    expect(await screen.findByText("查看 1 条问题")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "查看 1 条问题" }));
    expect(screen.getByRole("dialog", { name: "旧版数据迁移问题" })).toBeInTheDocument();
    expect(screen.getByText(/业务 IP 已被其他平台节点占用/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog", { name: "旧版数据迁移问题" })).not.toBeInTheDocument();
  });

  it("结构化保存 NTP 配置并在明确确认前不会应用", async () => {
    const dashboard = { services: [{ key: "ntp", name: "NTP", status: "healthy", summary: "时间同步正常", latencyMs: 2, evidence: { units: { "chronyd.service": "active" }, ports: [] } }] };
    const migration = { source: { databaseName: "platform.db", sizeBytes: 1, updatedAt: "2026-07-11T00:00:00Z" }, scannedAt: "", ready: true, totals: { legacyRecords: 0, newRecords: 0, mergeRecords: 0, blockingIssues: 0, warnings: 0 }, resources: [], issues: [], notes: [] };
    const requests: Array<{ url: string; method: string; body: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input); const method = String(init?.method || "GET");
      requests.push({ url, method, body: String(init?.body || "") });
      if (method === "POST") return ok({ key: "ntp", name: "NTP", version: 1, status: "validated", config: {}, serviceId: "s1", changeSummary: "", createdBy: "admin", createdAt: "", appliedAt: "" });
      if (url.includes("migrations")) return ok(migration);
      if (url.includes("service-configs")) return ok([]);
      return ok(dashboard.services);
    });
    render(<ServicesPage csrfToken="csrf" notify={vi.fn()} />);
    const card = (await screen.findByRole("heading", { name: "NTP" })).closest("article");
    expect(card).not.toBeNull();
    await userEvent.click(within(card as HTMLElement).getByRole("button", { name: "编辑配置" }));
    expect(screen.getByRole("dialog", { name: "NTP 配置" })).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox", { name: /允许同步的网段/ }), "192.0.2.0/24");
    await userEvent.type(screen.getByRole("textbox", { name: /变更说明/ }), "调整集群时间同步策略");
    await userEvent.click(screen.getByRole("button", { name: "保存并校验" }));
    await waitFor(() => expect(requests.some((request) => request.url.endsWith("/api/v2/service-configs/ntp/drafts") && request.method === "POST" && request.body.includes("ntp.aliyun.com") && request.body.includes("192.0.2.0/24"))).toBe(true));
    expect(screen.getByRole("button", { name: "应用配置" })).toBeDisabled();
    expect(requests.some((request) => /apply|restart/.test(request.url))).toBe(false);
  });

  it("可检查配置并通过服务名称确认重启", async () => {
    const dashboard = { services: [{ key: "ntp", name: "NTP", status: "healthy", summary: "时间同步正常", latencyMs: 2, dependencyLevel: "recommended", controlMode: "independent", evidence: { units: { "chronyd.service": "active" }, ports: [] } }] };
    const migration = { source: { databaseName: "platform.db", sizeBytes: 1, updatedAt: "2026-07-11T00:00:00Z" }, scannedAt: "", ready: true, totals: { legacyRecords: 0, newRecords: 0, mergeRecords: 0, blockingIssues: 0, warnings: 0 }, resources: [], issues: [], notes: [] };
    const requests: Array<{ url: string; method: string; body: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input); const method = String(init?.method || "GET"); requests.push({ url, method, body: String(init?.body || "") });
      if (url.endsWith("/ntp/check")) return ok({ key: "ntp", unit: "chronyd.service", loadState: "loaded", activeState: "active", enabledState: "enabled", configMode: "managed", operations: ["start", "stop", "restart"], controlReason: "", checks: [{ key: "syntax", label: "配置语法", status: "passed", message: "配置语法正确" }] });
      if (url.endsWith("/ntp/actions")) return ok({ key: "ntp", operation: "restart", activeState: "active" });
      if (url.includes("migrations")) return ok(migration);
      if (url.includes("service-configs")) return ok([]);
      return ok(dashboard.services);
    });
    render(<ServicesPage csrfToken="csrf" notify={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "配置检查" }));
    expect(await screen.findByText("配置语法正确")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "关闭" }));
    await userEvent.click(screen.getByRole("button", { name: "服务操作" }));
    await userEvent.type(screen.getByRole("textbox", { name: /输入 NTP 确认/ }), "NTP");
    await userEvent.click(screen.getByRole("button", { name: "确认执行" }));
    await waitFor(() => expect(requests.some((request) => request.url.endsWith("/ntp/actions") && request.body.includes('"action":"restart"'))).toBe(true));
  });

  it("PXE DHCP 可打开新集群初始化配置并保存真实的 Confluent 网卡策略", async () => {
    const services = [{ key: "pxe-dhcp", name: "PXE DHCP", status: "healthy", summary: "Confluent 内置 DHCP 正在响应", latencyMs: 2, dependencyLevel: "conditional", controlMode: "inherited", evidence: { units: { "confluent.service": "active" }, ports: [67, 4011] } }];
    const migration = { source: { databaseName: "platform.db", sizeBytes: 1, updatedAt: "2026-07-11T00:00:00Z" }, scannedAt: "", ready: true, totals: { legacyRecords: 0, newRecords: 0, mergeRecords: 0, blockingIssues: 0, warnings: 0 }, resources: [], issues: [], notes: [] };
    const requests: Array<{ url: string; method: string; body: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input); const method = String(init?.method || "GET");
      requests.push({ url, method, body: String(init?.body || "") });
      if (url.endsWith("/pxe-dhcp/check")) return ok({ key: "pxe-dhcp", unit: "confluent.service", loadState: "loaded", activeState: "active", enabledState: "enabled", configMode: "managed", operations: ["start", "restart"], controlReason: "PXE DHCP 由 Confluent 内置服务提供。", availableInterfaces: ["ens192", "eno1"], checks: [] });
      if (method === "POST" && url.endsWith("/pxe-dhcp/drafts")) return ok({ key: "pxe-dhcp", name: "PXE DHCP", version: 1, status: "validated", config: {}, serviceId: "s1", changeSummary: "", createdBy: "admin", createdAt: "", appliedAt: "" });
      if (url.includes("migrations")) return ok(migration);
      if (url.endsWith("/api/v2/service-configs")) return ok([]);
      if (url.includes("pxe-root-credential")) return ok({ group: "everything", configured: false });
      return ok(services);
    });
    render(<ServicesPage csrfToken="csrf" notify={vi.fn()} />);
    const card = (await screen.findByRole("heading", { name: "PXE DHCP" })).closest("article") as HTMLElement;
    await userEvent.click(within(card).getByRole("button", { name: "初始化配置" }));
    const dialog = screen.getByRole("dialog", { name: "PXE DHCP 初始化配置" });
    expect(within(dialog).getByText(/Confluent 自身提供 DHCP\/ProxyDHCP/)).toBeInTheDocument();
    expect(within(dialog).getByText(/不需要单独安装 dhcpd/)).toBeInTheDocument();
    const interfaces = within(dialog).getByRole("textbox", { name: /PXE 响应网卡/ });
    await userEvent.clear(interfaces);
    await userEvent.type(interfaces, "ens192");
    await userEvent.type(within(dialog).getByRole("textbox", { name: /默认网关/ }), "192.0.2.254");
    await userEvent.type(within(dialog).getByRole("textbox", { name: /变更说明/ }), "初始化新集群 PXE DHCP");
    await userEvent.click(within(dialog).getByRole("button", { name: "保存并校验" }));
    await waitFor(() => expect(requests.some((request) => request.url.endsWith("/pxe-dhcp/drafts") && request.body.includes('"interfaces":["ens192"]') && request.body.includes('"defaultGateway":"192.0.2.254"') && request.body.includes('"initializeTftp":true'))).toBe(true));
  });

  it("PXE DHCP 服务操作可启动和重启 Confluent，但不提供误停父服务", async () => {
    const services = [{ key: "pxe-dhcp", name: "PXE DHCP", status: "healthy", summary: "Confluent 内置 DHCP 正在响应", latencyMs: 2, dependencyLevel: "conditional", controlMode: "inherited", evidence: { units: { "confluent.service": "active" }, ports: [67, 4011] } }];
    const migration = { source: { databaseName: "platform.db", sizeBytes: 1, updatedAt: "2026-07-11T00:00:00Z" }, scannedAt: "", ready: true, totals: { legacyRecords: 0, newRecords: 0, mergeRecords: 0, blockingIssues: 0, warnings: 0 }, resources: [], issues: [], notes: [] };
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = String(input);
      if (url.includes("migrations")) return ok(migration);
      if (url.endsWith("/api/v2/service-configs")) return ok([]);
      if (url.includes("pxe-root-credential")) return ok({ group: "everything", configured: false });
      return ok(services);
    });
    render(<ServicesPage csrfToken="csrf" notify={vi.fn()} />);
    const card = (await screen.findByRole("heading", { name: "PXE DHCP" })).closest("article") as HTMLElement;
    const actionButton = within(card).getByRole("button", { name: "服务操作" });
    expect(actionButton).toBeEnabled();
    await userEvent.click(actionButton);
    const dialog = screen.getByRole("dialog", { name: "PXE DHCP 服务操作" });
    expect(within(dialog).getByRole("button", { name: "启动" })).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "重启" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "停止" })).not.toBeInTheDocument();
    expect(within(dialog).getByText(/不会单独停止 PXE DHCP/)).toBeInTheDocument();
  });

  it("异常 DNS 直接展示根因并提供可回滚的自动修复", async () => {
    const dashboard = { services: [{ key: "dns", name: "DNS", status: "degraded", summary: "本机 DNS 未启用", latencyMs: 2, dependencyLevel: "recommended", controlMode: "independent", evidence: { units: { "dnsmasq.service": "failed" }, ports: [] } }] };
    const migration = { source: { databaseName: "platform.db", sizeBytes: 1, updatedAt: "2026-07-11T00:00:00Z" }, scannedAt: "", ready: true, totals: { legacyRecords: 0, newRecords: 0, mergeRecords: 0, blockingIssues: 0, warnings: 0 }, resources: [], issues: [], notes: [] };
    const diagnosis = {
      key: "dns", unit: "dnsmasq.service", loadState: "loaded", activeState: "failed", enabledState: "enabled", configMode: "managed", operations: ["start", "stop", "restart"], controlReason: "",
      checks: [{ key: "dhcp-conflict", label: "DHCP 端口冲突", status: "failed", message: "pxe.conf 同时启用了 DHCP/TFTP" }],
      diagnosis: { title: "DNS 配置与 Confluent PXE 冲突", cause: "pxe.conf 仍在配置 DHCP/TFTP。", impact: "直接启动会争用 PXE 端口，可能导致节点无法装机。", recommendation: "备份并停用冲突配置，再校验并启动 DNS。" },
      remediations: [{ id: "disable-dhcp-conflicts", title: "一键修复并启动 DNS", description: "备份并停用冲突文件，校验配置后启动 DNS。", steps: ["备份 pxe.conf", "停用冲突配置", "校验并启动 DNS"] }]
    };
    const requests: Array<{ url: string; method: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input); const method = String(init?.method || "GET"); requests.push({ url, method });
      if (url.endsWith("/dns/check")) return ok(diagnosis);
      if (url.includes("/dns/remediations/")) return ok({ key: "dns", remediation: "disable-dhcp-conflicts", activeState: "active", backup: "/backup/dns", disabledFiles: ["pxe.conf"] });
      if (url.includes("migrations")) return ok(migration);
      if (url.includes("service-configs")) return ok([]);
      return ok(dashboard.services);
    });
    const notify = vi.fn();
    render(<ServicesPage csrfToken="csrf" notify={notify} />);
    expect(await screen.findByText("DNS 配置与 Confluent PXE 冲突")).toBeInTheDocument();
    expect(screen.getByText(/直接启动会争用 PXE 端口/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "一键修复并启动 DNS" }));
    expect(screen.getByRole("dialog", { name: "修复 DNS 配置冲突" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "确认修复并启动" }));
    await waitFor(() => expect(requests.some((request) => request.url.endsWith("/dns/remediations/disable-dhcp-conflicts") && request.method === "POST")).toBe(true));
    expect(notify).toHaveBeenCalledWith("success", "DNS 冲突已修复并成功启动");
  });

  it("在 Confluent 服务配置中设置统一的 PXE root 密码", async () => {
    const dashboard = { services: [{ key: "confluent", name: "Confluent", status: "healthy", summary: "核心服务正常", latencyMs: 2, evidence: { units: { "confluent.service": "active" }, ports: [4273] } }] };
    const migration = { source: { databaseName: "platform.db", sizeBytes: 1, updatedAt: "2026-07-11T00:00:00Z" }, scannedAt: "", ready: true, totals: { legacyRecords: 0, newRecords: 0, mergeRecords: 0, blockingIssues: 0, warnings: 0 }, resources: [], issues: [], notes: [] };
    const requests: Array<{ url: string; method: string; body: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input); const method = String(init?.method || "GET");
      requests.push({ url, method, body: String(init?.body || "") });
      if (url.includes("pxe-root-credential")) return ok({ group: "everything", configured: method === "POST" });
      if (url.includes("migrations")) return ok(migration);
      if (url.endsWith("/api/v2/service-configs")) return ok([]);
      return ok(dashboard.services);
    });
    const notify = vi.fn();
    render(<ServicesPage csrfToken="csrf" notify={notify} />);
    expect(await screen.findByText("PXE root 密码")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "设置 PXE 安装密码" }));
    const dialog = screen.getByRole("dialog", { name: "PXE 安装 root 密码" });
    expect(dialog).toBeInTheDocument();
    expect(dialog.querySelector("form")).toHaveClass("v2-credential-form");
    expect(screen.getByText("密码至少 12 位。已有密码不会回显，保存后将直接替换。")).toHaveClass("v2-form-span");
    await userEvent.type(document.querySelector('input[name="password"]') as HTMLInputElement, "cluster-root-123");
    await userEvent.type(document.querySelector('input[name="confirmPassword"]') as HTMLInputElement, "cluster-root-123");
    await userEvent.click(screen.getByRole("button", { name: "保存统一密码" }));
    await waitFor(() => expect(requests.some((item) => item.url.endsWith("/pxe-root-credential") && item.method === "POST" && item.body.includes("cluster-root-123"))).toBe(true));
    expect(notify).toHaveBeenCalledWith("success", "统一的 PXE 安装 root 密码已保存，everything 组内节点将自动继承");
  });
});
