# PXE 安装系统基线策略

## 设计原则

系统基线采用“项目内置脚本定义 + PostgreSQL 版本记录 + 模板/节点组分配 + Confluent Profile 物化”的方式管理。这样既能保证新模板有统一默认值，又能让管理员在脚本仓库中查看、创建版本、调整分配或删除，不把关键配置隐藏在后端代码里。

## 默认基线

| 脚本 | 阶段 | 默认绑定 | 作用 |
| --- | --- | --- | --- |
| `cluster-security-baseline` | `post` | 所有安装模板 | 首次启动前设置 `SELINUX=disabled`、写入内核参数并禁用、屏蔽 firewalld |
| `confluent-ssh-trust-validation` | `firstboot` | 所有安装模板 | 核验 Confluent `setupssh.sh` 生成的主机证书、root 公钥和节点信任文件；不复制私钥，不重启 SSH 服务 |
| `hpc-compute-tuning` | `firstboot` | 不自动绑定 | CPU/MPI 计算节点的 tuned、CPU governor、NUMA 和交换参数 |
| `ai-compute-tuning` | `firstboot` | 不自动绑定 | GPU/AI 节点的 accelerator/throughput tuned 与虚拟内存参数 |

## 为什么性能调优不全局默认

HPC/AI 调优与节点用途和硬件有关。计算节点、GPU 节点、登录节点、管理节点、存储节点和虚拟化测试节点不能使用同一组性能参数。因此项目只把调优脚本作为内置模板提供，管理员需要在“模板仓库 → 脚本策略 → 分配策略”中按安装模板、节点组或节点分配。

建议分配方式：

- CPU、MPI、HPC 计算节点：分配 `hpc-compute-tuning`；
- GPU、AI 训练/推理节点：分配 `ai-compute-tuning`；
- 管理、登录、存储节点：保留操作系统或厂商推荐 tuned 配置，另建专用脚本；
- VMware 测试节点：默认保留 `virtual-guest`，除非测试目标就是验证计算节点调优。

## SSH 互信说明

Confluent 在系统安装阶段通过 Profile 自带的 `prechroot.sh` 调用 `setupssh.sh`，配置主机证书和 Hostbased Authentication。`ssh.trustnodes` 为空时默认信任全部受管节点，也可设置为指定 noderange。平台新增的脚本只做核验，不分发 root 私钥。

## 存量节点

Profile 中的 `post.d` 和 `firstboot.d` 脚本主要影响后续 PXE 安装或重装。存量节点需要通过批量运维显式执行相应脚本。SELinux 在运行中只能切换为 Permissive；写入 `selinux=0 enforcing=0` 后需要重启一次，`getenforce` 才会显示 Disabled。

## 操作入口

1. 打开“模板仓库 → 脚本策略 → 脚本仓库”查看内置脚本。
2. 打开“分配策略”，将 HPC/AI 调优脚本分配给对应模板或节点组。
3. 返回安装模板，执行“物化脚本”，确认后写入 Confluent Profile。
4. 先对测试节点执行一次 PXE 重装，检查 `/var/log/confluent/` 和 `/var/lib/confluent-ui/*.status`。
