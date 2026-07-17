import type { FastifyInstance } from "fastify";
import { AppError } from "../../shared/errors.js";
import type { WorkbenchRepository } from "./repository.js";
import type { WorkbenchService } from "./service.js";

function text(value: unknown) { return String(value ?? "").trim(); }

function parseCsv(source: unknown) {
  const input = String(source ?? "").replace(/^\ufeff/,"");
  const records:string[][] = []; let row:string[] = []; let field = ""; let quoted = false;
  for (let index=0;index<=input.length;index+=1) {
    const character = input[index] ?? "\n";
    if (quoted) {
      if (character === '"' && input[index+1] === '"') { field += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else field += character;
      continue;
    }
    if (character === '"' && !field) { quoted = true; continue; }
    if (character === ',') { row.push(field.trim()); field=""; continue; }
    if (character === '\n') { row.push(field.trim()); field=""; if (row.some(Boolean)) records.push(row); row=[]; continue; }
    if (character !== '\r') field += character;
  }
  if (quoted) throw new AppError(422,"CSV_INVALID","CSV 文件存在未闭合的引号。");
  const [headers,...rows] = records;
  if (!headers || !rows.length) throw new AppError(422,"CSV_EMPTY","CSV 文件没有可导入的数据行。");
  if (new Set(headers).size !== headers.length) throw new AppError(422,"CSV_HEADERS_DUPLICATE","CSV 表头存在重复列。");
  if (rows.length > 5000) throw new AppError(422,"CSV_TOO_LARGE","单次最多导入 5000 个节点，请按节点组拆分文件。");
  return rows.map((values) => Object.fromEntries(headers.map((header,index) => [header,values[index] || ""])));
}

const aliases:Record<string,string[]> = {
  hostname:["hostname","主机名","节点名称"],purpose:["purpose","用途","角色"],nodeGroups:["nodeGroups","nodeGroup","节点组","分组"],
  ipAddress:["ipAddress","IP地址","IP 地址","规划IP","规划 IP"],pxeMac:["pxeMac","PXE MAC","PXE_MAC","MAC地址","MAC 地址"],
  bmcAddress:["bmcAddress","BMC IP","BMC/IPMI IP","IPMI IP"],bmcUser:["bmcUser","IPMI用户","IPMI user","BMC用户"],bmcPassword:["bmcPassword","IPMI密码","BMC密码"],
  bmcMethod:["bmcMethod","IPMI协议","BMC协议"],bmcPrivilege:["bmcPrivilege","IPMI权限","BMC权限"],bootMode:["bootMode","启动模式"],profileName:["profileName","系统模板","Confluent Profile"]
};

function normalizedRow(row:Record<string,string>) {
  const read = (key:string) => { const alias = aliases[key].find((name) => Object.hasOwn(row,name)); return alias ? row[alias] : ""; };
  return {
    hostname:read("hostname"),purpose:read("purpose"),nodeGroups:read("nodeGroups").split(",").map(text).filter(Boolean),ipAddress:read("ipAddress"),pxeMac:read("pxeMac"),
    bmcAddress:read("bmcAddress"),bmcUser:read("bmcUser"),bmcPassword:read("bmcPassword"),bmcMethod:read("bmcMethod") || "ipmi",bmcPrivilege:read("bmcPrivilege") || "operator",
    bootMode:read("bootMode") || "uefi",profileName:read("profileName")
  };
}

export function registerWorkbenchRoutes(app:FastifyInstance,repository?:WorkbenchRepository,service?:WorkbenchService,resources?:{
  listGroups:()=>Promise<Array<{ id:string;name:string;description:string;memberExpression:string;source:string;syncStatus:string;members:string[] }>>;
  createGroup:(input:{ name:string;description:string;memberExpression:string })=>Promise<unknown>;
}) {
  if (!repository || !service || !resources) return;
  app.get("/api/v2/platform/workflows",async () => ({ success:true,workflows:await repository.listWorkflows() }));
  app.post("/api/v2/platform/workflows",async (request,reply) => {
    const value = (request.body || {}) as Record<string,unknown>; const name=text(value.name); const type=text(value.type);
    if (!name || !["new_cluster","add_nodes","reinstall_upgrade"].includes(type)) throw new AppError(422,"WORKFLOW_VALIDATION_FAILED","工作流名称或部署场景不正确。");
    const workflow = await repository.createWorkflow({ name,type:type as "new_cluster" | "add_nodes" | "reinstall_upgrade",createdBy:request.session?.user || "unknown" });
    return reply.code(201).send({ success:true,message:"部署工作流已创建。",workflow });
  });
  app.put<{ Params:{ id:string } }>("/api/v2/platform/workflows/:id",async (request,reply) => {
    const workflow = await repository.updateWorkflow(request.params.id,(request.body || {}) as Record<string,unknown>);
    return reply.code(workflow ? 200 : 404).send({ success:Boolean(workflow),message:workflow ? "部署工作流已更新。" : "部署工作流不存在。",workflow });
  });
  app.get("/api/v2/platform/node-groups",async () => ({ success:true,groups:(await resources.listGroups()).map((group) => ({ id:group.id,name:group.name,purpose:group.description,memberExpression:group.memberExpression,builtin:group.source === "confluent",syncStatus:group.syncStatus,assignedNodes:group.members })) }));
  app.post("/api/v2/platform/node-groups/bulk",async (request) => {
    const names = Array.isArray((request.body as { names?:unknown[] })?.names) ? (request.body as { names:unknown[] }).names.map(text).filter(Boolean) : [];
    const current = new Set((await resources.listGroups()).map((group) => group.name)); let created=0;
    for (const name of names) {
      if (!/^[a-z0-9]+$/.test(name)) throw new AppError(422,"GROUP_NAME_INVALID",`节点组 ${name} 只能由小写字母和数字组成。`);
      if (current.has(name)) continue;
      await resources.createGroup({ name,description:"批量导入时创建",memberExpression:"" }); current.add(name); created += 1;
    }
    return { success:true,message:`已新增 ${created} 个节点组。`,created };
  });
  app.get("/api/v2/platform/node-plans",async () => ({ success:true,nodes:await repository.listNodePlans() }));
  app.post("/api/v2/platform/node-plans",async (request,reply) => {
    const node = await service.create((request.body || {}) as Record<string,unknown>,request.principal?.username || request.session?.user || "unknown");
    return reply.code(201).send({ success:true,message:"节点已写入 Confluent 和 PostgreSQL。",node });
  });
  app.post("/api/v2/platform/node-plans/import",async (request,reply) => {
    const value = (request.body || {}) as Record<string,unknown>;
    const rows = parseCsv(value.csv).map(normalizedRow);
    const issues:Array<{ row:number;message:string }> = [];
    const missingGroups = new Set<string>();
    const seen = { hostname:new Map<string,number>(),ipAddress:new Map<string,number>(),pxeMac:new Map<string,number>(),bmcAddress:new Map<string,number>() };
    const checked:Record<string,unknown>[] = [];
    for (let index=0;index<rows.length;index+=1) {
      const rowNumber=index+2;
      try {
        const preview = await service.preflight(rows[index]); checked.push(preview.node as unknown as Record<string,unknown>);
        preview.missingGroups.forEach((name) => missingGroups.add(name));
        preview.conflicts.forEach((conflict) => issues.push({ row:rowNumber,message:conflict.message }));
        for (const field of Object.keys(seen) as Array<keyof typeof seen>) {
          const raw = text((preview.node as unknown as Record<string,unknown>)[field]); if (!raw) continue;
          const first=seen[field].get(raw); if (first) issues.push({ row:rowNumber,message:`${field} 与第 ${first} 行重复。` }); else seen[field].set(raw,rowNumber);
        }
      } catch (error) { issues.push({ row:rowNumber,message:error instanceof Error ? error.message : "节点数据校验失败。" }); }
    }
    if (issues.length) throw new AppError(409,"IMPORT_CREATE_ONLY_CONFLICT","检测到冲突，冲突行未写入数据库。",{ conflicts:issues });
    const preview = checked.slice(0,100).map((row,index) => ({ row:index+2,...row,bmcCredentialProvided:Boolean(row.bmcUser && row.bmcPassword),rootCredentialProvided:true }));
    if (value.execute !== true) return { success:true,count:rows.length,confirmText:String(rows.length),missingGroups:[...missingGroups],preview };
    if (missingGroups.size) throw new AppError(422,"RESOURCE_GROUPS_MISSING","请先创建缺失节点组。",{ missingGroups:[...missingGroups] });
    if (text(value.confirmText) !== String(rows.length)) throw new AppError(422,"IMPORT_CONFIRMATION_INVALID",`请输入节点数量 ${rows.length} 确认导入。`);
    const imported:string[]=[];
    for (let index=0;index<rows.length;index+=1) {
      try {
        const node=await service.create(rows[index],request.principal?.username || request.session?.user || "unknown");
        imported.push(node.name);
      } catch (error) {
        const failedRow=index+2;
        const reason=error instanceof Error ? error.message : "节点写入失败。";
        throw new AppError(
          502,
          "IMPORT_PARTIAL_FAILURE",
          `已成功新增 ${imported.length} 个节点，第 ${failedRow} 行写入失败；请修正后仅重新导入未成功的节点。`,
          { imported,failedRow,failedNode:rows[index]?.hostname || "",reason }
        );
      }
    }
    return reply.code(201).send({ success:true,message:`已新增 ${imported.length} 个节点，未覆盖任何已有数据。`,count:imported.length,nodes:imported });
  });
}
