import { describe, expect, it } from "vitest";
import { nodeImportRowsToCsv, nodeImportTemplateCsv, parseNodeImportCsv } from "./nodeImport";

describe("节点 CSV", () => {
  it("下载的是空白导入模板而不是当前节点列表", () => {
    const template = nodeImportTemplateCsv();
    expect(template).toBe("主机名,用途,节点组,规划IP,PXE MAC,BMC/IPMI IP,IPMI用户,IPMI密码,IPMI协议,IPMI权限,启动模式");
    expect(parseNodeImportCsv(template)).toEqual([]);
  });

  it("解析带逗号节点组和中英文表头", () => {
    const rows = parseNodeImportCsv('\ufeff主机名,用途,节点组,规划IP,PXE MAC,BMC/IPMI IP,IPMI用户,IPMI密码,IPMI协议,IPMI权限,启动模式\r\ngpu001,GPU,"gpu,hpc,all",203.0.113.10,02:00:00:aa:bb:01,203.0.113.110,ADMIN,bmc-secret,ipmi,administrator,uefi\r\n');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ row: 2, hostname: "gpu001", nodeGroups: "gpu,hpc,all", bmcUser: "ADMIN", bmcPassword: "bmc-secret" });
  });

  it("重新生成 CSV 时正确转义且保留暂存凭据", () => {
    const source = '主机名,用途,节点组,规划IP,PXE MAC,BMC/IPMI IP,IPMI用户,IPMI密码,IPMI协议,IPMI权限,启动模式\nnode01,"GPU, 计算",gpu,203.0.113.10,02:00:00:aa:bb:01,203.0.113.110,ADMIN,bmc-secret,ipmi,operator,uefi';
    const rows = parseNodeImportCsv(source);
    expect(parseNodeImportCsv(nodeImportRowsToCsv(rows))[0]).toEqual(rows[0]);
  });
});
