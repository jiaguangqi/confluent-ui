export type BuiltinBaseline = {
  slug: string;
  name: string;
  stage: "post" | "firstboot";
  description: string;
  riskLevel: "medium" | "high";
  sortOrder: number;
  defaultForTemplates: boolean;
  content: string;
};

const clusterSecurity = `#!/bin/bash
set -euo pipefail

log_file=/var/log/confluent/cluster-security-baseline.log
mkdir -p "$(dirname "$log_file")"
exec > >(tee -a "$log_file") 2>&1

echo "confluent-ui: applying cluster security compatibility baseline"

if [ -e /etc/selinux/config ] || command -v getenforce >/dev/null 2>&1; then
  if [ -e /etc/selinux/config ]; then
    if grep -q '^SELINUX=' /etc/selinux/config; then
      sed -ri 's/^SELINUX=.*/SELINUX=disabled/' /etc/selinux/config
    else
      printf '\nSELINUX=disabled\n' >> /etc/selinux/config
    fi
  fi
  command -v setenforce >/dev/null 2>&1 && setenforce 0 || true
  if command -v grubby >/dev/null 2>&1; then
    grubby --update-kernel=ALL --args='selinux=0 enforcing=0'
  fi
  echo "confluent-ui: SELinux policy set to disabled"
else
  echo "confluent-ui: SELinux is not installed; skipped"
fi

if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files firewalld.service --no-legend 2>/dev/null | grep -q '^firewalld.service'; then
  systemctl stop firewalld.service || true
  systemctl disable firewalld.service || true
  systemctl mask firewalld.service || true
  echo "confluent-ui: firewalld disabled and masked"
else
  echo "confluent-ui: firewalld is not installed; skipped"
fi

mkdir -p /var/lib/confluent-ui
cat > /var/lib/confluent-ui/security-baseline.status <<'EOF'
selinux=disabled
firewalld=disabled
EOF

echo "confluent-ui: cluster security compatibility baseline completed"
`;

const sshTrustValidation = `#!/bin/bash
set -euo pipefail

log_file=/var/log/confluent/ssh-trust-validation.log
mkdir -p "$(dirname "$log_file")"
exec > >(tee -a "$log_file") 2>&1

echo "confluent-ui: validating Confluent SSH host trust"

sshd_config_ok=0
for config in /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf; do
  [ -r "$config" ] || continue
  if grep -Eiq '^[[:space:]]*HostbasedAuthentication[[:space:]]+yes([[:space:]]|$)' "$config"; then
    sshd_config_ok=1
    break
  fi
done

if [ "$sshd_config_ok" -ne 1 ]; then
  echo "confluent-ui: HostbasedAuthentication is not enabled; Confluent setupssh did not complete" >&2
  exit 20
fi

for trust_file in /etc/ssh/shosts.equiv /root/.shosts; do
  if [ ! -s "$trust_file" ]; then
    echo "confluent-ui: required trust file is missing or empty: $trust_file" >&2
    exit 21
  fi
done

if [ ! -s /root/.ssh/authorized_keys ]; then
  echo "confluent-ui: root authorized_keys is missing or empty" >&2
  exit 22
fi

if command -v sshd >/dev/null 2>&1; then
  sshd -t
fi

mkdir -p /var/lib/confluent-ui
printf 'ssh_host_trust=ready\n' > /var/lib/confluent-ui/ssh-trust.status
echo "confluent-ui: Confluent SSH host trust is ready"
`;

const hpcComputeTuning = `#!/bin/bash
set -euo pipefail

log_file=/var/log/confluent/hpc-compute-tuning.log
mkdir -p "$(dirname "$log_file")"
exec > >(tee -a "$log_file") 2>&1

install_tuned() {
  command -v tuned-adm >/dev/null 2>&1 && return 0
  if command -v dnf >/dev/null 2>&1; then dnf -y install tuned
  elif command -v yum >/dev/null 2>&1; then yum -y install tuned
  elif command -v apt-get >/dev/null 2>&1; then apt-get update && DEBIAN_FRONTEND=noninteractive apt-get -y install tuned
  elif command -v zypper >/dev/null 2>&1; then zypper --non-interactive install tuned
  else echo "confluent-ui: no supported package manager found for tuned" >&2; return 1
  fi
}

install_tuned
mkdir -p /etc/tuned/confluent-hpc-compute
cat > /etc/tuned/confluent-hpc-compute/tuned.conf <<'EOF'
[main]
summary=Confluent HPC compute baseline
include=throughput-performance

[cpu]
governor=performance
energy_perf_bias=performance
min_perf_pct=100

[sysctl]
kernel.numa_balancing=0
kernel.sched_autogroup_enabled=0
vm.swappiness=1
vm.zone_reclaim_mode=0
EOF

systemctl enable --now tuned.service
tuned-adm profile confluent-hpc-compute
tuned-adm active
mkdir -p /var/lib/confluent-ui
printf 'tuning=confluent-hpc-compute\n' > /var/lib/confluent-ui/performance-baseline.status
`;

const aiComputeTuning = `#!/bin/bash
set -euo pipefail

log_file=/var/log/confluent/ai-compute-tuning.log
mkdir -p "$(dirname "$log_file")"
exec > >(tee -a "$log_file") 2>&1

install_tuned() {
  command -v tuned-adm >/dev/null 2>&1 && return 0
  if command -v dnf >/dev/null 2>&1; then dnf -y install tuned
  elif command -v yum >/dev/null 2>&1; then yum -y install tuned
  elif command -v apt-get >/dev/null 2>&1; then apt-get update && DEBIAN_FRONTEND=noninteractive apt-get -y install tuned
  elif command -v zypper >/dev/null 2>&1; then zypper --non-interactive install tuned
  else echo "confluent-ui: no supported package manager found for tuned" >&2; return 1
  fi
}

install_tuned
base_profile=throughput-performance
if tuned-adm list 2>/dev/null | grep -q 'accelerator-performance'; then
  base_profile=accelerator-performance
fi
mkdir -p /etc/tuned/confluent-ai-compute
cat > /etc/tuned/confluent-ai-compute/tuned.conf <<EOF
[main]
summary=Confluent AI and GPU compute baseline
include=$base_profile

[cpu]
governor=performance
energy_perf_bias=performance
min_perf_pct=100

[sysctl]
kernel.numa_balancing=0
vm.swappiness=1
vm.zone_reclaim_mode=0
vm.max_map_count=262144
EOF

systemctl enable --now tuned.service
tuned-adm profile confluent-ai-compute
tuned-adm active
mkdir -p /var/lib/confluent-ui
printf 'tuning=confluent-ai-compute\n' > /var/lib/confluent-ui/performance-baseline.status
`;

export const BUILTIN_BASELINES: readonly BuiltinBaseline[] = [
  {
    slug: "cluster-security-baseline",
    name: "集群安全兼容基线",
    stage: "post",
    description: "安装完成、首次启动前禁用 SELinux 和 firewalld；适用于采用内网边界防护的 HPC/AI 集群。",
    riskLevel: "high",
    sortOrder: 100,
    defaultForTemplates: true,
    content: clusterSecurity
  },
  {
    slug: "confluent-ssh-trust-validation",
    name: "Confluent SSH 互信核验",
    stage: "firstboot",
    description: "核验 Confluent setupssh 已完成主机证书、root 公钥和节点信任配置，不分发私钥。",
    riskLevel: "medium",
    sortOrder: 120,
    defaultForTemplates: true,
    content: sshTrustValidation
  },
  {
    slug: "hpc-compute-tuning",
    name: "HPC 计算节点调优",
    stage: "firstboot",
    description: "面向 CPU/MPI 计算节点启用性能 governor、关闭自动 NUMA 平衡并降低交换倾向；需按模板或节点组分配。",
    riskLevel: "high",
    sortOrder: 300,
    defaultForTemplates: false,
    content: hpcComputeTuning
  },
  {
    slug: "ai-compute-tuning",
    name: "AI/GPU 计算节点调优",
    stage: "firstboot",
    description: "面向 GPU 训练与推理节点启用 accelerator/throughput tuned 基线；需按模板或节点组分配。",
    riskLevel: "high",
    sortOrder: 310,
    defaultForTemplates: false,
    content: aiComputeTuning
  }
] as const;

export const BUILTIN_BASELINE_SEED = "2026-07-system-baselines-v3";
