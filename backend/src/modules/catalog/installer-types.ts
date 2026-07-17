export const installerTypes = ["kickstart", "autoinstall", "autoyast", "preseed", "weasel"] as const;

export type InstallerType = typeof installerTypes[number];

export function installerTypeForFamily(family: string): InstallerType {
  const normalized = family.trim().toLowerCase();
  if (normalized === "ubuntu") return "autoinstall";
  if (["sles", "suse", "opensuse"].includes(normalized)) return "autoyast";
  if (normalized === "debian") return "preseed";
  if (["vmware", "esxi"].includes(normalized)) return "weasel";
  return "kickstart";
}

export function installerLabel(type: InstallerType) {
  return {
    kickstart: "Kickstart",
    autoinstall: "Ubuntu Autoinstall",
    autoyast: "AutoYaST",
    preseed: "Debian Preseed",
    weasel: "VMware Kickstart"
  }[type];
}

export function installerPublisherReady(type: InstallerType) {
  return type === "kickstart" || type === "autoinstall" || type === "weasel";
}

export function defaultPartitioning(type: InstallerType) {
  if (type === "autoinstall") return 'layout:\n  name: lvm\n  match:\n    path: "%%INSTALLDISK%%"';
  if (type === "autoyast") return "<partitioning config:type=\"list\">\n</partitioning>";
  if (type === "preseed") return "d-i partman-auto/method string lvm";
  return "clearpart --all --initlabel\nignoredisk --only-use %%INSTALLDISK%%\nautopart --nohome";
}

export function validateInstallerConfiguration(input: {
  installerType: InstallerType;
  partitioning: string;
  packages: string[];
  services: string[];
  customConfig: string;
}) {
  const errors: string[] = [];
  const { installerType, partitioning, packages, services, customConfig } = input;
  if (!partitioning.trim()) errors.push("必须设置磁盘分区策略。");
  if (!packages.length) errors.push("必须至少选择一个软件包或软件包组。");
  if (services.some((service) => !/^[a-zA-Z0-9@_.-]{1,128}$/.test(service))) errors.push("服务名只能包含字母、数字、点、下划线、连字符和 @。");
  if (installerType === "kickstart" || installerType === "weasel") {
    if (!/(?:^|\n)\s*(?:autopart|part\s|partition\s|clearpart\s)/i.test(partitioning)) errors.push("Kickstart 分区策略至少需要包含 autopart、part、partition 或 clearpart 指令。");
    if (/rootpw\s+[^-]/i.test(customConfig)) errors.push("Kickstart 补充内容中不能写入明文 root 密码。");
  } else if (installerType === "autoinstall") {
    if (!/(?:^|\n)\s*(?:layout|config)\s*:/m.test(partitioning)) errors.push("Ubuntu 存储策略必须包含 layout: 或 config: 配置。");
    if (/\b(?:identity|password)\s*:/i.test(customConfig)) errors.push("Autoinstall 补充内容中不能写入身份或明文密码配置。");
  } else if (installerType === "autoyast" && !/<[^>]+>/.test(partitioning)) {
    errors.push("AutoYaST 分区策略必须是 XML 配置片段。");
  } else if (installerType === "preseed" && !/^d-i\s+/m.test(partitioning)) {
    errors.push("Debian Preseed 分区策略必须包含 d-i 指令。");
  }
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:password|passwd|secret|token)\s*[=:]\s*\S+/i.test(customConfig)) errors.push("安装器补充内容疑似包含凭据或私钥，请改用 Confluent 受保护属性。");
  return errors;
}
