export type NodeImportRow = {
  row: number;
  hostname: string;
  purpose: string;
  nodeGroups: string;
  ipAddress: string;
  pxeMac: string;
  bmcAddress: string;
  bmcUser: string;
  bmcPassword: string;
  bmcMethod: string;
  bmcPrivilege: string;
  bootMode: string;
};

const headers = ["主机名", "用途", "节点组", "规划IP", "PXE MAC", "BMC/IPMI IP", "IPMI用户", "IPMI密码", "IPMI协议", "IPMI权限", "启动模式"];
const aliases: Record<keyof Omit<NodeImportRow, "row">, string[]> = {
  hostname: ["主机名", "节点名称", "hostname"], purpose: ["用途", "角色", "purpose"], nodeGroups: ["节点组", "分组", "nodeGroups", "nodeGroup"],
  ipAddress: ["规划IP", "规划 IP", "IP地址", "IP 地址", "ipAddress"], pxeMac: ["PXE MAC", "PXE_MAC", "MAC地址", "pxeMac"],
  bmcAddress: ["BMC/IPMI IP", "IPMI IP", "BMC IP", "bmcAddress"], bmcUser: ["IPMI用户", "IPMI user", "BMC用户", "bmcUser"],
  bmcPassword: ["IPMI密码", "BMC密码", "bmcPassword"],
  bmcMethod: ["IPMI协议", "BMC协议", "bmcMethod"], bmcPrivilege: ["IPMI权限", "BMC权限", "bmcPrivilege"], bootMode: ["启动模式", "bootMode"]
};

function parseCells(csv: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < csv.length; index += 1) {
    const char = csv[index];
    if (char === '"') {
      if (quoted && csv[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(cell); cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && csv[index + 1] === "\n") index += 1;
      row.push(cell); cell = "";
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
    } else cell += char;
  }
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

function csvCell(value: unknown) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function parseNodeImportCsv(csv: string): NodeImportRow[] {
  const rows = parseCells(csv.replace(/^\ufeff/, ""));
  if (rows.length < 2) return [];
  const header = rows[0].map((value) => value.trim());
  const read = (values: string[], key: keyof Omit<NodeImportRow, "row">) => {
    const column = aliases[key].map((name) => header.indexOf(name)).find((index) => index >= 0);
    return column === undefined ? "" : String(values[column] || "").trim();
  };
  return rows.slice(1).map((values, index) => ({
    row: index + 2,
    hostname: read(values, "hostname"), purpose: read(values, "purpose"), nodeGroups: read(values, "nodeGroups"), ipAddress: read(values, "ipAddress"),
    pxeMac: read(values, "pxeMac").toLowerCase(), bmcAddress: read(values, "bmcAddress"), bmcUser: read(values, "bmcUser"), bmcPassword: read(values, "bmcPassword"),
    bmcMethod: read(values, "bmcMethod") || "ipmi", bmcPrivilege: read(values, "bmcPrivilege") || "operator",
    bootMode: (read(values, "bootMode") || "uefi").toLowerCase()
  })).filter((row) => Object.values(row).some((value) => typeof value === "string" && value.trim()));
}

export function nodeImportRowsToCsv(rows: NodeImportRow[]) {
  const keys: Array<keyof Omit<NodeImportRow, "row">> = ["hostname", "purpose", "nodeGroups", "ipAddress", "pxeMac", "bmcAddress", "bmcUser", "bmcPassword", "bmcMethod", "bmcPrivilege", "bootMode"];
  return [headers.join(","), ...rows.map((row) => keys.map((key) => csvCell(row[key])).join(","))].join("\r\n");
}

export function nodeImportTemplateCsv() {
  return nodeImportRowsToCsv([]);
}

export function downloadCsv(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([`\ufeff${content}`], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = filename; anchor.click(); URL.revokeObjectURL(url);
}
