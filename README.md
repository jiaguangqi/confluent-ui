# Confluent HPC/AI 集群管理平台

面向 HPC、AI 和大规模裸金属集群的中文部署与运维控制台。平台以 Confluent 为实际执行底座，把节点规划、PXE 装机、安装模板、脚本策略、批量运维、任务跟踪和交付验收整理为可检查、可恢复、可审计的工作流程。

![集群运营总览](docs/design/selected-dashboard-density.png)

## 先看结论

- **Confluent 必须先安装并正常运行。** 本项目管理 Confluent，不替代 Confluent 本身。
- **生产部署由 5 个平台服务组成：** PostgreSQL、特权执行代理、API、任务 Worker、HTTPS 前端。
- **NFS 不是必需服务。** 只有当 ISO、Profile、软件仓库或备份需要共享存储时才按集群方案引入 NFS、Lustre 或对象存储。
- **PXE 相关服务按现场拓扑配置。** DHCP、TFTP、HTTP/HTTPS、DNS、NTP、rsyslog 可能由管理节点、现有基础设施或其他专用服务器提供，不能不做冲突检查就重复部署。
- **生产环境只对管理网开放 HTTPS。** API、PostgreSQL、HTTP 兼容端口都默认只监听 `127.0.0.1`。
- **服务启动不等于生产验收完成。** 正式批量装机前，必须用一台可反复重装的节点完成真实 PXE 小批验证和安装后验收。
- `deploy/configure-test-server.sh` 仅用于隔离验证环境，**禁止在生产环境执行**。生产环境使用 `deploy/install-production.sh`。

## 核心功能

- 集群总览：节点、节点组、角色、镜像、服务、任务、告警和系统盘使用率。
- 资源管理：节点、节点组、角色、IP、PXE MAC、BMC/IPMI、启动模式和运行状态。
- 模板仓库：Confluent Profile、Kickstart、Autoinstall、分区、软件包、服务和同步文件。
- 脚本仓库：前置/后置脚本、版本发布、全局默认策略、节点组策略和节点排除。
- 软件源：系统安装源，以及额外的 YUM、APT、PIP 和 Conda 局域网源。
- 服务配置：Confluent、PXE DHCP、TFTP、内容分发、DNS、NTP、rsyslog 和 PostgreSQL。
- 批量运维：电源控制、PXE 准备、重装、命令和脚本执行、逐节点事件与审计。

## 生产架构

首个生产部署形态是**单管理节点控制平面**。业务节点通过管理网、PXE 网和 BMC 网与管理节点交互；平台数据库不对外开放。

```mermaid
flowchart LR
  U["管理员浏览器"] -->|"HTTPS 4174"| WEB["confluent-ui.service\n静态页面与反向代理"]
  WEB -->|"127.0.0.1:4273"| API["confluent-ui-v2.service\n控制平面 API"]
  API --> PG["confluent-ui-postgresql.service\nPostgreSQL 16"]
  API --> Q["持久化任务队列"]
  W["confluent-ui-worker.service\n任务执行与安装验收"] --> Q
  W --> C["Confluent CLI/API"]
  W --> A["confluent-ui-admin.service\n受限特权代理"]
  A --> S["systemd、配置文件、ISO 与 Profile"]
  C --> N["裸金属或虚拟机节点"]
```

### 平台自身必须部署的服务

| 服务 | 是否必须 | 运行身份 | 监听范围 | 作用 |
| --- | --- | --- | --- | --- |
| `confluent.service` | 是，外部前置条件 | Confluent 安装决定 | 通常含本机 API/PXE 能力 | 节点、组、Profile、部署和硬件管理的实际执行底座 |
| `confluent-ui-postgresql.service` | 是 | rootful Podman | `127.0.0.1:5432` | 保存规划状态、模板、任务、事件、RBAC 和审计 |
| `confluent-ui-admin.service` | 是 | `root` | Unix Socket | 仅执行白名单内的系统配置、服务和文件操作 |
| `confluent-ui-v2.service` | 是 | `confluent-ui:confluent` | `127.0.0.1:4273` | Fastify API、鉴权、事务和业务规则 |
| `confluent-ui-worker.service` | 是 | `confluent-ui:confluent` | 无外部端口 | 领取持久化任务、调用 Confluent、记录逐节点事件并执行安装验收 |
| `confluent-ui.service` | 是 | `confluent-ui:confluent` | HTTPS `0.0.0.0:4174`；HTTP `127.0.0.1:4173` | 提供 Web UI，并把 `/api/v2` 反向代理到 API |

`confluent-ui.service` 和 `confluent-ui-v2.service` 不是重复服务：前者是浏览器入口，后者是内部 API；Worker 负责长任务，特权代理负责必须由 root 完成的受控动作。

### PXE 与集群基础设施服务

| 服务 | 生产必要性 | 说明 |
| --- | --- | --- |
| DHCP/ProxyDHCP | PXE 必须，但可由现有 DHCP 提供 | 上线前必须检查同网段 DHCP 冲突、地址范围、网关、DNS 和启动文件 |
| TFTP | Legacy PXE 常用；纯 UEFI HTTP/iPXE 方案可不需要 | 是否启用取决于固件和 Confluent Profile |
| HTTP/HTTPS 内容分发 | PXE 安装必须 | 分发内核、initrd、Kickstart/Autoinstall、系统包和脚本 |
| DNS | 强烈建议 | 用于管理节点和业务节点名称解析；也可以接入已有企业 DNS |
| NTP/chrony | 强烈建议 | 保证管理节点和计算节点时间一致，避免日志、认证和作业异常 |
| rsyslog | 推荐 | 集中收集安装和运行日志，便于定位批量部署问题 |
| NFS/Lustre/对象存储 | 条件需要 | 仅在镜像、软件仓库、备份或集群业务需要共享存储时使用，不是 Web 平台硬依赖 |

## 生产环境前置条件

### 1. 管理节点

建议使用独立的 RHEL/Rocky Linux 8 或 9 x86_64 管理节点，并满足：

- root 或具备完整 `sudo` 权限的部署账号；
- systemd、Podman、OpenSSL、curl、tar；
- Node.js 20 或更高版本，且 `node`、`npm` 位于 `/usr/bin/node`、`/usr/bin/npm`；
- Confluent 已安装，`confluent.service` 正常；
- `/opt/confluent/bin/nodelist` 可执行，存在 `confluent` 用户组；
- 管理节点 FQDN、可信 TLS 证书和私钥；
- 已规划管理网、PXE 网、业务网和 BMC 网的路由与访问控制；
- 已准备 PostgreSQL 16 容器镜像，或允许从指定镜像仓库拉取。

基础检查：

```bash
node --version
npm --version
podman --version
systemctl is-active confluent.service
/opt/confluent/bin/nodelist everything
```

Node.js 版本不足时，应从企业软件源或发行版受支持模块安装 Node.js 20。不要在生产节点使用来路不明的安装脚本。

### 2. 容量规划

以下仅是小规模起步建议，实际容量按节点数、任务保留期、ISO 数量和软件源规模测算：

| 路径 | 建议起步容量 | 内容 |
| --- | ---: | --- |
| `/var/lib/confluent-ui/postgresql` | 20–50 GiB | 平台数据库、任务和审计 |
| `/var/lib/confluent-ui/iso` | 每个 ISO 预留 10–20 GiB | 待导入的完整安装 ISO |
| `/var/lib/confluent/public/os` | 每个 Profile 预留 15–30 GiB | Confluent 可部署镜像和安装源 |
| `/opt/confluent-script-library` | 1–5 GiB | 前置/后置脚本 |
| `/opt/confluent-backups/confluent-ui` | 至少容纳 2 个完整恢复点 | PostgreSQL、配置和必要文件备份 |
| `/var/log/confluent-nodes` | 按节点数和保留期确定 | 安装与节点日志 |

生产环境应为数据库、Profile、ISO、仓库和日志设置独立告警阈值。不要把活动中的 PostgreSQL 数据目录当普通文件直接打包备份。

### 3. 端口与访问控制

平台自身只需要向管理网开放一个入口：

| 方向 | 端口 | 要求 |
| --- | --- | --- |
| 管理员浏览器 → 管理节点 | TCP `4174` | 必须，HTTPS，仅允许管理网或堡垒机 |
| 管理节点本机 | TCP `4173` | 仅回环，禁止对外 |
| 管理节点本机 | TCP `4273` | 仅回环，禁止对外 |
| 管理节点本机 | TCP `5432` | 仅回环，禁止对外 |
| 平台 → Confluent 本机 API | TCP `4005` | 默认仅本机；是否需要认证由 Confluent 配置决定 |

PXE、DNS、NTP、日志和 BMC 端口必须按现场方案放行。常见端口包括 DHCP UDP 67/68、ProxyDHCP UDP 4011、TFTP UDP 69、内容分发 TCP 80/443、DNS TCP/UDP 53、NTP UDP 123、rsyslog TCP/UDP 514、IPMI UDP 623 和 Redfish TCP 443。**不要不加区分地开放整张表；以实际启用服务和网络边界为准。**

## 部署方式 A：一键安装或升级

推荐使用仓库提供的生产安装器。它适合人工执行，也适合纳入企业内部自动化平台。

### 1. 准备代码和 PostgreSQL 镜像

将经过验收的发布包上传到管理节点并解压，例如：

```bash
tar -xf confluent-ui-<version>.tar.gz
cd confluent-ui-<version>
```

在线环境可以预拉取镜像：

```bash
sudo podman pull docker.io/library/postgres:16
```

离线环境可以在联网机器导出，再传到管理节点：

```bash
# 联网机器
podman pull docker.io/library/postgres:16
podman save -o postgres-16.tar docker.io/library/postgres:16

# 生产管理节点
sudo podman load -i postgres-16.tar
sudo podman images
```

如果企业使用内部镜像仓库或镜像 ID，安装时通过 `--postgres-image` 指定，脚本不会强制访问公网。

### 2. 只做生产预检

先执行预检，不写入系统：

```bash
sudo bash deploy/install-production.sh \
  --preflight-only \
  --ui-url https://<管理节点FQDN>:4174 \
  --confluent-public-os-url https://<管理节点FQDN>/confluent-public/os \
  --tls-cert /root/tls/fullchain.pem \
  --tls-key /root/tls/private.key \
  --postgres-image docker.io/library/postgres:16
```

预检会验证：

- Node.js/npm 路径和版本；
- Podman 与 PostgreSQL 镜像；
- Confluent 服务、用户组和 CLI；
- TLS 证书有效期、证书与私钥是否匹配；
- UI 地址、安装源地址和端口参数。

### 3. 执行首次安装

```bash
sudo bash deploy/install-production.sh \
  --ui-url https://<管理节点FQDN>:4174 \
  --confluent-public-os-url https://<管理节点FQDN>/confluent-public/os \
  --tls-cert /root/tls/fullchain.pem \
  --tls-key /root/tls/private.key \
  --postgres-image docker.io/library/postgres:16
```

确认检查结果后输入 `yes`。无人值守场景可以增加 `--yes`，但必须先单独执行并通过 `--preflight-only`。

脚本会自动完成：

1. 把代码复制到 `/opt/confluent-ui-releases/<时间戳>`；
2. 安装依赖，执行测试和前后端构建；
3. 创建最小权限用户、数据目录、日志目录和 TLS 目录；
4. 生成 PostgreSQL 密码、会话密钥和首次管理员密码；
5. 写入 root 所有、权限为 `0600` 的环境文件；
6. 安装并启动 PostgreSQL、特权代理、API、Worker 和 HTTPS 前端；
7. 自动执行 PostgreSQL migration；
8. 执行服务状态、健康接口和登录 smoke test；
9. 输出访问地址、发布目录和初始管理员密码文件位置。

首次管理员信息：

```text
账号：admin
密码：由安装器随机生成，保存在 /root/confluent-ui-initial-password
```

该文件仅 root 可读。首次登录并建立正式管理员账户后，应把密码存入企业密码系统并删除临时明文文件。

### 4. 安装器不会做什么

为避免误伤生产网络，安装器**不会**自动：

- 修改 firewalld、交换机、路由或 VLAN；
- 新建或覆盖现有 DHCP/DNS/NTP 配置；
- 自动开机、重启或重装任何节点；
- 删除 ISO、Profile、脚本、软件源或旧数据库；
- 把代码推送到 GitHub；
- 把验证环境配置直接复制到生产环境。

## 部署方式 B：由 Codex 接入环境协助部署

如果由 Codex 或其他工程师远程完成部署，请先提供以下信息。密码、私钥和 BMC 凭据应通过受控渠道提供，不要写入 issue、README 或 Git 仓库。

```text
管理节点操作系统与版本：
SSH/堡垒机访问方式：
是否具备 root/sudo：
Confluent 版本、安装路径和服务状态：
生产 FQDN 与 UI 端口：
TLS 证书和私钥位置：
管理网/PXE 网/BMC 网网段：
现有 DHCP、DNS、NTP、HTTP、rsyslog 服务归属：
PostgreSQL 镜像来源或离线镜像文件：
ISO/Profile/备份/日志存储路径与容量：
允许的维护窗口：
回滚联系人和回滚时间要求：
用于 PXE 小批验证的虚拟机或裸金属节点：
代码上传方式：rsync / scp / 内部制品库 / 已授权的 Git 分支：
```

标准接入流程：

1. 只读审计操作系统、Confluent、网络、端口、磁盘、证书和现有服务；
2. 记录当前版本、服务状态、数据库和配置恢复点；
3. 通过 rsync、scp 或内部制品库上传代码，不默认依赖 GitHub；
4. 执行生产预检并提交预检结果；
5. 在维护窗口执行安装或升级；
6. 验证 systemd、监听地址、数据库 migration、API、登录和页面；
7. 使用单台测试节点完成真实 PXE 安装和安装后验收；
8. 用户确认后再进入分批部署；未经明确授权不执行 GitHub 推送或正式发版。

## 不使用脚本时的手动安装顺序

一键安装器不可使用时，可以按以下顺序手动部署，但必须自行完成密钥生成、文件权限、备份和回滚：

1. `npm ci`；
2. `npm run test:v2 && npm run test:ui && npm test`；
3. `npm run build:v2 && npm run build && npm prune --omit=dev`；
4. 创建 `confluent-ui` 系统用户，主组设为 `confluent`；
5. 把发布目录放到 `/opt/confluent-ui-releases/<版本>`，将 `/opt/confluent-ui-v2` 指向该目录；
6. 依据 `.env.example` 创建 `/etc/confluent-ui.env` 和 `/etc/confluent-ui/v2.env`；
7. 依据 `infra/postgresql/postgresql.env.example` 创建 `/etc/confluent-ui/postgresql.env`；
8. 环境文件设为 `root:root 0600`，TLS 私钥不得对普通用户可读；
9. 安装 `/usr/local/sbin/confluent-ui-admin` 和 5 个平台 systemd unit；
10. 按 PostgreSQL → 特权代理 → API → Worker → 前端的顺序启动；
11. 执行健康检查、认证 smoke test 和外部浏览器验收。

除非已有自动化体系能完整覆盖这些步骤，否则优先使用生产安装器，避免遗漏权限和监听边界。

## 关键配置文件与数据目录

| 路径 | 所有者/权限 | 用途 |
| --- | --- | --- |
| `/etc/confluent-ui.env` | `root:root 0600` | 前端、兼容层和 Confluent 连接配置 |
| `/etc/confluent-ui/v2.env` | `root:root 0600` | API、Worker、PostgreSQL URL、会话和管理员引导配置 |
| `/etc/confluent-ui/postgresql.env` | `root:root 0600` | PostgreSQL 镜像、数据库名、账号和密码 |
| `/etc/confluent-ui/tls` | root 管理 | HTTPS 证书和私钥 |
| `/var/lib/confluent-ui/postgresql` | root 管理 | PostgreSQL 数据卷 |
| `/var/lib/confluent-ui/iso` | `confluent-ui:confluent` | 默认 ISO 库 |
| `/var/lib/confluent/public/os` | Confluent 管理 | 可 PXE 部署的 Profile 与系统安装源 |
| `/opt/confluent-script-library` | 受控写入 | 自定义前置/后置脚本库 |
| `/var/log/confluent-nodes` | 受控写入 | 节点安装和运行日志 |

生产环境至少检查这些配置：

```dotenv
CONFLUENT_PUBLIC_OS_URL=https://<管理节点FQDN>/confluent-public/os
CONFLUENT_HTTP_URL=http://127.0.0.1:4005
CONFLUENT_UI_SECURE_COOKIES=true
CONFLUENT_UI_HTTPS_HOST=0.0.0.0
CONFLUENT_UI_HTTPS_PORT=4174
ISO_SCAN_PATHS=/var/lib/confluent-ui/iso,/opt/iso
ISO_BROWSER_ROOTS=/var/lib/confluent-ui/iso,/opt/iso
HOST=127.0.0.1
PORT=4273
```

如果 Confluent 4005 API 开启用户认证，把 `CONFLUENT_HTTP_USER` 和 `CONFLUENT_HTTP_PASSWORD` 写入 root 所有的环境文件，不能放入浏览器、本地存储、日志或 Git。

## 部署后检查

### 1. systemd 与监听地址

```bash
sudo systemctl --no-pager --full status \
  confluent.service \
  confluent-ui-postgresql.service \
  confluent-ui-admin.service \
  confluent-ui-v2.service \
  confluent-ui-worker.service \
  confluent-ui.service

sudo ss -lntup | grep -E ':(4173|4174|4273|5432)\b'
```

预期结果：

- `4174` 在生产管理地址监听；
- `4173`、`4273`、`5432` 只监听 `127.0.0.1`；
- 所有平台服务均为 `active`；
- PostgreSQL 容器健康。

### 2. API 与认证

```bash
curl -fsS http://127.0.0.1:4273/api/v2/health
curl -kfsS https://127.0.0.1:4174/api/v2/health

sudo CONFLUENT_UI_PASSWORD_FILE=/root/confluent-ui-initial-password \
  /opt/confluent-ui-v2/deploy/smoke-v2.sh http://127.0.0.1:4273
```

`curl -k` 只用于本机服务存活检查。浏览器验收必须使用正式 FQDN 并验证完整证书链，不能用忽略证书错误代替生产验收。

### 3. 页面验收

至少检查：

- 登录、退出、路由刷新和会话超时；
- 总览数据、服务状态、当前任务、近期任务和告警；
- 节点新增、编辑、导入冲突校验和同步；
- 镜像/Profile、安装模板和脚本策略；
- 服务配置检查、应用、启停和失败提示；
- 任务详情、逐节点事件、重试、取消和安装后验收；
- 所有危险操作的目标预览、二次确认和审计记录。

## 第一次在生产环境真正使用

不要直接导入全部节点并批量重装。按以下顺序建立集群：

### 第 1 步：建立平台与服务基线

1. 使用随机初始密码登录；
2. 建立正式管理员账号和最小权限角色；
3. 在“服务配置”确认 Confluent、PXE DHCP、TFTP、内容分发、DNS、NTP、rsyslog 和 PostgreSQL；
4. 设置全局 PXE 安装 root 密码；
5. 确认管理节点 DNS、NTP、日志、证书、备份和磁盘告警；
6. 对 DHCP 配置执行网卡、地址池、网关、现有 DHCP 冲突和 UEFI/Legacy 启动文件检查。

当前前端尚未提供完整的 RBAC 用户管理页面时，应在上线前通过受控管理接口或运维工具建立正式账号；不要多人共用初始 `admin` 密码。

### 第 2 步：准备安装资源

1. 把完整 ISO 放到 `/var/lib/confluent-ui/iso` 或管理员允许的目录；
2. 从 ISO 创建并预检 Confluent Profile；
3. 为每个基础镜像创建一套或多套 Kickstart/Autoinstall 模板；
4. 配置磁盘分区、时区、软件包、服务、同步文件和系统基线；
5. 在脚本仓库发布前置/后置脚本，并建立全局默认策略和节点组策略；
6. 检查系统安装源自动生成的 YUM/APT 地址，额外软件源单独管理；
7. 只使用通过 Profile 检查和安装资源可达性检查的模板。

### 第 3 步：规划节点

新集群通常先在线下完成 BIOS、性能模式、RAID、IPMI/BMC、启动模式和 PXE 网卡确认，再通过页面新增或批量导入：

- 主机名和用途；
- 一个或多个节点组；
- 业务 IP；
- PXE 网卡 MAC；
- BMC/IPMI IP、用户、密码、协议和权限；
- UEFI 或 Legacy；
- 系统 Profile/安装模板。

导入是**新增模式，不覆盖已有节点**。平台会检查主机名、组名、业务 IP、PXE MAC 和 BMC IP 冲突；冲突行必须修正后才能入库。

### 第 4 步：单节点真实 PXE 验证

选择一台可清空磁盘、可进入 BMC/虚拟机 Console 的节点：

1. 执行配置预检；
2. 发起“重装系统”并确认目标、Profile 和模板；
3. 通过 BMC 设置下一次网络启动，或人工让虚拟机从 PXE 启动；
4. 观察 DHCP、内核/initrd、安装程序、软件包、脚本和首次启动事件；
5. 等待任务进入“安装后验收”，不要把 `nodedeploy` 命令返回当作安装成功；
6. 验证主机名、固定 IP、系统版本、SSH、root 策略、NTP、rsyslog、软件源、SELinux/firewalld 和业务基线；
7. 确认恢复本地磁盘启动，避免节点再次进入安装。

### 第 5 步：小批到批量

- 先选 1–3 台代表性节点小批验证；
- 再按机柜、节点组或硬件型号分批；
- 设置并发限制，批次失败时停止后续批次；
- 只对失败节点重试，不重复操作已经成功的节点；
- 保存任务、逐节点事件、日志和验收结果作为交付证据。

## 备份与恢复

### 备份

每次升级前和每日计划任务至少备份：PostgreSQL、平台配置、Confluent Profile、脚本库以及必要的 ISO/仓库元数据。

```bash
backup=/opt/confluent-backups/confluent-ui/$(date +%Y%m%d-%H%M%S)
sudo install -d -m 0700 "$backup"

sudo podman exec confluent-ui-postgres \
  pg_dump -U confluent_ui -d confluent_ui -Fc \
  > "$backup/postgresql.dump"

sudo tar -C /etc -czf "$backup/configuration.tar.gz" \
  confluent-ui confluent-ui.env
```

Profile、ISO、仓库和日志可能很大，应使用存储快照、增量备份或企业备份系统。不要在 PostgreSQL 运行时直接复制 `/var/lib/confluent-ui/postgresql` 作为唯一备份。

### 恢复演练

恢复必须先在隔离验证环境演练。基本顺序：

1. 停止前端、Worker 和 API；
2. 恢复 `/etc/confluent-ui*` 和 TLS；
3. 确认 PostgreSQL 容器与数据库密码匹配；
4. 创建空数据库并使用 `pg_restore` 恢复 dump；
5. 恢复 Profile、脚本和必要仓库文件；
6. 启动 API、Worker、前端；
7. 执行健康、登录、任务恢复和节点只读核验。

没有完成过恢复演练的备份，不能作为生产恢复能力的证明。

## 升级与回滚

同一安装器同时支持升级。升级前会创建 PostgreSQL dump 和配置备份，并通过新的时间戳发布目录原子切换 `/opt/confluent-ui-v2`。

管理员密码已经修改时，准备一个 root 可读的临时文件用于升级后认证测试：

```bash
sudo bash -c 'umask 077; read -rsp "当前管理员密码：" password; printf "\n"; printf "%s\n" "$password" > /root/current-confluent-ui-password'

sudo bash deploy/install-production.sh \
  --ui-url https://<管理节点FQDN>:4174 \
  --confluent-public-os-url https://<管理节点FQDN>/confluent-public/os \
  --postgres-image docker.io/library/postgres:16 \
  --admin-password-file /root/current-confluent-ui-password

sudo rm -f /root/current-confluent-ui-password
```

升级时可复用已经安装的 TLS 证书，因此 `--tls-cert`、`--tls-key` 可以省略。PostgreSQL migration 在 API/Worker 启动时使用 advisory lock 串行执行。

应用回滚可以把软链接切回上一发布目录后重启服务：

```bash
sudo ln -sfn /opt/confluent-ui-releases/<上一版本> /opt/confluent-ui-v2.rollback
sudo mv -Tf /opt/confluent-ui-v2.rollback /opt/confluent-ui-v2
sudo systemctl restart confluent-ui-v2.service confluent-ui-worker.service confluent-ui.service
```

如果新版本 migration 与旧版本不兼容，还必须在维护窗口恢复升级前的 PostgreSQL dump；只切换代码不足以完成数据库回滚。

旧 SQLite 数据不会在服务启动时自动导入。需要迁移时，必须先预览、备份并通过显式迁移操作执行一次，不能把旧库导入当作日常启动步骤。

## 日常运维

查看日志：

```bash
sudo journalctl -u confluent-ui.service -n 200 --no-pager
sudo journalctl -u confluent-ui-v2.service -n 200 --no-pager
sudo journalctl -u confluent-ui-worker.service -n 200 --no-pager
sudo journalctl -u confluent-ui-admin.service -n 200 --no-pager
sudo journalctl -u confluent-ui-postgresql.service -n 200 --no-pager
```

建议监控：

- 5 个平台服务和 `confluent.service` 存活；
- HTTPS/API 响应时间和错误率；
- Worker 心跳、任务积压、租约超时和重试次数；
- PostgreSQL 连接、容量、备份时间和恢复点；
- ISO/Profile/仓库/日志文件系统容量；
- DHCP/TFTP/HTTP/DNS/NTP/rsyslog 探测；
- 节点电源、系统网络、BMC 网络和安装验收失败率。

## 常见问题

| 现象 | 优先检查 | 处理方向 |
| --- | --- | --- |
| 页面打不开 | `confluent-ui.service`、4174、证书、防火墙 | 先本机 health，再检查 FQDN、证书链和管理网 ACL |
| 页面出现 502/服务不可用 | `confluent-ui-v2.service`、4273、PostgreSQL | 查看 API 和数据库日志，不要反复刷新掩盖错误 |
| 登录失败 | 管理员账号、数据库用户状态、Cookie、系统时间 | 确认 HTTPS、时间一致和账号未禁用；不要重置数据库 |
| 节点保存失败 | 冲突校验、Confluent 一致性、特权代理 | 查看中文错误码、审计和补偿事件，修正后重试同一请求 |
| PXE 一直等待 DHCP | VLAN、DHCP 冲突、MAC、启动模式、端口 | 抓包确认是否收到 Discover/Offer，再检查 Profile 启动文件 |
| 命令已下发但任务未成功 | Worker 事件和安装后验收 | PXE 重装必须等主机名、IP、系统版本等验收通过 |
| ISO 不显示 | `ISO_SCAN_PATHS`、`ISO_BROWSER_ROOTS`、权限、文件完整性 | 把 ISO 放入白名单目录或调整受控根目录，禁止配置为 `/` |
| 特权操作失败 | admin socket、白名单、文件路径和 systemd 沙箱 | 查看 `confluent-ui-admin.service` 日志，不要临时放开 root Shell |
| PostgreSQL 启动失败 | 镜像名、环境文件、SELinux 标签、磁盘 | 检查 Podman 日志和 `/var/lib/confluent-ui/postgresql`，不要删除数据卷 |

## 安全基线

- 生产必须使用可信 HTTPS，`CONFLUENT_UI_SECURE_COOKIES=true`；
- 只向管理网开放 UI 端口，API 和数据库保持回环监听；
- 环境文件、TLS 私钥和临时密码文件权限为 `0600`；
- BMC、root、数据库和 Confluent 凭据不得写入浏览器、日志、CSV 模板或 Git；
- 使用 RBAC 分离查看、运维、部署、平台管理和审计职责；
- 批量重装、电源、命令、脚本和服务配置操作必须预览、确认、审计；
- 特权代理只允许白名单动作、白名单参数和白名单路径；
- 定期轮换管理员、数据库、BMC 和全局 PXE root 密码；
- 定期更新 Node.js、PostgreSQL 镜像、Confluent 和系统安全补丁；
- 上线前执行依赖扫描、权限审查、备份恢复演练和故障注入测试。

## 生产适用边界

当前仓库提供的是**单管理节点生产部署基线**，不是无需现场验收即可直接批量重装全部服务器的交付承诺。以下内容必须按目标环境单独验证：

- 每种 Linux 发行版、版本、Kickstart/Autoinstall 格式；
- UEFI、Legacy、网卡固件和 DHCP/TFTP/HTTP 组合；
- 各服务器品牌的 IPMI/Redfish、权限和 Console；
- RAID、磁盘命名、多网卡、Bond、IB 和 GPU 等硬件差异；
- 千节点数据量、批量并发、长时间运行和故障恢复；
- PostgreSQL 高可用、多管理节点、异地灾备和企业统一认证。

正式上线闸门详见 [生产就绪路线图](docs/plans/2026-07-16-production-readiness-roadmap.md)。虚拟机 PXE 验证可参考 [VM PXE 测试清单](docs/vm-pxe-test-checklist.md)。

## 开发验证

```bash
npm ci
npm run test:v2
npm run test:ui
npm test
npm run build:v2
npm run build
```

本地开发只用于代码和轻量测试；涉及 Confluent、PostgreSQL、systemd、PXE、BMC 和浏览器端到端流程时，应在隔离验证服务器完成。

## 产品视觉

![集群管理界面](public/visual/confluent-dashboard-concept.png)

<p align="center">
  <img src="public/visual/hpc-cluster-login-hero.webp" alt="HPC 与 AI 集群机房视觉" width="520" />
</p>

## License

本项目基于 [GNU General Public License v3.0](LICENSE) 开源。
