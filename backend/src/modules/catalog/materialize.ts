import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { AppError } from "../../shared/errors.js";
import type { InstallerType } from "./installer-types.js";

type Template = {
  id: string;
  name: string;
  version: number;
  profileName: string;
  installerType: InstallerType;
  timezone: string;
  partitioning: string;
  packages: string[];
  services: string[];
  syncFiles: string[];
  customConfig: string;
};

type Repository = {
  getMaterialization: (id: string) => Promise<{
    template: Template;
    targetNodes?: string[];
    scripts: Array<{ slug: string; language: string; stage: string; sortOrder: number; content: string; checksum: string; targetMode?: string; nodes?: string[]; scopes?: string[] }>;
  } | null>;
  recordMaterialization: (id: string, input: {
    deploymentProfileName: string;
    installerType: InstallerType;
    status: "ready" | "failed";
    manifest: Record<string,unknown>;
    backupPath?: string;
    errorMessage?: string;
  }) => Promise<unknown>;
  listStaleTemplateIds?: () => Promise<string[]>;
  findTemplateByDeploymentProfile?: (profileName: string) => Promise<{ id: string; status: string } | null>;
  markScriptPolicySync?: (status: "pending" | "synced" | "failed", errorMessage?: string) => Promise<void>;
};

type AgentResult = { success?: boolean; backup?: string; profile?: string };
type Agent = { execute: <T>(payload: { action: "materialize"; target: string }) => Promise<T> };

export function deploymentProfileName(sourceProfile: string, templateName: string, version: number) {
  const slug = templateName.toLowerCase().replace(/[^a-z0-9_.-]+/g,"-").replace(/^-+|-+$/g,"") || "template";
  const suffix = `-${slug}-v${Math.max(1,version)}`;
  const candidate = `${sourceProfile}${suffix}`;
  if (candidate.length <= 72) return candidate;
  const hash = createHash("sha256").update(candidate).digest("hex").slice(0,8);
  const compactSuffix = `-${slug.slice(0,20)}-${hash}-v${Math.max(1,version)}`;
  return `${sourceProfile.slice(0,72 - compactSuffix.length)}${compactSuffix}`;
}

export function createTemplateMaterializeService(input: { repository: Repository; agent: Agent; manifestDirectory: string }) {
  let refreshRun: Promise<{ total: number; refreshed: string[]; failures: Array<{ templateId: string; message: string }> }> | null = null;
  let refreshRequested = false;

  async function manifest(templateId: string) {
    const selected = await input.repository.getMaterialization(templateId);
    if (!selected) throw new AppError(404,"INSTALL_TEMPLATE_NOT_FOUND","安装模板不存在。");
    const template = selected.template;
    if (!template.profileName) throw new AppError(422,"INSTALL_TEMPLATE_IMAGE_MISSING","安装模板没有有效的基础系统镜像。");
    return {
      id: randomUUID(),
      templateId: template.id,
      templateVersion: template.version,
      sourceProfile: template.profileName,
      deploymentProfile: deploymentProfileName(template.profileName,template.name,template.version),
      installerType: template.installerType,
      generatedAt: new Date().toISOString(),
      timezone: template.timezone,
      partitioning: template.partitioning,
      packages: template.packages,
      services: template.services,
      customConfig: template.customConfig,
      syncFiles: template.syncFiles,
      targetNodes: selected.targetNodes || [],
      scripts: selected.scripts
    };
  }

  async function execute(templateId: string) {
    const value = await manifest(templateId);
      const finalPath = path.join(input.manifestDirectory,`${value.id}.json`);
      const temporaryPath = `${finalPath}.${process.pid}.tmp`;
      await mkdir(input.manifestDirectory,{ recursive: true, mode: 0o700 });
      await writeFile(temporaryPath,JSON.stringify(value),{ mode: 0o600, flag: "wx" });
      await rename(temporaryPath,finalPath);
      try {
        const result = await input.agent.execute<AgentResult>({ action: "materialize", target: value.id });
        await input.repository.recordMaterialization(templateId,{
          deploymentProfileName:value.deploymentProfile,installerType:value.installerType,status:"ready",
          manifest:{ ...value,scripts:value.scripts.map(({ content: _content,...script }) => script) },backupPath:String(result.backup || "")
        });
      } catch (error) {
        await input.repository.recordMaterialization(templateId,{
          deploymentProfileName:value.deploymentProfile,installerType:value.installerType,status:"failed",
          manifest:{ ...value,scripts:value.scripts.map(({ content: _content,...script }) => script) },
          errorMessage:error instanceof Error ? error.message : "部署 Profile 生成失败"
        }).catch(() => undefined);
        throw error;
      } finally {
        await rm(finalPath,{ force: true }).catch(() => undefined);
        await rm(temporaryPath,{ force: true }).catch(() => undefined);
      }
    return { ...value, scripts: value.scripts.map(({ content: _content, ...script }) => script) };
  }

  async function refreshStaleProfiles() {
    refreshRequested = true;
    if (refreshRun) return refreshRun;
    refreshRun = (async () => {
      const refreshed = new Set<string>();
      const failures: Array<{ templateId: string; message: string }> = [];
      let forcedTemplateIds: string[] = [];
      while (true) {
        refreshRequested = false;
        const staleTemplateIds = await input.repository.listStaleTemplateIds?.() || [];
        const templateIds = Array.from(new Set([...forcedTemplateIds,...staleTemplateIds]));
        forcedTemplateIds = [];
        for (const templateId of templateIds) {
          try {
            await execute(templateId);
            refreshed.add(templateId);
          } catch (error) {
            failures.push({ templateId,message:error instanceof Error ? error.message : "部署 Profile 刷新失败" });
          }
        }
        if (failures.length) {
          const message = failures.map((item) => `${item.templateId}: ${item.message}`).join("；");
          await input.repository.markScriptPolicySync?.("failed",message);
          throw new AppError(502,"SCRIPT_POLICY_APPLY_FAILED",`脚本策略已保存，但有 ${failures.length} 个部署 Profile 刷新失败。`,{ refreshed:Array.from(refreshed),failures });
        }
        if (refreshRequested) {
          // A policy may change while an earlier manifest is being written. The
          // earlier write can clear the stale flag, so rerun every Profile
          // touched by this flight from the newest policy snapshot.
          forcedTemplateIds = Array.from(refreshed);
          continue;
        }
        await input.repository.markScriptPolicySync?.("synced","");
        if (!refreshRequested) return { total:refreshed.size,refreshed:Array.from(refreshed),failures };
      }
    })();
    try {
      return await refreshRun;
    } finally {
      refreshRun = null;
    }
  }

  return {
    async preview(templateId: string) {
      const value = await manifest(templateId);
      return { ...value, scripts: value.scripts.map(({ content: _content, ...script }) => script) };
    },
    execute,
    refreshStaleProfiles,
    async ensureProfileCurrent(profileName: string) {
      const selected = await input.repository.findTemplateByDeploymentProfile?.(profileName);
      if (!selected) return { managed:false,refreshed:false,templateId:"" };
      if (!["stale","failed"].includes(selected.status)) return { managed:true,refreshed:false,templateId:selected.id };
      await execute(selected.id);
      const remaining = await input.repository.listStaleTemplateIds?.() || [];
      if (!remaining.length) await input.repository.markScriptPolicySync?.("synced","");
      return { managed:true,refreshed:true,templateId:selected.id };
    }
  };
}

export type TemplateMaterializeService = ReturnType<typeof createTemplateMaterializeService>;
