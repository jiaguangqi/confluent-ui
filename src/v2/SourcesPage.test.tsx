import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SourcesPage } from "./SourcesPage";

function ok(data: unknown) {
  return Promise.resolve(new Response(JSON.stringify({ success: true, data, message: "ok" }), { status: 200, headers: { "content-type": "application/json" } }));
}

describe("软件源页面", () => {
  it("点击类型卡片筛选对应数据，独立新增按钮预选当前类型", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => ok([{
      id: "confluent:rhel:baseos", name: "rhel-baseos", type: "yum", origin: "confluent", readOnly: true,
      profileName: "rhel-profile", variant: "BaseOS", configFileName: "local-baseos.repo", generator: "osdeploy import",
      upstreamUrl: "", localPath: "/var/lib/confluent/public/os/rhel/distribution/BaseOS", publishUrl: "https://repo/rhel/BaseOS",
      syncSchedule: "", enabled: true, status: "ready", lastSyncedAt: "", updatedAt: "2026-07-13T00:00:00Z"
    }, {
      id: "repo-pip", name: "cluster-pypi", type: "pip", origin: "managed", upstreamUrl: "https://pypi.org/simple",
      localPath: "/srv/repos/pypi", publishUrl: "https://repo/pypi", syncSchedule: "0 2 * * *", enabled: true,
      status: "draft", lastSyncedAt: "", updatedAt: "2026-07-13T00:00:00Z"
    }]));
    render(<SourcesPage csrfToken="csrf" notify={vi.fn()} />);
    expect(await screen.findByText("rhel-profile")).toBeInTheDocument();
    expect(screen.getByText("cluster-pypi")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "筛选 PIP/PyPI 软件源" }));
    expect(screen.queryByText("rhel-profile")).not.toBeInTheDocument();
    expect(screen.getByText("cluster-pypi")).toBeInTheDocument();
    expect(screen.getByText("PIP/PyPI 不属于操作系统安装介质，不会自动生成系统安装源。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "筛选 PIP/PyPI 软件源" })).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(screen.getByRole("button", { name: "新增 PIP/PyPI 扩展源" }));
    expect(screen.getByRole("dialog", { name: "新增软件源" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "类型" })).toHaveValue("pip");
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog", { name: "新增软件源" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "查看全部类型" }));
    expect(screen.getByText("rhel-profile")).toBeInTheDocument();
  });

  it("展示 Confluent 自动生成的系统安装源且不提供编辑和禁用", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => ok([{
      id: "confluent:rhel-9-x86_64-default:baseos", name: "rhel-9-x86_64-default-baseos", type: "yum",
      upstreamUrl: "", localPath: "/var/lib/confluent/public/os/rhel-9-x86_64-default/distribution/BaseOS",
      publishUrl: "https://192.0.2.10/confluent-public/os/rhel-9-x86_64-default/distribution/BaseOS",
      syncSchedule: "", enabled: true, status: "ready", lastSyncedAt: "", updatedAt: "2026-07-13T00:00:00Z",
      origin: "confluent", readOnly: true, profileName: "rhel-9-x86_64-default", variant: "BaseOS",
      configFileName: "local-baseos.repo", generator: "scripts/post.sh -> add_local_repositories"
    }]));

    render(<SourcesPage csrfToken="csrf" notify={vi.fn()} />);
    expect(await screen.findByText("系统安装源")).toBeInTheDocument();
    expect(screen.getByText("rhel-9-x86_64-default")).toBeInTheDocument();
    expect(screen.getByText("local-baseos.repo")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "编辑 rhel-9-x86_64-default-baseos" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "查看 BaseOS 来源" }));
    expect(screen.getByRole("dialog", { name: "系统安装源来源" })).toBeInTheDocument();
    expect(screen.getByText("取消平台中的镜像管理只移除 PostgreSQL 记录，不会删除此 Profile 或服务器目录。")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "关闭" }));
  });
});
