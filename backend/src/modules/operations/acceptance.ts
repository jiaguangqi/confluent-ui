export type DeploymentObservation = {
  phase: "waiting_boot" | "installing" | "verifying" | "failed" | "unknown";
  progress: number;
  message: string;
};

export type InstalledNodeIdentity = {
  hostname: string;
  osId: string;
  versionId: string;
};

const marker = /__CONFLUENT_UI_ACCEPTANCE__\s+hostname=([^\s:]+)\s+id=([^\s:]+)\s+version=([^\s:]+)/i;

export function parseDeploymentObservation(output: string): DeploymentObservation {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const failureLines = lines.filter((line) => {
    const normalized = line
      .replace(/\bno\s+errors?\b/ig, "")
      .replace(/\berrors?\s*[:=]\s*0\b/ig, "")
      .replace(/\b0\s+errors?\b/ig, "")
      .replace(/\berror[- ]free\b/ig, "");
    return /\b(failed|failure|error|exception|aborted)\b/i.test(normalized);
  });
  if (failureLines.length) {
    return { phase:"failed",progress:0,message:"Confluent 报告安装失败，请查看该节点的安装事件和控制台。" };
  }
  if (lines.some((line) => {
    const normalized = line
      .replace(/\bno\s+errors?\b/ig, "")
      .replace(/\berrors?\s*[:=]\s*0\b/ig, "")
      .replace(/\b0\s+errors?\b/ig, "");
    return /\bcompleted\b/i.test(normalized) && !/\b(?:not|never)\s+completed\b/i.test(normalized);
  })) {
    return { phase:"verifying",progress:90,message:"安装器已完成，正在执行节点内验收。" };
  }
  if (lines.some((line) => /\b(installing|postscript|firstboot|packages?|configuration)\b/i.test(line))) {
    return { phase:"installing",progress:60,message:"节点正在安装系统、软件包或执行后置脚本。" };
  }
  if (lines.some((line) => /:\s*pending(?:\s*:|\s*$)/i.test(line) || /\b(waiting|pending|pxe)\b/i.test(line))) {
    return { phase:"waiting_boot",progress:25,message:"部署配置已准备，等待节点进入 PXE 安装。" };
  }
  return { phase:"unknown",progress:20,message:"暂未获得明确安装阶段，Worker 将继续核对。" };
}

export function parseInstalledNodeIdentity(output: string): InstalledNodeIdentity | null {
  const match = output.match(marker);
  if (!match) return null;
  return { hostname:match[1].trim(),osId:match[2].trim().toLowerCase(),versionId:match[3].trim().toLowerCase() };
}

function expectedProfile(profileName: string) {
  const normalized = profileName.toLowerCase();
  const family = ["rhel","rocky","alma","ubuntu","debian","sles"].find((name) => normalized.includes(name)) || "";
  const version = normalized.match(/(?:rhel|rocky|alma|ubuntu|debian|sles)[^0-9]*(\d+)(?:[._-](\d+))?/);
  return { family,version:version ? `${version[1]}${version[2] ? `.${version[2]}` : ""}` : "" };
}

export function validateInstalledNodeIdentity(node: string, profileName: string, identity: InstalledNodeIdentity) {
  if (identity.hostname.split(".",1)[0] !== node.split(".",1)[0]) {
    return { accepted:false,code:"HOSTNAME_MISMATCH",message:`安装后主机名为 ${identity.hostname}，与规划节点 ${node} 不一致。` };
  }
  const expected = expectedProfile(profileName);
  const aliases: Record<string,string[]> = { rhel:["rhel","redhat"],alma:["almalinux","alma"],sles:["sles","suse"] };
  if (expected.family && !(aliases[expected.family] || [expected.family]).includes(identity.osId)) {
    return { accepted:false,code:"OS_FAMILY_MISMATCH",message:`安装后系统为 ${identity.osId} ${identity.versionId}，与 Profile ${profileName} 不一致。` };
  }
  if (expected.version && identity.versionId && !identity.versionId.startsWith(expected.version)) {
    return { accepted:false,code:"OS_VERSION_MISMATCH",message:`安装后版本为 ${identity.versionId}，与 Profile ${profileName} 不一致。` };
  }
  return { accepted:true,code:"ACCEPTED",message:`节点已通过验收：${identity.hostname}，${identity.osId} ${identity.versionId}。` };
}

export function acceptanceShellCommand(node: string) {
  void node;
  return `set -eu; h=$(hostname -s); test -r /etc/os-release; . /etc/os-release; printf '__CONFLUENT_UI_ACCEPTANCE__ hostname=%s id=%s version=%s' "$h" "$ID" "$VERSION_ID"`;
}
