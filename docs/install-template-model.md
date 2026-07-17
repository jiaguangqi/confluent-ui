# 系统镜像与安装模板模型

## 关系

- **系统镜像**：对应一个已经由 Confluent `osdeploy` 导入的基础 Profile，只保存系统家族、版本、架构和来源目录等事实信息。
- **安装模板**：绑定一个基础镜像，保存磁盘分区、时区、软件包、服务、同步文件和脚本策略。一个镜像可以创建多套模板。
- **部署 Profile**：发布某个模板版本时，由平台复制基础 Profile 后生成。节点 PXE 安装必须选择这个独立 Profile，基础 Profile 不会被覆盖。

```text
基础镜像 / Profile（1）
  ├─ 安装模板：通用计算 LVM（N）→ 独立部署 Profile
  ├─ 安装模板：GPU 本地盘（N）  → 独立部署 Profile
  └─ 安装模板：存储节点 RAID（N）→ 独立部署 Profile
```

模板发布后再编辑，会创建新的草稿版本。新版本重新发布前，现有部署 Profile 保持不变。

## 安装器映射

| 系统家族 | 模板格式 | 当前能力 |
| --- | --- | --- |
| RHEL、Rocky、Alma | Anaconda Kickstart | 可保存、校验和发布 |
| Ubuntu | Subiquity Autoinstall / cloud-init | 可保存、校验和发布 |
| SLES、SUSE | AutoYaST | 可保存和校验；发布器待真实环境验证 |
| Debian | Debian Installer Preseed | 可保存和校验；发布器待真实环境验证 |
| VMware ESXi | Weasel Kickstart | 可保存、校验和发布 |

页面不会把 Ubuntu 配置伪装成 Kickstart。磁盘分区字段会随安装器切换语法与校验规则。

## 发布过程

1. 校验模板字段、安装器类型和基础镜像系统家族是否匹配。
2. 生成不超过 72 个字符的独立 Profile 名称。
3. 复制 public Profile；存在 private Profile 时同步复制。
4. 写入该安装器对应的分区、包清单、服务、同步文件与脚本。
5. 执行 `osdeploy updateboot <deployment-profile>`。
6. 成功后记录部署 Profile；失败时恢复旧目标并保留基础 Profile。

## 安全边界

- 模板不能在创建后更换基础镜像；需要换镜像时新建模板。
- 草稿模板不会进入部署流程，也不会修改 Confluent 文件。
- 模板补充配置禁止保存明文密码、令牌和私钥。
- root 密码和 BMC 凭据继续通过 Confluent 受保护属性管理。
- 删除工作台模板不会自动删除已生成的历史部署 Profile，避免误伤正在使用的节点。
