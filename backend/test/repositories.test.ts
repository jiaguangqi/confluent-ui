import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createSoftwareRepositoryStore } from "../src/modules/repositories/repository.js";
import { createSystemRepositoryDiscovery } from "../src/modules/repositories/system-discovery.js";

test("软件源仓储映射 yum apt pip conda 配置且删除采用禁用状态", async () => {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const pool = {
    async query(text: string, values?: unknown[]) {
      calls.push({ text, values });
      if (text.includes("SELECT id FROM clusters")) return { rows: [{ id: "cluster-1" }] };
      if (text.includes("INSERT INTO software_repositories")) return { rows: [{ id: "repo-1", name: "rocky9-baseos", type: "yum", upstream_url: "https://mirror.example/rocky", local_path: "/srv/repos/rocky9", publish_url: "http://repo.local/rocky9", sync_schedule: "0 2 * * *", enabled: true, status: "draft", last_synced_at: null, updated_at: "2026-07-11T00:00:00Z" }] };
      if (text.includes("UPDATE software_repositories")) return { rows: [{ id: "repo-1" }] };
      if (text.includes("FROM software_repositories")) return { rows: [] };
      return { rows: [] };
    }
  };
  const store = createSoftwareRepositoryStore(pool);
  const created = await store.create({ name: "rocky9-baseos", type: "yum", upstreamUrl: "https://mirror.example/rocky", localPath: "/srv/repos/rocky9", publishUrl: "http://repo.local/rocky9", syncSchedule: "0 2 * * *" });
  assert.equal(created.type, "yum");
  await store.disable("repo-1");
  await store.enable("repo-1");
  assert.equal(calls.some((call) => call.text.includes("enabled=false") && call.text.includes("status='disabled'")), true);
  assert.equal(calls.some((call) => call.text.includes("enabled=true") && call.text.includes("status='draft'")), true);
  assert.equal(calls.some((call) => /DELETE FROM software_repositories/i.test(call.text)), false);
});

test("Confluent Profile 的 treeinfo 自动发现为只读系统安装源", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "confluent-repositories-"));
  try {
    const distribution = path.join(root, "rhel-9-x86_64-default", "distribution");
    await mkdir(path.join(distribution, "BaseOS", "repodata"), { recursive: true });
    await mkdir(path.join(distribution, "AppStream", "repodata"), { recursive: true });
    await writeFile(path.join(distribution, ".treeinfo"), [
      "[variant-AppStream]", "name = AppStream", "repository = AppStream", "",
      "[variant-BaseOS]", "name = BaseOS", "repository = BaseOS", ""
    ].join("\n"));
    await writeFile(path.join(distribution, "BaseOS", "repodata", "repomd.xml"), "<repomd />");
    await writeFile(path.join(distribution, "AppStream", "repodata", "repomd.xml"), "<repomd />");

    const sources = await createSystemRepositoryDiscovery({
      profileRoot: root,
      publicBaseUrl: "https://192.0.2.10/confluent-public/os"
    }).list();

    assert.deepEqual(sources.map((item) => item.variant), ["AppStream", "BaseOS"]);
    assert.equal(sources[0]?.origin, "confluent");
    assert.equal(sources[0]?.readOnly, true);
    assert.equal(sources[0]?.profileName, "rhel-9-x86_64-default");
    assert.equal(sources[0]?.configFileName, "local-appstream.repo");
    assert.equal(sources[0]?.status, "ready");
    assert.match(sources[1]?.publishUrl || "", /\/rhel-9-x86_64-default\/distribution\/BaseOS$/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
