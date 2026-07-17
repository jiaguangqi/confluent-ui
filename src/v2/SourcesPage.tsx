import { IconBrandPython, IconCalendarTime, IconChevronRight, IconInfoCircle, IconPackages, IconPlayerPlay, IconPlus, IconRefresh, IconTrash } from "@tabler/icons-react";
import { useState, type FormEvent } from "react";
import { Button, EmptyState, ErrorState, Field, Loading, Modal, Status } from "../platform/ui";
import { v2Request } from "./api";
import { useV2Resource } from "./hooks";
import type { SoftwareRepository } from "./types";

type Props = { csrfToken: string; notify: (tone: "success" | "error" | "info", message: string) => void };
const typeNames = { yum: "YUM/RPM", apt: "APT/Deb", pip: "PIP/PyPI", conda: "Conda" };
const repositoryTypes = ["yum", "apt", "pip", "conda"] as const;
type RepositoryType = SoftwareRepository["type"];

export function SourcesPage({ csrfToken, notify }: Props) {
  const sources = useV2Resource<SoftwareRepository[]>("/api/v2/repositories");
  const [editor, setEditor] = useState<SoftwareRepository | "new" | null>(null);
  const [newType, setNewType] = useState<SoftwareRepository["type"]>("yum");
  const [disableTarget, setDisableTarget] = useState<SoftwareRepository | null>(null);
  const [sourceDetail, setSourceDetail] = useState<SoftwareRepository | null>(null);
  const [activeType, setActiveType] = useState<RepositoryType | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true);
    const form = new FormData(event.currentTarget);
    const body = Object.fromEntries(["name", "type", "upstreamUrl", "localPath", "publishUrl", "syncSchedule"].map((key) => [key, String(form.get(key) || "").trim()]));
    try {
      const current = editor === "new" ? null : editor;
      await v2Request(current ? `/api/v2/repositories/${current.id}` : "/api/v2/repositories", { method: current ? "PUT" : "POST", csrfToken, body: JSON.stringify(body) });
      notify("success", current ? "软件源配置已更新" : "软件源配置已保存");
      setEditor(null); sources.refresh();
    } catch (error) { notify("error", error instanceof Error ? error.message : "软件源保存失败"); }
    finally { setSaving(false); }
  }

  async function disable() {
    if (!disableTarget) return; setSaving(true);
    try { await v2Request(`/api/v2/repositories/${disableTarget.id}`, { method: "DELETE", csrfToken }); notify("success", "软件源已禁用"); setDisableTarget(null); sources.refresh(); }
    catch (error) { notify("error", error instanceof Error ? error.message : "软件源禁用失败"); }
    finally { setSaving(false); }
  }

  async function enable(source: SoftwareRepository) {
    setSaving(true);
    try { await v2Request(`/api/v2/repositories/${source.id}/enable`, { method: "POST", csrfToken }); notify("success", "软件源已重新启用"); sources.refresh(); }
    catch (error) { notify("error", error instanceof Error ? error.message : "软件源启用失败"); }
    finally { setSaving(false); }
  }

  function create(type: SoftwareRepository["type"] = "yum") { setNewType(type); setEditor("new"); }

  if (sources.loading) return <Loading label="正在加载集群软件源" />;
  if (sources.error) return <ErrorState message={sources.error} retry={sources.refresh} />;
  const systemSources = (sources.data || []).filter((source) => source.origin === "confluent");
  const managedSources = (sources.data || []).filter((source) => source.origin !== "confluent");
  const activeManaged = managedSources.filter((source) => source.enabled);
  const filteredSystemSources = activeType ? systemSources.filter((source) => source.type === activeType) : systemSources;
  const filteredManagedSources = activeType ? managedSources.filter((source) => source.type === activeType) : managedSources;
  const activeLabel = activeType ? typeNames[activeType] : "全部类型";
  const systemEmptyDescription = activeType === "pip" || activeType === "conda"
    ? `${typeNames[activeType]} 不属于操作系统安装介质，不会自动生成系统安装源。`
    : activeType
      ? `当前 Confluent Profile 中没有可识别的 ${typeNames[activeType]} 系统安装源。`
      : "当前 Confluent Profile 目录中没有可识别的 YUM/APT 仓库；请检查系统镜像是否已经正确导入。";
  return <div className="v2-sources-page">
    <div className="v2-page-heading"><div><h1>软件源</h1><span>查看系统安装源，集中维护额外的 YUM、APT、PIP 和 Conda 局域网仓库</span></div><div><Button onClick={sources.refresh} icon={<IconRefresh size={15} />}>刷新</Button><Button aria-label={activeType ? "在当前分类新增扩展源" : "新增扩展源"} variant="primary" onClick={() => create(activeType || "yum")} icon={<IconPlus size={15} />}>{activeType ? `新增 ${activeLabel} 扩展源` : "新增扩展源"}</Button></div></div>
    <section className="v2-source-summary" aria-label="软件源分类">{repositoryTypes.map((type) => <article key={type} className={activeType === type ? "v2-source-summary__card v2-source-summary__card--active" : "v2-source-summary__card"}>
      <button type="button" className="v2-source-summary__filter" aria-label={`筛选 ${typeNames[type]} 软件源`} aria-pressed={activeType === type} onClick={() => setActiveType(type)}><span>{type === "pip" || type === "conda" ? <IconBrandPython size={24} /> : <IconPackages size={24} />}</span><div><strong>{typeNames[type]}</strong><small>{systemSources.filter((source) => source.type === type).length} 个系统源 · {activeManaged.filter((source) => source.type === type).length} 个扩展源</small></div><IconChevronRight size={16} /></button>
      <button type="button" className="v2-source-summary__add" aria-label={`新增 ${typeNames[type]} 扩展源`} title={`新增 ${typeNames[type]} 扩展源`} onClick={() => create(type)}><IconPlus size={16} /></button>
    </article>)}</section>
    <div className="v2-source-filter"><span>当前展示：<strong>{activeLabel}</strong></span>{activeType && <Button variant="ghost" onClick={() => setActiveType(null)}>查看全部类型</Button>}</div>
    <section className="v2-panel v2-source-table v2-system-source-table"><header><h2>系统安装源{activeType ? ` · ${activeLabel}` : ""}</h2><span>来自 Confluent Profile 的 distribution；取消平台镜像管理不会删除这些目录</span></header>{filteredSystemSources.length ? <table><thead><tr><th>Confluent Profile</th><th>子仓库</th><th>节点配置文件</th><th>服务器目录</th><th>局域网地址</th><th>状态</th><th>操作</th></tr></thead><tbody>{filteredSystemSources.map((source) => <tr key={source.id}><td><strong>{source.profileName}</strong><small>系统安装介质</small></td><td>{source.variant}</td><td><code>{source.configFileName}</code></td><td><code>{source.localPath}</code></td><td><code>{source.publishUrl}</code></td><td><Status tone={source.status === "ready" ? "success" : "danger"}>{source.status === "ready" ? "可用" : "内容缺失"}</Status></td><td><Button variant="ghost" onClick={() => setSourceDetail(source)}>查看 {source.variant} 来源</Button></td></tr>)}</tbody></table> : <EmptyState title={`未发现 ${activeType ? activeLabel : "系统"}安装源`} description={systemEmptyDescription} />}</section>
    <section className="v2-panel v2-source-table"><header><h2>扩展软件源{activeType ? ` · ${activeLabel}` : ""}</h2><span>管理员维护；配置保存与仓库内容同步是两个独立状态</span></header>{filteredManagedSources.length ? <table><thead><tr><th>名称</th><th>类型</th><th>上游地址</th><th>本地路径</th><th>发布地址</th><th>同步计划</th><th>状态</th><th>操作</th></tr></thead><tbody>{filteredManagedSources.map((source) => <tr key={source.id}><td><strong>{source.name}</strong></td><td>{typeNames[source.type]}</td><td><code>{source.upstreamUrl || "离线介质"}</code></td><td><code>{source.localPath}</code></td><td><code>{source.publishUrl || "未发布"}</code></td><td>{source.syncSchedule ? <span className="v2-schedule"><IconCalendarTime size={14} />{source.syncSchedule}</span> : "手动"}</td><td><Status tone={source.status === "ready" ? "success" : source.status === "failed" ? "danger" : source.status === "disabled" ? "neutral" : "warning"}>{source.status === "ready" ? "可用" : source.status === "failed" ? "失败" : source.status === "disabled" ? "已禁用" : "仅配置"}</Status></td><td><div className="v2-row-actions"><Button variant="ghost" aria-label={`编辑 ${source.name}`} onClick={() => setEditor(source)}>编辑</Button>{source.enabled ? <button onClick={() => setDisableTarget(source)} title="禁用软件源"><IconTrash size={15} /></button> : <button onClick={() => enable(source)} title="重新启用软件源" disabled={saving}><IconPlayerPlay size={15} /></button>}</div></td></tr>)}</tbody></table> : <EmptyState title={`还没有${activeType ? ` ${activeLabel}` : ""}扩展软件源`} description={activeType ? `当前分类没有管理员维护的 ${activeLabel} 仓库，可按需新增。` : "系统安装使用上方 Confluent 自动源；只有需要额外的 OS、应用、PIP 或 Conda 仓库时才在这里新增。"} action={<Button variant="primary" onClick={() => create(activeType || "yum")}>{activeType ? `新增 ${activeLabel} 扩展源` : "新增扩展源"}</Button>} />}</section>
    <div className="v2-source-note"><strong>管理边界</strong><span>系统安装源由服务器上的 Confluent Profile 实时发现，取消平台镜像管理不会删除 Profile 或 distribution；扩展源定义保存在 PostgreSQL，禁用时也保留本地仓库文件。</span></div>
    <Modal title="系统安装源来源" description="osdeploy 导入系统镜像后生成 distribution；安装流程再把对应仓库配置下发到节点。" open={Boolean(sourceDetail)} onClose={() => setSourceDetail(null)} width="760px" footer={<Button variant="primary" onClick={() => setSourceDetail(null)}>关闭</Button>}>
      {sourceDetail && <div className="v2-system-source-detail"><div className="v2-managed-note"><IconInfoCircle size={16} /><span>这是只读系统源。修改镜像内容或 Profile 后，点击页面“刷新”即可重新发现。</span></div><div className="v2-system-source-boundary">取消平台中的镜像管理只移除 PostgreSQL 记录，不会删除此 Profile 或服务器目录。</div><dl className="v2-detail-grid"><div><dt>Confluent Profile</dt><dd>{sourceDetail.profileName}</dd></div><div><dt>子仓库</dt><dd>{sourceDetail.variant}</dd></div><div><dt>节点配置文件</dt><dd><code>/etc/yum.repos.d/{sourceDetail.configFileName}</code></dd></div><div><dt>生成流程</dt><dd><code>{sourceDetail.generator}</code></dd></div><div className="v2-form-span"><dt>服务器目录</dt><dd><code>{sourceDetail.localPath}</code></dd></div><div className="v2-form-span"><dt>节点访问地址</dt><dd><code>{sourceDetail.publishUrl}</code></dd></div></dl></div>}
    </Modal>
    <Modal title={editor === "new" ? "新增软件源" : `编辑 ${editor?.name || "软件源"}`} description="保存仓库定义不会立即下载内容；后续同步任务会按此配置执行。" open={Boolean(editor)} onClose={() => setEditor(null)} width="820px" footer={<><Button onClick={() => setEditor(null)} disabled={saving}>取消</Button><Button form="source-form" type="submit" variant="primary" loading={saving}>保存配置</Button></>}>
      <form id="source-form" className="v2-form-grid" onSubmit={save}><Field label="软件源名称" hint="字母或数字开头，可包含点、下划线和连字符。"><input name="name" required pattern="[a-zA-Z0-9][a-zA-Z0-9._-]*" defaultValue={editor !== "new" ? editor?.name : ""} placeholder="rocky9-baseos" /></Field><Field label="类型"><select name="type" defaultValue={editor !== "new" ? editor?.type : newType}><option value="yum">YUM/RPM</option><option value="apt">APT/Deb</option><option value="pip">PIP/PyPI</option><option value="conda">Conda</option></select></Field><Field label="上游同步地址" hint="离线镜像源可留空。"><input name="upstreamUrl" type="url" defaultValue={editor !== "new" ? editor?.upstreamUrl : ""} placeholder="https://mirror.example/repository" /></Field><Field label="本地保存路径"><input name="localPath" required pattern="/.*" defaultValue={editor !== "new" ? editor?.localPath : ""} placeholder="/srv/repos/rocky9" /></Field><Field label="局域网发布地址"><input name="publishUrl" type="url" defaultValue={editor !== "new" ? editor?.publishUrl : ""} placeholder="http://repo.cluster.local/rocky9" /></Field><Field label="自动同步计划" hint="Cron 表达式，留空表示手动。"><input name="syncSchedule" defaultValue={editor !== "new" ? editor?.syncSchedule : ""} placeholder="0 2 * * *" /></Field></form>
    </Modal>
    <Modal title="确认禁用软件源" description="禁用后不会再创建同步任务；历史记录和本地仓库文件保持不变。" open={Boolean(disableTarget)} onClose={() => !saving && setDisableTarget(null)} footer={<><Button onClick={() => setDisableTarget(null)} disabled={saving}>取消</Button><Button variant="danger" onClick={disable} loading={saving}>确认禁用</Button></>}><p className="v2-delete-copy">确定禁用 <strong>{disableTarget?.name}</strong> 吗？如需恢复，可重新编辑配置并启用。</p></Modal>
  </div>;
}
