import { isIP } from "node:net";

const interfacePattern = /^[a-zA-Z0-9_.:-]{1,64}$/;

function unique(values) {
  return [...new Set(values)];
}

export function validatePxeDhcpConfig(config, availableInterfaces) {
  const available = unique((availableInterfaces || []).map((item) => String(item || "").trim()).filter(Boolean));
  const interfaces = unique((Array.isArray(config?.interfaces) ? config.interfaces : []).map((item) => String(item || "").trim()).filter(Boolean));
  if (!interfaces.length || interfaces.length > 32 || interfaces.some((item) => !interfacePattern.test(item))) {
    throw new Error("至少选择一张格式正确的 PXE 响应网卡。");
  }
  const unavailable = interfaces.filter((item) => !available.includes(item));
  if (unavailable.length) throw new Error(`网卡 ${unavailable.join("、")} 不存在或不可用于 PXE。`);

  const dnsServers = unique((Array.isArray(config?.dnsServers) ? config.dnsServers : []).map((item) => String(item || "").trim()).filter(Boolean));
  if (dnsServers.length > 8 || dnsServers.some((item) => isIP(item) === 0)) throw new Error("下发 DNS 必须填写有效的 IP 地址。");
  const defaultGateway = String(config?.defaultGateway || "").trim();
  if (defaultGateway && isIP(defaultGateway) !== 4) throw new Error("默认网关必须填写有效的 IPv4 地址。");
  if (typeof config?.enableLegacyPxe !== "boolean" || typeof config?.initializeTftp !== "boolean") {
    throw new Error("Legacy PXE 和 TFTP 初始化选项格式不正确。");
  }
  return {
    interfaces,
    dnsServers,
    defaultGateway,
    enableLegacyPxe: config.enableLegacyPxe,
    initializeTftp: config.initializeTftp
  };
}

export function buildPxeDhcpServiceConfig(current, selectedInterfaces, availableInterfaces) {
  const ignored = unique(availableInterfaces).filter((item) => !selectedInterfaces.includes(item));
  const source = String(current || "").replace(/\r\n/g, "\n");
  const lines = source ? source.replace(/\n+$/, "").split("\n") : [];
  const sectionStart = lines.findIndex((line) => /^\s*\[netboot\]\s*$/i.test(line));
  if (sectionStart < 0) {
    if (lines.length && lines[lines.length - 1] !== "") lines.push("");
    lines.push("[netboot]", `ignorenics=${ignored.join(",")}`);
    return `${lines.join("\n")}\n`;
  }

  let sectionEnd = lines.length;
  for (let index = sectionStart + 1; index < lines.length; index += 1) {
    if (/^\s*\[[^\]]+\]\s*$/.test(lines[index])) {
      sectionEnd = index;
      break;
    }
  }
  const optionIndex = lines.findIndex((line, index) => index > sectionStart && index < sectionEnd && /^\s*ignorenics\s*=/i.test(line));
  const value = `ignorenics=${ignored.join(",")}`;
  if (optionIndex >= 0) lines[optionIndex] = value;
  else lines.splice(sectionStart + 1, 0, value);
  return `${lines.join("\n")}\n`;
}
