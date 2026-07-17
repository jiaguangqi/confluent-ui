#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

const [manifestPath,statePath] = process.argv.slice(2);
const osdeploy = process.env.CONFLUENT_OSDEPLOY || "/opt/confluent/bin/osdeploy";

function readJson(file) {
  return JSON.parse(readFileSync(file,"utf8"));
}

function writeState(value) {
  const temporary = `${statePath}.${process.pid}.tmp`;
  writeFileSync(temporary,`${JSON.stringify(value,null,2)}\n`,{ mode:0o640 });
  renameSync(temporary,statePath);
}

function profileList() {
  try {
    const output = String(execFileSync(osdeploy,["list"],{ encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:30000 }));
    const lines = output.split(/\r?\n/);
    const start = lines.findIndex((line) => line.trim() === "Profiles:");
    if (start < 0) return [];
    return lines.slice(start + 1).map((line) => line.trim()).filter(Boolean);
  } catch { return []; }
}

function tail(value,limit = 65536) {
  return value.length > limit ? value.slice(-limit) : value;
}

let manifest;
try {
  if (!manifestPath || !statePath || !existsSync(manifestPath)) throw new Error("ISO 导入清单不存在。");
  manifest = readJson(manifestPath);
  if (!/^[0-9a-f-]{36}$/.test(String(manifest.jobId || ""))) throw new Error("ISO 导入任务标识不正确。");
  if (!String(manifest.isoPath || "").toLowerCase().endsWith(".iso")) throw new Error("ISO 文件路径不正确。");
  if (manifest.customName && !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(String(manifest.customName))) throw new Error("自定义发行版名称格式不正确。");
} catch (error) {
  writeState({ success:true,jobId:String(manifest?.jobId || ""),status:"failed",progress:0,message:error instanceof Error ? error.message : "ISO 导入清单无效。",profiles:[],finishedAt:new Date().toISOString() });
  process.exit(1);
}

const startedAt = new Date().toISOString();
const before = new Set(profileList());
let output = "";
let progress = 5;
writeState({ success:true,jobId:manifest.jobId,status:"running",progress,message:"正在读取 ISO 并生成 Confluent 发行版与默认 Profile。",profiles:[],startedAt });

const args = ["import"];
if (manifest.customName) args.push("-n",manifest.customName);
args.push(manifest.isoPath);
const child = spawn(osdeploy,args,{ stdio:["ignore","pipe","pipe"] });
let settled = false;

function consume(chunk) {
  output = tail(output + String(chunk));
  const percentages = [...output.matchAll(/(?:^|\s)(\d{1,3})(?:\.\d+)?%/g)];
  const detected = Number(percentages.at(-1)?.[1] || 0);
  const next = detected > 0 ? Math.min(95,Math.max(progress,5 + Math.round(detected * 0.9))) : Math.min(90,progress + 1);
  if (next !== progress) {
    progress = next;
    writeState({ success:true,jobId:manifest.jobId,status:"running",progress,message:"正在解包安装介质并创建 PXE Profile。",profiles:[],startedAt });
  }
}

child.stdout.on("data",consume);
child.stderr.on("data",consume);
child.on("error",(error) => {
  if (settled) return;
  settled = true;
  writeState({ success:true,jobId:manifest.jobId,status:"failed",progress:0,message:`osdeploy 无法启动：${error.message}`,profiles:[],startedAt,finishedAt:new Date().toISOString() });
  try { unlinkSync(manifestPath); } catch { /* 状态文件保留，清单清理失败不覆盖任务结果 */ }
});
child.on("close",(code) => {
  if (settled) return;
  settled = true;
  const finishedAt = new Date().toISOString();
  const after = profileList();
  const created = after.filter((profile) => !before.has(profile));
  const announced = [...output.matchAll(/Deployment profile created:\s*([^\s]+)/gi)].map((match) => match[1]);
  const profiles = [...new Set([...created,...announced])];
  if (code === 0) {
    writeState({ success:true,jobId:manifest.jobId,status:"completed",progress:100,message:profiles.length ? `已生成 Confluent Profile：${profiles.join("、")}` : "ISO 已导入；请刷新 Profile 列表确认生成结果。",profiles,startedAt,finishedAt });
    try { unlinkSync(manifestPath); } catch { /* 状态文件保留，清单清理失败不覆盖任务结果 */ }
    return;
  }
  const detail = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-4).join("；");
  writeState({ success:true,jobId:manifest.jobId,status:"failed",progress:0,message:detail || `osdeploy import 失败（退出码 ${code ?? "未知"}）。`,profiles:[],startedAt,finishedAt });
  try { unlinkSync(manifestPath); } catch { /* 状态文件保留，清单清理失败不覆盖任务结果 */ }
});
