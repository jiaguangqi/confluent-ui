import { randomUUID } from "node:crypto";
import { mkdir, readdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { AppError } from "../../shared/errors.js";

export type IsoCandidate = {
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
};

export type IsoBrowserEntry = {
  path: string;
  name: string;
  type: "directory" | "iso";
  size: number;
  modifiedAt: string;
};

export type IsoBrowserListing = {
  success: true;
  directory: string;
  parent: string | null;
  entries: IsoBrowserEntry[];
};

export type IsoPreflight = {
  success: true;
  ready: boolean;
  isoPath: string;
  isoName: string;
  isoSize: number;
  detectedDistribution: string;
  detectedCategory: string;
  targetDirectory: string;
  availableBytes: number;
  requiredBytes: number;
  errors: string[];
  warnings: string[];
  confirmText: string;
};

export type IsoImportState = {
  success: true;
  jobId: string;
  status: "queued" | "running" | "completed" | "failed";
  progress: number;
  message: string;
  profiles: string[];
  startedAt?: string;
  finishedAt?: string;
};

type IsoImportAgent = {
  execute<T>(payload: { action: "iso-browser-list" | "iso-import-check" | "iso-import-start" | "iso-import-status"; target: string }): Promise<T>;
};

type IsoImportJob = {
  id: string;
  isoPath: string;
  customName: string;
  status: string;
  progress: number;
  message: string;
};

type IsoImportRepository = {
  findActiveIsoImportJob: (isoPath?: string) => Promise<IsoImportJob | null>;
  createIsoImportJob: (input: { isoPath: string; customName: string; createdBy: string }) => Promise<IsoImportJob>;
  getIsoImportJob: (id: string) => Promise<IsoImportJob | null>;
  updateIsoImportJob: (id: string, input: { status: IsoImportState["status"]; progress: number; message: string; profiles?: string[] }) => Promise<void>;
};

async function existingRoots(roots: string[]) {
  const result: string[] = [];
  for (const root of roots) {
    try { result.push(await realpath(root)); }
    catch { /* 管理员配置但尚未创建的目录不参与本次扫描 */ }
  }
  return result;
}

function isWithinRoot(target: string,root: string) {
  return root === path.parse(root).root ? target.startsWith(root) : target === root || target.startsWith(`${root}${path.sep}`);
}

async function requireAllowedIso(requested: string, roots: string[]) {
  if (!path.isAbsolute(requested) || path.extname(requested).toLowerCase() !== ".iso") {
    throw new AppError(422,"ISO_PATH_INVALID","请选择白名单目录中的 ISO 文件。");
  }
  const [target,allowedRoots] = await Promise.all([
    realpath(requested).catch(() => { throw new AppError(422,"ISO_NOT_FOUND","ISO 文件不存在或不可读取。"); }),
    existingRoots(roots)
  ]);
  if (!allowedRoots.some((root) => isWithinRoot(target,root))) {
    throw new AppError(403,"ISO_PATH_FORBIDDEN","ISO 文件不在管理员允许导入的目录中。");
  }
  const info = await stat(target);
  if (!info.isFile()) throw new AppError(422,"ISO_NOT_FILE","选择的路径不是普通文件。");
  return { target,info };
}

async function discoverIsoCandidates(roots: string[]) {
  const candidates: IsoCandidate[] = [];
  const queue = (await existingRoots(roots)).map((root) => ({ directory:root,depth:0 }));
  while (queue.length && candidates.length < 100) {
    const current = queue.shift()!;
    const entries = await readdir(current.directory,{ withFileTypes:true }).catch(() => []);
    for (const entry of entries) {
      const file = path.join(current.directory,entry.name);
      if (entry.isDirectory() && current.depth < 2) {
        queue.push({ directory:file,depth:current.depth + 1 });
        continue;
      }
      if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".iso") continue;
      const info = await stat(file).catch(() => null);
      if (!info) continue;
      candidates.push({ path:file,name:entry.name,size:info.size,modifiedAt:info.mtime.toISOString() });
      if (candidates.length >= 100) break;
    }
  }
  return candidates.sort((left,right) => right.modifiedAt.localeCompare(left.modifiedAt));
}

export function createIsoImportService(input: {
  agent: IsoImportAgent;
  repository: IsoImportRepository;
  libraryPath: string;
  scanPaths: string[];
  browserRoots: string[];
  manifestDirectory: string;
}) {
  if (!path.isAbsolute(input.libraryPath)) throw new Error("默认 ISO 库必须使用绝对路径。");
  const scanPaths = input.scanPaths.filter(path.isAbsolute);
  const browserRoots = input.browserRoots.filter(path.isAbsolute);
  const allowedIsoRoots = [...new Set([...scanPaths,...browserRoots])];
  if (!scanPaths.length) throw new Error("ISO 扫描目录不能为空。");
  if (!browserRoots.length) throw new Error("ISO 文件浏览范围不能为空。");

  async function preflight(isoPath: string) {
    const { target } = await requireAllowedIso(isoPath,allowedIsoRoots);
    return input.agent.execute<IsoPreflight>({ action:"iso-import-check",target });
  }

  return {
    async discover() {
      const [candidates,activeJob] = await Promise.all([
        discoverIsoCandidates(scanPaths),
        input.repository.findActiveIsoImportJob()
      ]);
      return { candidates,scanPaths,libraryPath:input.libraryPath,browserRoots,activeJob };
    },
    async browse(directory?: string) {
      const target = String(directory || input.libraryPath).trim();
      if (!path.isAbsolute(target) || target.split(path.sep).includes("..")) {
        throw new AppError(422,"ISO_BROWSER_PATH_INVALID","请选择服务器上的有效目录。");
      }
      const listing = await input.agent.execute<IsoBrowserListing>({ action:"iso-browser-list",target:path.normalize(target) });
      return { ...listing,libraryPath:input.libraryPath,browserRoots };
    },
    preflight,
    async start(value: { isoPath: string; customName?: string; confirmText: string; createdBy: string }) {
      const checked = await preflight(value.isoPath);
      if (!checked.ready) throw new AppError(409,"ISO_IMPORT_BLOCKED",checked.errors.join("；") || "ISO 预检未通过。",{ preflight:checked });
      const customName = String(value.customName || "").trim().toLowerCase();
      if (customName && !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(customName)) {
        throw new AppError(422,"ISO_DISTRIBUTION_NAME_INVALID","自定义发行版名称只能包含小写字母、数字、点、下划线和连字符。");
      }
      const confirmText = customName || checked.confirmText;
      if (value.confirmText.trim() !== confirmText) throw new AppError(422,"ISO_IMPORT_CONFIRMATION_MISMATCH",`请输入 ${confirmText} 确认导入。`);
      const active = await input.repository.findActiveIsoImportJob(checked.isoPath);
      if (active) throw new AppError(409,"ISO_IMPORT_ALREADY_RUNNING","该 ISO 已有导入任务正在执行。",{ jobId:active.id });

      const job = await input.repository.createIsoImportJob({ isoPath:checked.isoPath,customName,createdBy:value.createdBy });
      const manifestId = randomUUID();
      await mkdir(input.manifestDirectory,{ recursive:true,mode:0o700 });
      const manifestPath = path.join(input.manifestDirectory,`${manifestId}.json`);
      try {
        await writeFile(manifestPath,`${JSON.stringify({ version:1,manifestId,jobId:job.id,isoPath:checked.isoPath,customName,createdAt:new Date().toISOString() },null,2)}\n`,{ encoding:"utf8",mode:0o600,flag:"wx" });
        await input.agent.execute<IsoImportState>({ action:"iso-import-start",target:manifestId });
        await input.repository.updateIsoImportJob(job.id,{ status:"running",progress:2,message:"ISO 已通过预检，正在生成 Confluent Profile。" });
      } catch (error) {
        await input.repository.updateIsoImportJob(job.id,{ status:"failed",progress:0,message:error instanceof Error ? error.message : "ISO 导入任务启动失败。" });
        throw error;
      }
      return { jobId:job.id,status:"running" as const,progress:2,message:"ISO 导入任务已启动。",profiles:[] as string[] };
    },
    async status(jobId: string) {
      if (!/^[0-9a-f-]{36}$/.test(jobId)) throw new AppError(422,"ISO_IMPORT_JOB_INVALID","ISO 导入任务标识格式不正确。");
      const job = await input.repository.getIsoImportJob(jobId);
      if (!job || job.status === "cancelled") throw new AppError(404,"ISO_IMPORT_JOB_NOT_FOUND","ISO 导入任务不存在。");
      const state = await input.agent.execute<IsoImportState>({ action:"iso-import-status",target:jobId });
      await input.repository.updateIsoImportJob(jobId,{ status:state.status,progress:state.progress,message:state.message,profiles:state.profiles });
      return state;
    }
  };
}

export type IsoImportService = ReturnType<typeof createIsoImportService>;
