import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createIsoImportService, type IsoBrowserListing, type IsoImportState, type IsoPreflight } from "../src/modules/catalog/iso-import.js";

function preflight(isoPath: string, ready = true): IsoPreflight {
  return {
    success:true, ready, isoPath, isoName:path.basename(isoPath), isoSize:1024,
    detectedDistribution:"rhel-9.4-x86_64", detectedCategory:"el9",
    targetDirectory:"/var/lib/confluent/distributions/rhel-9.4-x86_64",
    availableBytes:10_000, requiredBytes:3_000,
    errors:ready ? [] : ["目标发行版目录已存在，不能重复导入。"], warnings:[], confirmText:"rhel-9.4-x86_64"
  };
}

test("ISO 导入仅扫描白名单目录并记录后台任务", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),"confluent-iso-"));
  const manifestDirectory = path.join(root,"manifests");
  const isoPath = path.join(root,"rhel-9.4-x86_64.iso");
  await writeFile(isoPath,"test-iso");
  const updates: Array<Record<string,unknown>> = [];
  const actions: string[] = [];
  const service = createIsoImportService({
    libraryPath:root, scanPaths:[root], browserRoots:[root], manifestDirectory,
    repository:{
      async findActiveIsoImportJob() { return null; },
      async createIsoImportJob(input) { return { id:"11111111-1111-4111-8111-111111111111",...input,status:"queued",progress:0,message:"等待" }; },
      async getIsoImportJob(id) { return { id,isoPath,customName:"",status:"running",progress:40,message:"导入中" }; },
      async updateIsoImportJob(id,input) { updates.push({ id,...input }); }
    },
    agent:{
      async execute<T>(request: { action: "iso-browser-list" | "iso-import-check" | "iso-import-start" | "iso-import-status"; target: string }) {
        actions.push(request.action);
        if (request.action === "iso-import-check") return preflight(isoPath) as T;
        if (request.action === "iso-import-start") return { success:true,jobId:"11111111-1111-4111-8111-111111111111",status:"running",progress:2,message:"已启动",profiles:[] } as T;
        return { success:true,jobId:"11111111-1111-4111-8111-111111111111",status:"completed",progress:100,message:"已完成",profiles:["rhel-9.4-x86_64-default"] } satisfies IsoImportState as T;
      }
    }
  });

  const discovered = await service.discover();
  assert.equal(discovered.candidates.length,1);
  assert.equal(discovered.candidates[0]?.path,await realpath(isoPath));
  const started = await service.start({ isoPath,confirmText:"rhel-9.4-x86_64",createdBy:"admin" });
  assert.equal(started.status,"running");
  assert.deepEqual(actions,["iso-import-check","iso-import-start"]);
  assert.equal((await readdir(manifestDirectory)).length,1);
  const completed = await service.status(started.jobId);
  assert.equal(completed.status,"completed");
  assert.deepEqual(completed.profiles,["rhel-9.4-x86_64-default"]);
  assert.equal(updates.at(-1)?.status,"completed");
});

test("预检阻断、确认文字错误和白名单外路径均不会启动导入", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),"confluent-iso-blocked-"));
  const outside = await mkdtemp(path.join(os.tmpdir(),"confluent-iso-outside-"));
  const isoPath = path.join(root,"duplicate.iso");
  const outsideIso = path.join(outside,"outside.iso");
  await Promise.all([writeFile(isoPath,"duplicate"),writeFile(outsideIso,"outside")]);
  let starts = 0;
  let blocked = true;
  const service = createIsoImportService({
    libraryPath:root, scanPaths:[root], browserRoots:[root], manifestDirectory:path.join(root,"manifests"),
    repository:{
      async findActiveIsoImportJob() { return null; },
      async createIsoImportJob() { throw new Error("阻断场景不应创建任务"); },
      async getIsoImportJob() { return null; },
      async updateIsoImportJob() {}
    },
    agent:{ async execute<T>(request: { action: "iso-browser-list" | "iso-import-check" | "iso-import-start" | "iso-import-status"; target: string }) {
      if (request.action === "iso-import-start") starts += 1;
      return preflight(isoPath,!blocked) as T;
    } }
  });

  await assert.rejects(() => service.start({ isoPath,confirmText:"rhel-9.4-x86_64",createdBy:"admin" }),/目标发行版目录已存在/);
  blocked = false;
  await assert.rejects(() => service.start({ isoPath,confirmText:"错误确认",createdBy:"admin" }),/请输入 rhel-9.4-x86_64/);
  await assert.rejects(() => service.preflight(outsideIso),/不在管理员允许导入的目录/);
  assert.equal(starts,0);
});

test("服务器文件浏览器从默认 ISO 库启动并返回目录与 ISO", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),"confluent-iso-browser-"));
  const isoPath = path.join(root,"rocky-9.4.iso");
  await writeFile(isoPath,"iso");
  const service = createIsoImportService({
    libraryPath:root, scanPaths:[root], browserRoots:[os.tmpdir()], manifestDirectory:path.join(root,"manifests"),
    repository:{
      async findActiveIsoImportJob() { return null; },
      async createIsoImportJob() { throw new Error("浏览目录不应创建任务"); },
      async getIsoImportJob() { return null; },
      async updateIsoImportJob() {}
    },
    agent:{ async execute<T>(request: { action: "iso-browser-list" | "iso-import-check" | "iso-import-start" | "iso-import-status"; target: string }) {
      assert.equal(request.action,"iso-browser-list");
      assert.equal(request.target,root);
      return { success:true,directory:root,parent:os.tmpdir(),entries:[{ path:isoPath,name:"rocky-9.4.iso",type:"iso",size:3,modifiedAt:"2026-07-13T00:00:00.000Z" }] } satisfies IsoBrowserListing as T;
    } }
  });

  const listing = await service.browse();
  assert.equal(listing.libraryPath,root);
  assert.equal(listing.entries[0]?.path,isoPath);
  await assert.rejects(() => service.browse("relative/path"),/有效目录/);
});
