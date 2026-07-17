import { createHash } from "node:crypto";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { AppError } from "../../shared/errors.js";
import type { CatalogRepository, ImageInput, ImageUpdateInput, ScriptBindingInput, ScriptInput, ScriptPolicyInput, TemplateInput } from "./repository.js";
import type { TemplateMaterializeService } from "./materialize.js";
import type { IsoImportService } from "./iso-import.js";
import { installerLabel, installerPublisherReady, installerTypes, validateInstallerConfiguration, type InstallerType } from "./installer-types.js";

function body(request: FastifyRequest) { return (request.body || {}) as Record<string, unknown>; }
function text(value: unknown) { return String(value ?? "").trim(); }
function strings(value: unknown) { return Array.isArray(value) ? value.map(text).filter(Boolean) : []; }
function uniqueStrings(value: unknown) { return Array.from(new Set(strings(value))); }

function imageInput(value: Record<string, unknown>): ImageInput {
  const input = { name: text(value.name), osFamily: text(value.osFamily), version: text(value.version), arch: text(value.arch), sourcePath: text(value.sourcePath), profileName: text(value.profileName), checksum: text(value.checksum) };
  if (Object.values(input).slice(0,6).some((item) => !item)) throw new AppError(422,"IMAGE_VALIDATION_FAILED","镜像名称、系统、版本、架构、来源和 Confluent Profile 均为必填项。");
  return input;
}

export function templateInput(value: Record<string, unknown>): TemplateInput {
  const installerType = text(value.installerType) as InstallerType;
  const input: TemplateInput = {
    name: text(value.name), imageId: text(value.imageId), installerType, timezone: text(value.timezone),
    partitioning: text(value.partitioning), packages: strings(value.packages), services: strings(value.services), syncFiles: strings(value.syncFiles),
    customConfig: text(value.customConfig)
  };
  const errors: string[] = [];
  if (!input.name) errors.push("模板名称不能为空。");
  if (!input.imageId) errors.push("必须选择一个基础系统镜像。");
  if (!installerTypes.includes(installerType)) errors.push("安装器类型不受支持。");
  if (!input.timezone) errors.push("必须设置操作系统时区。");
  if (input.timezone && !/^[A-Za-z_+-]+(?:\/[A-Za-z0-9_+.-]+)+$/.test(input.timezone)) errors.push("时区必须使用 Area/Location 格式，例如 Asia/Shanghai。");
  if (input.syncFiles.some((file) => !/^\/[a-zA-Z0-9_./-]{1,255}$/.test(file))) errors.push("同步文件必须使用不含空格的绝对路径。");
  if (installerTypes.includes(installerType)) errors.push(...validateInstallerConfiguration({ ...input, installerType, customConfig: input.customConfig || "" }));
  if (errors.length) throw new AppError(422,"TEMPLATE_VALIDATION_FAILED",errors.join("；"));
  return input;
}

function cloneTemplateName(value: Record<string, unknown>) {
  const name = text(value.name);
  if (!name) throw new AppError(422,"INSTALL_TEMPLATE_NAME_REQUIRED","副本名称不能为空。");
  if (name.length > 120) throw new AppError(422,"INSTALL_TEMPLATE_NAME_TOO_LONG","副本名称不能超过 120 个字符。");
  return name;
}

function validateScript(value: Record<string, unknown>) {
  const language = text(value.language) as ScriptInput["language"];
  const content = String(value.content ?? "");
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!text(value.name)) errors.push("脚本名称不能为空。");
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(text(value.slug))) errors.push("脚本标识只能包含小写字母、数字和连字符。");
  if (!["bash","python"].includes(language)) errors.push("脚本语言只支持 Bash 或 Python。");
  if (!["pre","post","firstboot"].includes(text(value.stage))) errors.push("脚本阶段不正确。");
  if (!content.trim()) errors.push("脚本内容不能为空。");
  if (/rm\s+-[^\n]*r[^\n]*f|shutil\.rmtree/i.test(content)) warnings.push("脚本包含递归删除操作，发布前必须人工复核。");
  if (/mkfs\.|wipefs|dd\s+if=/i.test(content)) warnings.push("脚本包含磁盘破坏性操作，只能作为高风险脚本使用。");
  if (/\b(?:password|passwd|secret|token)\s*=\s*['\"][^'\"]+['\"]/i.test(content)) warnings.push("脚本疑似包含硬编码凭据，请改用参数或受保护属性。");
  if (!errors.length) {
    const checked = language === "bash"
      ? spawnSync("/bin/bash",["-n"],{ input: content, encoding: "utf8", timeout: 5000 })
      : spawnSync("python3",["-c","import sys; compile(sys.stdin.read(), '<script>', 'exec')"],{ input: content, encoding: "utf8", timeout: 5000 });
    if (checked.error) errors.push(`无法运行${language === "bash" ? " Bash" : " Python"}语法检查。`);
    else if (checked.status !== 0) errors.push(String(checked.stderr || "脚本语法检查失败。").trim());
  }
  if (errors.length) throw new AppError(422,"SCRIPT_VALIDATION_FAILED",errors.join("；"),{ errors,warnings });
  return { language,content,warnings };
}

function scriptInput(value: Record<string, unknown>): ScriptInput {
  const checked = validateScript(value);
  return {
    slug: text(value.slug), name: text(value.name), category: text(value.category) === "prescript" ? "prescript" : "postscript",
    language: checked.language, stage: text(value.stage) as ScriptInput["stage"], description: text(value.description), content: checked.content,
    checksum: createHash("sha256").update(checked.content).digest("hex"), timeoutSeconds: Number(value.timeoutSeconds || 900),
    riskLevel: ["low","medium","high"].includes(text(value.riskLevel)) ? text(value.riskLevel) as ScriptInput["riskLevel"] : "medium",
    validation: { warnings: checked.warnings }
  };
}

function scriptPolicyInput(value: Record<string, unknown>): ScriptPolicyInput {
  const name = text(value.name);
  const scopeType = text(value.scopeType) as ScriptPolicyInput["scopeType"];
  const priority = Number(value.priority ?? 100);
  const scripts = Array.isArray(value.scripts) ? value.scripts.map((item,index) => {
    const selected = (item || {}) as Record<string,unknown>;
    return {
      scriptId:text(selected.scriptId),versionId:text(selected.versionId),
      sortOrder:Number(selected.sortOrder ?? (index + 1) * 100),
      params:selected.params && typeof selected.params === "object" ? selected.params as Record<string,unknown> : {}
    };
  }) : [];
  const errors: string[] = [];
  if (name.length < 2 || name.length > 80) errors.push("策略名称需为 2 至 80 个字符。");
  if (!["global","group","node"].includes(scopeType)) errors.push("脚本作用范围不正确。");
  if (!Number.isInteger(priority) || priority < 0 || priority > 9999) errors.push("策略优先级必须是 0 至 9999 的整数。");
  if (!scripts.length) errors.push("至少选择一个已发布脚本。");
  if (scripts.some((item) => !item.scriptId || !item.versionId)) errors.push("脚本或已发布版本信息不完整。");
  if (new Set(scripts.map((item) => item.scriptId)).size !== scripts.length) errors.push("同一策略不能重复选择同一脚本。");
  const groupNames = uniqueStrings(value.groupNames);
  const nodeNames = uniqueStrings(value.nodeNames);
  const excludedNodeNames = uniqueStrings(value.excludedNodeNames);
  if (scopeType === "global" && (groupNames.length || nodeNames.length || excludedNodeNames.length)) errors.push("全局默认策略不能设置范围对象。");
  if (scopeType !== "global" && !groupNames.length && !nodeNames.length) errors.push("指定范围策略至少选择一个节点组或节点。");
  if (nodeNames.some((node) => excludedNodeNames.includes(node))) errors.push("同一节点不能同时包含和排除。");
  if (errors.length) throw new AppError(422,"SCRIPT_POLICY_VALIDATION_FAILED",errors.join("；"),{ errors });
  return {
    name,description:text(value.description),scopeType,priority,enabled:value.enabled !== false,
    groupNames,nodeNames,excludedNodeNames,scripts
  };
}

async function allowedRoot(requested: string, roots: string[]) {
  const rootPaths: string[] = [];
  for (const root of roots) { try { rootPaths.push(await realpath(root)); } catch { /* 不存在的白名单目录不参与匹配 */ } }
  const target = await realpath(requested).catch(() => { throw new AppError(422,"SCRIPT_PATH_NOT_FOUND","脚本路径不存在或不可读取。"); });
  if (!rootPaths.some((root) => target === root || target.startsWith(`${root}${path.sep}`))) throw new AppError(403,"SCRIPT_PATH_FORBIDDEN","脚本路径不在管理员配置的白名单中。");
  return target;
}

async function scanScripts(requested: string, roots: string[]) {
  const start = await allowedRoot(requested,roots);
  const queue = [start];
  const files: Array<{ path: string; name: string; language: "bash" | "python"; size: number; modifiedAt: string }> = [];
  while (queue.length && files.length < 200) {
    const directory = queue.shift()!;
    for (const entry of await readdir(directory,{ withFileTypes: true })) {
      const file = path.join(directory,entry.name);
      if (entry.isDirectory()) { queue.push(file); continue; }
      if (!entry.isFile()) continue;
      const info = await stat(file);
      if (info.size > 1024 * 1024) continue;
      const firstLine = (await readFile(file,"utf8").catch(() => "")).split("\n",1)[0];
      files.push({ path: file, name: entry.name, language: /python/.test(firstLine) || file.endsWith(".py") ? "python" : "bash", size: info.size, modifiedAt: info.mtime.toISOString() });
      if (files.length >= 200) break;
    }
  }
  return files;
}

function isHttps(request: FastifyRequest) {
  return request.protocol === "https" || String(request.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
}

export function registerCatalogRoutes(app: FastifyInstance, repository?: CatalogRepository, options: { scanPaths?: string[]; materialize?: TemplateMaterializeService; isoImport?: IsoImportService } = {}) {
  if (!repository) return;
  app.get("/api/v2/platform/iso-imports/candidates", async () => {
    if (!options.isoImport) throw new AppError(503,"ISO_IMPORT_UNAVAILABLE","ISO 导入服务尚未配置。");
    return { success:true,...await options.isoImport.discover() };
  });
  app.get<{ Querystring: { path?: string } }>("/api/v2/platform/iso-imports/browser", async (request) => {
    if (!options.isoImport) throw new AppError(503,"ISO_IMPORT_UNAVAILABLE","ISO 导入服务尚未配置。");
    return options.isoImport.browse(text(request.query.path));
  });
  app.post("/api/v2/platform/iso-imports/preflight", async (request) => {
    if (!options.isoImport) throw new AppError(503,"ISO_IMPORT_UNAVAILABLE","ISO 导入服务尚未配置。");
    return { success:true,preflight:await options.isoImport.preflight(text(body(request).isoPath)) };
  });
  app.post("/api/v2/platform/iso-imports", async (request,reply) => {
    if (!options.isoImport) throw new AppError(503,"ISO_IMPORT_UNAVAILABLE","ISO 导入服务尚未配置。");
    if (!isHttps(request)) throw new AppError(426,"HTTPS_REQUIRED","ISO 导入只能通过 HTTPS 执行。");
    const value = body(request);
    const job = await options.isoImport.start({ isoPath:text(value.isoPath),customName:text(value.customName),confirmText:text(value.confirmText),createdBy:request.session?.user || "unknown" });
    return reply.code(202).send({ success:true,message:"ISO 导入任务已启动。",job });
  });
  app.get<{ Params: { id: string } }>("/api/v2/platform/iso-imports/:id", async (request) => {
    if (!options.isoImport) throw new AppError(503,"ISO_IMPORT_UNAVAILABLE","ISO 导入服务尚未配置。");
    return { success:true,job:await options.isoImport.status(request.params.id) };
  });
  app.get("/api/v2/platform/images", async () => ({ success: true, images: await repository.listImages() }));
  app.post("/api/v2/platform/images", async (request,reply) => { const image = await repository.createImage(imageInput(body(request))); return reply.code(201).send({ success: true, message: "系统镜像已注册。", image }); });
  app.put<{ Params: { id: string } }>("/api/v2/platform/images/:id", async (request,reply) => {
    const image = await repository.updateImage(request.params.id,imageInput(body(request)) as ImageUpdateInput);
    return reply.code(image ? 200 : 404).send({ success:Boolean(image),message:image ? "系统镜像信息已更新；Confluent Profile 文件未被修改。" : "系统镜像记录不存在。",image });
  });
  app.delete<{ Params: { id: string } }>("/api/v2/platform/images/:id", async (request,reply) => {
    const deleted = await repository.deleteImage(request.params.id); return reply.code(deleted ? 200 : 404).send({ success: deleted, message: deleted ? "镜像记录已删除；Confluent Profile 未被修改。" : "镜像记录不存在。" });
  });
  app.get("/api/v2/platform/templates", async () => ({ success: true, templates: await repository.listTemplates() }));
  app.post("/api/v2/platform/templates", async (request,reply) => { const template = await repository.createTemplate(templateInput(body(request))); return reply.code(201).send({ success: true, message: "安装模板草稿已创建。", template }); });
  app.post<{ Params: { id: string } }>("/api/v2/platform/templates/:id/clone", async (request,reply) => {
    const template = await repository.cloneTemplate(request.params.id,cloneTemplateName(body(request)));
    return reply.code(template ? 201 : 404).send({ success:Boolean(template),message:template ? "安装模板副本已创建为草稿。" : "安装模板不存在。",template });
  });
  app.put<{ Params: { id: string } }>("/api/v2/platform/templates/:id", async (request,reply) => {
    const template = await repository.updateTemplate(request.params.id,templateInput(body(request))); return reply.code(template ? 200 : 404).send({ success: Boolean(template), message: template ? "安装模板已更新并创建新草稿版本；重新发布后才会用于 PXE。" : "安装模板不存在。", template });
  });
  app.delete<{ Params: { id: string } }>("/api/v2/platform/templates/:id", async (request,reply) => {
    const deleted = await repository.deleteTemplate(request.params.id); return reply.code(deleted ? 200 : 404).send({ success: deleted, message: deleted ? "安装模板已删除；Confluent Profile 未被修改。" : "安装模板不存在。" });
  });
  app.post<{ Params: { id: string } }>("/api/v2/platform/templates/:id/materialize", async (request,reply) => {
    if (!options.materialize) throw new AppError(503,"MATERIALIZE_UNAVAILABLE","模板物化服务尚未配置。");
    const value = body(request); const preview = await options.materialize.preview(request.params.id);
    if (!installerPublisherReady(preview.installerType)) throw new AppError(422,"INSTALLER_PUBLISHER_NOT_READY",`${installerLabel(preview.installerType)} 发布器尚未通过当前 Confluent 环境验证，请先保留为草稿。`);
    if (value.execute !== true || text(value.confirmText) !== preview.deploymentProfile) {
      const guardedCount = preview.scripts.filter((script) => script.targetMode === "nodes").length;
      const targetNodeCount = Array.isArray(preview.targetNodes) ? preview.targetNodes.length : 0;
      const guardedText = guardedCount ? `，其中 ${guardedCount} 个脚本会按节点白名单执行` : "";
      const nodeText = targetNodeCount ? `，覆盖 ${targetNodeCount} 个已登记节点` : "";
      return { success: true, executed: false, message: `将复制基础 Profile ${preview.sourceProfile}，生成独立部署 Profile ${preview.deploymentProfile}，并写入 ${installerLabel(preview.installerType)} 安装配置与 ${preview.scripts.length} 个已发布脚本${guardedText}${nodeText}。`, manifest: preview };
    }
    if (!isHttps(request)) throw new AppError(426,"HTTPS_REQUIRED","安装模板发布只能通过 HTTPS 执行。");
    return reply.send({ success: true, executed: true, message: "安装模板已发布为独立 Confluent 部署 Profile。", manifest: await options.materialize.execute(request.params.id) });
  });
  app.get("/api/v2/platform/scripts", async () => ({ success: true, scripts: (await repository.listScripts()).filter(Boolean) }));
  app.post("/api/v2/platform/scripts", async (request,reply) => { const value = scriptInput(body(request)); const script = await repository.createScript(value); return reply.code(201).send({ success: true, message: "脚本草稿已创建。", script, warnings: (value.validation?.warnings || []) }); });
  app.put<{ Params: { id: string } }>("/api/v2/platform/scripts/:id", async (request,reply) => {
    const value = body(request); const script = await repository.updateScript(request.params.id,{ slug: text(value.slug), name: text(value.name), stage: text(value.stage) as ScriptInput["stage"], description: text(value.description) });
    return reply.code(script ? 200 : 404).send({ success: Boolean(script), message: script ? "脚本信息已更新。" : "脚本不存在。", script });
  });
  app.delete<{ Params: { id: string } }>("/api/v2/platform/scripts/:id", async (request,reply) => { const deleted = await repository.deleteScript(request.params.id); return reply.code(deleted ? 200 : 404).send({ success: deleted, message: deleted ? "脚本已删除。" : "脚本不存在。" }); });
  app.get<{ Params: { id: string } }>("/api/v2/platform/scripts/:id/versions", async (request) => ({ success: true, versions: await repository.listScriptVersions(request.params.id) }));
  app.post<{ Params: { id: string } }>("/api/v2/platform/scripts/:id/versions", async (request,reply) => {
    const current = await repository.getScript(request.params.id); if (!current) throw new AppError(404,"SCRIPT_NOT_FOUND","脚本不存在。");
    const value = scriptInput({ ...body(request),name:current.name,slug:current.slug,language:current.language,stage:current.stage });
    const version = await repository.createScriptVersion(request.params.id,value); return reply.code(201).send({ success: true, message: "新脚本版本已创建。", version, warnings: value.validation?.warnings || [] });
  });
  app.post<{ Params: { id: string } }>("/api/v2/platform/scripts/:id/publish", async (request) => {
    const script = await repository.publishScriptVersion(request.params.id,text(body(request).versionId)); if (!script) throw new AppError(422,"SCRIPT_VERSION_NOT_FOUND","待发布版本不存在。");
    return { success: true, message: "脚本版本已发布。", script };
  });
  app.post("/api/v2/platform/scripts/scan", async (request) => ({ success: true, files: await scanScripts(text(body(request).path),options.scanPaths || []), limit: 200 }));
  app.post("/api/v2/platform/scripts/import", async (request,reply) => {
    const value = body(request); const file = await allowedRoot(text(value.path),options.scanPaths || []); const content = await readFile(file,"utf8");
    const input = scriptInput({ ...value,content,language:text(value.language) || (file.endsWith(".py") ? "python" : "bash") });
    const script = await repository.createScript(input); return reply.code(201).send({ success: true, message: "脚本已导入为草稿，请复核后发布。", script, warnings: input.validation?.warnings || [] });
  });
  const refreshScriptPolicies = () => {
    if (!options.materialize) return;
    void options.materialize.refreshStaleProfiles().catch((error) => app.log.error({ err:error },"脚本策略后台应用失败"));
  };
  app.get("/api/v2/platform/script-policies", async () => ({ success:true,policies:await repository.listScriptPolicies() }));
  app.post("/api/v2/platform/script-policies", async (request,reply) => {
    const policy = await repository.createScriptPolicy(scriptPolicyInput(body(request)));
    refreshScriptPolicies();
    return reply.code(201).send({ success:true,message:"脚本策略已保存，正在应用到已发布的部署 Profile。",policy });
  });
  app.put<{ Params: { id: string } }>("/api/v2/platform/script-policies/:id", async (request,reply) => {
    const policy = await repository.updateScriptPolicy(request.params.id,scriptPolicyInput(body(request)));
    if (!policy) return reply.code(404).send({ success:false,message:"脚本策略不存在。",code:"SCRIPT_POLICY_NOT_FOUND" });
    refreshScriptPolicies();
    return reply.send({ success:true,message:"脚本策略已更新，正在应用到已发布的部署 Profile。",policy });
  });
  app.delete<{ Params: { id: string } }>("/api/v2/platform/script-policies/:id", async (request,reply) => {
    const deleted = await repository.deleteScriptPolicy(request.params.id);
    if (!deleted) return reply.code(404).send({ success:false,message:"脚本策略不存在。",code:"SCRIPT_POLICY_NOT_FOUND" });
    refreshScriptPolicies();
    return reply.send({ success:true,message:"脚本策略已删除，正在刷新受影响的部署 Profile。" });
  });
  app.post("/api/v2/platform/script-policies/apply", async (request) => {
    if (!options.materialize) throw new AppError(503,"MATERIALIZE_UNAVAILABLE","部署 Profile 发布服务尚未配置，无法应用脚本策略。");
    if (!isHttps(request)) throw new AppError(426,"HTTPS_REQUIRED","脚本策略应用只能通过 HTTPS 执行。");
    const result = await options.materialize.refreshStaleProfiles();
    return { success:true,message:result.total ? `已刷新 ${result.refreshed.length} 个部署 Profile。` : "脚本策略已是最新状态。",result };
  });
  app.get("/api/v2/platform/script-assignments", async () => ({ success: true, assignments: await repository.listBindings() }));
  app.post("/api/v2/platform/script-assignments", async (request,reply) => { const assignment = await repository.createBinding(body(request) as unknown as ScriptBindingInput); return reply.code(201).send({ success: true, message: "脚本策略已保存。", assignment }); });
  app.put<{ Params: { id: string } }>("/api/v2/platform/script-assignments/:id", async (request,reply) => { const assignment = await repository.updateBinding(request.params.id,body(request) as Partial<ScriptBindingInput>); return reply.code(assignment ? 200 : 404).send({ success: Boolean(assignment), message: assignment ? "脚本分配顺序已更新。" : "脚本分配不存在。", assignment }); });
  app.delete<{ Params: { id: string } }>("/api/v2/platform/script-assignments/:id", async (request,reply) => { const deleted = await repository.deleteBinding(request.params.id); return reply.code(deleted ? 200 : 404).send({ success: deleted, message: deleted ? "脚本分配已删除。" : "脚本分配不存在。" }); });
  app.get("/api/v2/platform/jobs", async () => ({ success: true, jobs: await repository.listJobs() }));
}
