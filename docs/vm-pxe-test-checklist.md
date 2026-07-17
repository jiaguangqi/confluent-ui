# 虚拟机 PXE 装机测试清单

本清单用于在隔离环境验证“新增节点、准备 PXE、安装系统、执行脚本和安装后验收”的完整流程。示例地址使用 RFC 文档网段，不代表任何真实环境。

## 测试前准备

1. 准备一台允许清空磁盘的虚拟机，记录第一块 PXE 网卡的 MAC。
2. 使用局部管理 MAC 作为文档示例，例如 `02:00:00:00:01:01`。
3. 让虚拟机网卡接入能够访问 Confluent DHCP/ProxyDHCP 和内容分发服务的隔离网络。
4. 规划未占用的装机 IP、网关和 DNS；文档示例可使用 `192.0.2.0/24`。
5. 只选择已通过页面预检的 `<profile-name>`，不要绕过被阻断的 Profile。
6. 虚拟机通常没有 BMC，需要从虚拟化平台手动开机并选择 Network/PXE Boot。
7. 建议从 2 vCPU、4 GiB 内存和 40 GiB 空磁盘起步，并与目标发行版要求核对。
8. 如果同一二层网络已有 DHCP/PXE 服务，先隔离冲突再开机。

## Web UI 操作步骤

1. 通过隔离验证环境的 HTTPS 地址登录。
2. 在“资源管理”新增节点，填写主机名、节点组、规划 IP、PXE MAC、启动模式和系统安装模板。
3. 运行节点冲突检查，确认主机名、组名、IP、MAC 和 BMC 地址没有重复。
4. 预览节点定义和 PXE 准备操作，核对目标节点与 Profile。
5. 输入确认文本并提交重装任务，避免重复点击。
6. 任务进入队列后，手动启动虚拟机并选择 PXE/Network Boot。
7. 在任务详情观察逐节点事件、安装阶段、脚本和安装后验收。

## Confluent 关键属性

实际属性以目标版本和 Profile 为准，常见内容包括：

```text
groups=<node-groups>,everything
deployment.pendingprofile=<profile-name>
net.bootable=True
net.hwaddr=<pxe-mac>
net.ipv4_address=<planned-ip>
net.ipv4_method=static
net.ipv4_gateway=<gateway>
net.hostname=<hostname>
ntp.servers=<ntp-servers>
ssh.trustnodes=<trusted-node-range>
crypted.rootpassword=<通过受保护通道写入>
```

## 安装后基线验收

- [ ] 主机名和固定 IP 与节点规划一致。
- [ ] 系统版本、架构和磁盘分区与安装模板一致。
- [ ] root 策略生效，明文密码未出现在响应、日志和审计中。
- [ ] 管理节点可通过受控 SSH 信任访问节点。
- [ ] NTP/chrony、rsyslog、DNS 和本地软件源正常。
- [ ] 前置/后置脚本按策略顺序执行且结果可追踪。
- [ ] SELinux、firewalld 和 HPC/AI 基线符合已发布模板，而不是依赖人工补改。
- [ ] 节点恢复本地磁盘启动，避免再次进入安装流程。
- [ ] 平台任务只有在安装后验收通过后才显示成功。

## 失败排查顺序

1. 虚拟机是否确实从 PXE/Network Boot 启动。
2. 网卡 MAC 是否与节点规划一致。
3. VLAN、端口组、DHCP/ProxyDHCP 和现有 DHCP 是否冲突。
4. Profile 的内核、initrd、启动脚本和安装资源是否可访问。
5. 规划 IP、网关、DNS 和路由是否正确。
6. Confluent、TFTP（如使用）和 HTTP/HTTPS 内容分发是否正常。
7. 安装失败时查看任务逐节点事件、安装器日志和脚本日志。

## 成功判定

1. 节点定义与 PXE 准备任务成功进入持久化队列。
2. 虚拟机获得启动引导并完成无人值守安装。
3. 安装后验收确认主机名、IP、系统版本、服务和脚本基线。
4. 任务记录、逐节点事件和审计记录完整，服务重启后仍可查询。
