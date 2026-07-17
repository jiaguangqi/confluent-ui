# Confluent 后端对接矩阵

本文件描述产品能力与 Confluent、PostgreSQL 和本地特权代理之间的稳定边界。所有地址、节点名、Profile 名和凭据都由目标环境在运行时提供，仓库不保存现场数据。

| 产品能力 | 后端命令/API | 平台持久化 | 发布前验证 |
| --- | --- | --- | --- |
| 集群总览 | `nodelist`、`nodegrouplist`、`osdeploy list`、`nodepower status` | 聚合快照、任务与告警 | 超时、空集群和部分服务不可用时不能伪装正常 |
| 节点规划 | `nodedefine`、`nodeattrib` | PostgreSQL 节点规划与一致性事件 | 主机名、组名、业务 IP、PXE MAC 和 BMC IP 冲突校验 |
| 节点编辑 | `nodeattrib`、`nodegroupattrib` | PostgreSQL 事务与补偿记录 | Confluent 写入失败时数据库不得错误标记为已同步 |
| 节点组 | `nodegrouplist`、组属性 | PostgreSQL 节点组与成员关系 | 改名必须联动节点和策略；删除有关联时必须阻止 |
| 节点发现 | `nodediscover list` | 发现候选和导入草稿 | 空结果、重复候选和冲突行必须可理解 |
| 系统镜像 | `osdeploy list`、Profile 文件 | Profile 工作台元数据 | 启动文件、安装资源和固定节点属性检查 |
| 安装模板 | Kickstart、Autoinstall、Profile 物化 | PostgreSQL 模板版本 | 同一镜像多模板、发行版格式和回滚验证 |
| 脚本仓库 | `scripts/pre.d`、`post.d`、`firstboot.d`、`nodeapply` | 脚本、版本和应用策略 | 语法、顺序、全局默认、组展开和节点排除 |
| 节点凭据 | `nodeattrib -p` | 不保存明文 | 仅通过 HTTPS/受保护通道写入，响应与审计必须脱敏 |
| 主机解析 | `confluent2hosts` | 任务与事件 | 节点定义成功后刷新，失败可重试且幂等 |
| PXE 部署 | `nodedeploy`、部署状态 | PostgreSQL 持久化队列 | 命令返回只代表已受理，安装后验收通过才算成功 |
| 电源与启动 | `nodepower`、`nodeboot` | 任务、逐节点事件和审计 | BMC 不可达时阻止危险操作并给出修复建议 |
| 批量命令 | `nodeshell` | 任务、逐节点事件和审计 | 权限、目标预览、并发、超时、幂等和敏感内容拦截 |
| 批量脚本 | `nodeapply` | 任务、逐节点事件和审计 | 仅允许已发布脚本和受控路径 |
| 固件与传感器 | `nodefirmware`、`nodehealth`、`nodesensors`、`nodeinventory` | 探测结果和告警 | BMC 失败必须显示未知/不可用，不能显示为健康 |
| 服务配置 | systemd、配置文件和服务探测 | 配置版本、任务和审计 | 应用前检查、备份、回滚、启停和权限边界 |
| 用户与角色 | 平台 RBAC API | PostgreSQL 用户、角色和权限 | 后端强制鉴权、最后管理员保护和审计 |
| 备份恢复 | `pg_dump`、`pg_restore`、Confluent 备份工具 | 备份记录 | 恢复必须在隔离环境演练，高风险恢复不由普通页面直接执行 |

## 写操作统一门禁

1. 后端校验身份、权限、CSRF、参数和目标范围。
2. 前端展示真实目标、命令摘要和风险，要求二次确认。
3. 长任务先写入 PostgreSQL，再由独立 Worker 领取执行。
4. 每个节点记录排队、执行、重试、验收、成功或失败事件。
5. 重启后恢复未完成任务，并用幂等键避免重复执行。
6. 外部系统失败时记录补偿状态，不把数据库状态伪装成已同步。
7. 密码、令牌、BMC 凭据和服务口令不得进入响应、审计和普通日志。

## 生产验收边界

- 使用目标环境的专用低权限 Confluent 服务账号或受控 CLI 白名单。
- 在隔离节点逐项验证 Profile、PXE、BMC、脚本、软件源和安装后基线。
- 在批量执行前完成备份恢复、任务重启恢复、幂等和故障注入测试。
- 现场版本、节点、地址、Profile 和故障记录只保存在目标环境，不提交到本仓库。
