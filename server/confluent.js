function unique(values) {
  return Array.from(new Set(values.filter(Boolean)));
}

function requireNodeName(value) {
  const nodeName = String(value || "").trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,62}$/.test(nodeName)) {
    throw new Error("节点名称格式不正确。");
  }
  return nodeName;
}

export function upsertManagedBlock(content, name, body) {
  const start = `# BEGIN CONFLUENT-UI ${name}`;
  const end = `# END CONFLUENT-UI ${name}`;
  const block = `${start}\n${body.trim()}\n${end}`;
  const pattern = new RegExp(`${start.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${end.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "g");
  const source = String(content || "").trimEnd();
  return `${pattern.test(source) ? source.replace(pattern, block) : `${source}\n\n${block}`.trim()}\n`;
}

export function buildProfileBaselineFiles(input = {}) {
  const syncfiles = upsertManagedBlock(input.syncfiles, "HOSTS-SYNC", "/etc/hosts");
  const firstbootCustom = upsertManagedBlock(input.firstbootCustom, "NODE-BASELINE", String.raw`
deploy_manager=$(awk '/^deploy_server: / {print $2; exit}' /etc/confluent/confluent.deploycfg)
if [ -n "$deploy_manager" ]; then
    cat > /etc/rsyslog.d/60-confluent-manager.conf <<EOF
*.* action(type="omfwd" target="$deploy_manager" port="514" protocol="tcp" action.resumeRetryCount="-1" queue.type="linkedList" queue.filename="confluent-forward")
EOF
    systemctl enable --now rsyslog
fi
if command -v chronyc >/dev/null 2>&1; then
    systemctl enable --now chronyd
    chronyc makestep || true
fi`);
  const yumRepo = String.raw`
deploy_profile=$(awk '/^deploy_profile: / {print $2; exit}' /etc/confluent/confluent.deploycfg)
if [ -n "$deploy_manager" ] && [ -n "$deploy_profile" ]; then
    repo_url="https://$deploy_manager/confluent-public/os/$deploy_profile/distribution"
    if curl -kfs --connect-timeout 5 "$repo_url/.treeinfo" -o /dev/null; then
        cat > /etc/yum.repos.d/confluent-local.repo <<EOF
[confluent-local]
name=Confluent local installation repository
baseurl=$repo_url
enabled=1
gpgcheck=0
sslverify=0
EOF
    fi
fi`;
  const firstbootWithRepo = upsertManagedBlock(firstbootCustom, "LOCAL-YUM-REPOSITORY", yumRepo);
  return { syncfiles, firstbootCustom: firstbootWithRepo };
}

export function buildNodeWritePlan(input, options = {}) {
  const nodeName = requireNodeName(input.nodeName);
  const groups = unique([...(input.groups || []), "everything"]);
  const attrs = [
    `groups=${groups.join(",")}`,
    "net.bootable=True",
    `net.hwaddr=${String(input.mac || "").trim().toLowerCase()}`,
    `net.ipv4_address=${String(input.ip || "").trim()}`,
    `net.ipv4_method=${String(input.netMethod || "static").trim()}`
  ];
  if (!options.identityOnly) {
    attrs.splice(1, 0, `deployment.pendingprofile=${String(input.profile || "").trim()}`, `deployment.useinsecureprotocols=${String(input.bootProtocol || "firmware").trim()}`);
  }
  if (input.gateway) attrs.push(`net.ipv4_gateway=${String(input.gateway).trim()}`);
  attrs.push(`net.hostname=${String(input.hostname || nodeName).trim()}`);
  if (input.ntpServers) attrs.push(`ntp.servers=${String(input.ntpServers).trim()}`);
  if (input.sshTrustNodes) attrs.push(`ssh.trustnodes=${String(input.sshTrustNodes).trim()}`);
  if (input.bmcAddress) attrs.push(`hardwaremanagement.manager=${String(input.bmcAddress).trim()}`);
  if (input.bmcMethod) attrs.push(`hardwaremanagement.method=${String(input.bmcMethod).trim()}`);
  if (input.bmcPrivilege) attrs.push(`custom.hardwaremanagementprivilege=${String(input.bmcPrivilege).trim().toLowerCase()}`);
  const secretAttributes = [
    input.hasRootPassword ? "crypted.rootpassword" : "",
    input.hasBmcUser ? "bmcuser" : "",
    input.hasBmcPassword ? "bmcpass" : ""
  ].filter(Boolean);
  return {
    command: options.exists ? "nodeattrib" : "nodedefine",
    args: [nodeName, ...attrs],
    attrs,
    secretAttributes
  };
}

export function buildDiscoveryAssignPlan(input = {}) {
  const nodeName = requireNodeName(input.nodeName);
  const selectors = [
    ["-s", String(input.serial || "").trim()],
    ["-u", String(input.uuid || "").trim()],
    ["-e", String(input.mac || "").trim().toLowerCase()]
  ].filter(([, value]) => value);
  if (!selectors.length) throw new Error("发现候选必须提供序列号、UUID 或 MAC 地址。");
  if (selectors.length > 1) throw new Error("序列号、UUID 和 MAC 只能选择一种作为绑定标识。");
  return { command: "nodediscover", args: ["assign", selectors[0][0], selectors[0][1], "-n", nodeName] };
}

export function validateConfirmedAction(input, target) {
  return input?.execute === true && String(input.confirmText || "") === String(target || "");
}

export function buildProfileUrlChecks({ bootIpxe = "", installConfig = "" } = {}) {
  const variables = {};
  for (const match of String(bootIpxe).matchAll(/^set\s+([A-Za-z0-9_-]+)\s+(\S+)\s*$/gm)) {
    variables[match[1]] = match[2];
  }
  let bootBody = String(bootIpxe).replace(/^set\s+[A-Za-z0-9_-]+\s+\S+\s*$/gm, "");
  for (const [name, value] of Object.entries(variables)) {
    bootBody = bootBody.replaceAll(`\${${name}}`, value);
  }
  const combined = `${bootBody}\n${installConfig}`;
  const urls = [];
  for (const match of combined.matchAll(/https?:\/\/[^\s"'<>]+/gi)) {
    const url = match[0].replace(/[),;]+$/, "");
    if (/\$[A-Za-z_{]/.test(url)) continue;
    if (!urls.includes(url)) urls.push(url);
  }
  return urls;
}
