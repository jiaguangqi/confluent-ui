import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DeploymentPage } from "./pages";
import { apiRequest } from "./api";

const image = { id:"img-1",name:"RHEL 8.9 x86_64",osFamily:"rhel",version:"8.9",arch:"x86_64",sourcePath:"/var/lib/confluent/public/os/rhel-9-x86_64-default",profileName:"rhel-9-x86_64-default",status:"ready",checksum:"",installerType:"kickstart",templateCount:2,createdAt:"",updatedAt:"" };
const templates = [
  { id:"tpl-1",name:"GPU LVM 标准",imageId:"img-1",imageName:image.name,imageFamily:"rhel",profileName:image.profileName,installerType:"kickstart",timezone:"Asia/Shanghai",partitioning:"autopart --type=lvm",packages:["@core"],services:["sshd"],syncFiles:["/etc/hosts"],customConfig:"",status:"draft",version:1,templateVersionId:"v1",deploymentProfileName:"",materializationStatus:"not_generated",materializedAt:"",materializationError:"",createdAt:"",updatedAt:"" },
  { id:"tpl-2",name:"GPU 本地盘定制",imageId:"img-1",imageName:image.name,imageFamily:"rhel",profileName:image.profileName,installerType:"kickstart",timezone:"Asia/Shanghai",partitioning:"clearpart --all\npart / --size=10240",packages:["@core","numactl"],services:["sshd"],syncFiles:["/etc/hosts"],customConfig:"",status:"published",version:2,templateVersionId:"v2",deploymentProfileName:"rhel-9-x86_64-default-gpu-local-v2",materializationStatus:"ready",materializedAt:"2026-07-13T00:00:00Z",materializationError:"",createdAt:"",updatedAt:"" }
];

vi.mock("./api", () => ({
  ApiError: class ApiError extends Error {},
  apiRequest: vi.fn(async (path: string) => {
    if (path === "/api/v2/platform/iso-imports/candidates") return { success:true,libraryPath:"/var/lib/confluent-ui/iso",scanPaths:["/var/lib/confluent-ui/iso"],browserRoots:["/"],activeJob:null,candidates:[{ path:"/var/lib/confluent-ui/iso/rhel-8.9-x86_64-dvd.iso",name:"rhel-8.9-x86_64-dvd.iso",size:14_495_514_624,modifiedAt:"2026-07-13T00:00:00Z" }] };
    if (path === "/api/v2/platform/iso-imports/browser?path=%2Fvar%2Flib%2Fconfluent-ui%2Fiso") return { success:true,directory:"/var/lib/confluent-ui/iso",parent:"/var/lib/confluent-ui",libraryPath:"/var/lib/confluent-ui/iso",browserRoots:["/"],entries:[] };
    if (path === "/api/v2/platform/iso-imports/browser?path=%2F") return { success:true,directory:"/",parent:null,libraryPath:"/var/lib/confluent-ui/iso",browserRoots:["/"],entries:[{ path:"/opt",name:"opt",type:"directory",size:0,modifiedAt:"" }] };
    if (path === "/api/v2/platform/iso-imports/browser?path=%2Fopt") return { success:true,directory:"/opt",parent:"/",libraryPath:"/var/lib/confluent-ui/iso",browserRoots:["/"],entries:[{ path:"/opt/rocky-9.4-x86_64.iso",name:"rocky-9.4-x86_64.iso",type:"iso",size:12_345_678_901,modifiedAt:"2026-07-13T01:00:00Z" }] };
    if (path === "/api/v2/platform/iso-imports/preflight") return { success:true,preflight:{ ready:false,isoPath:"/opt/rhel-8.9-x86_64-dvd.iso",isoName:"rhel-8.9-x86_64-dvd.iso",isoSize:14_495_514_624,detectedDistribution:"rhel-8.9-x86_64",detectedCategory:"el8",targetDirectory:"/var/lib/confluent/distributions/rhel-8.9-x86_64",availableBytes:60_000_000_000,requiredBytes:30_000_000_000,errors:["目标发行版目录已存在，不能重复导入。"],warnings:[],confirmText:"rhel-8.9-x86_64" } };
    if (path === "/api/v2/platform/templates/tpl-1/clone") return { success:true,message:"安装模板副本已创建。",template:{ ...templates[0],id:"tpl-copy",name:"GPU LVM 标准-副本" } };
    if (path === "/api/v2/platform/workflows") return { success:true,workflows:[] };
    if (path.startsWith("/api/v2/platform/node-plans")) return { success:true,nodes:[] };
    if (path === "/api/v2/platform/images") return { success:true,images:[image] };
    if (path === "/api/v2/platform/templates") return { success:true,templates };
    if (path === "/api/v2/platform/jobs") return { success:true,jobs:[] };
    if (path === "/api/v2/platform/node-groups") return { success:true,groups:[] };
    if (path === "/api/v2/confluent/overview") return {
      success:true,nodes:[],groups:[],profiles:[image.profileName,"legacy-rhel","legacy-rocky"],
      profileDiagnostics:[
        { profile:image.profileName,directory:image.sourcePath,ready:true,format:"confluent-native",installConfigSource:"confluent-default",installerType:"kickstart",installConfigPath:`${image.sourcePath}/kickstart`,checks:{ profileYaml:true,bootIpxe:true,installConfig:true,nativeProfile:true },repositoryChecks:[{ url:`https://192.0.2.10/confluent-public/os/${image.profileName}/distribution`,ok:true,status:200 }],errors:[],warnings:[],template:templates[0],templates:templates.map(({ id,name,status,version }) => ({ id,name,status,version })),templateCount:2,templateState:"published" },
        { profile:"legacy-rhel",directory:"/var/lib/confluent/public/os/legacy-rhel",ready:false,format:"legacy-custom",installConfigSource:"profile-custom",installerType:"kickstart",installConfigPath:"/var/lib/confluent/public/os/legacy-rhel/cfg/legacy-rhel.ks",checks:{ profileYaml:true,bootIpxe:true,installConfig:true,nativeProfile:false },repositoryChecks:[],errors:[{ code:"HARDCODED_NODE_NETWORK",message:"Profile 写死了节点 IP 或主机名，不能安全用于新节点。",detail:"检测到固定 IPv4 地址" }],warnings:[],template:null,templates:[],templateCount:0,templateState:"missing" },
        { profile:"legacy-rocky",directory:"/var/lib/confluent/public/os/legacy-rocky",ready:false,format:"legacy-custom",installConfigSource:"profile-custom",installerType:"kickstart",installConfigPath:"/var/lib/confluent/public/os/legacy-rocky/cfg/legacy-rocky.ks",checks:{ profileYaml:true,bootIpxe:true,installConfig:true,nativeProfile:false },repositoryChecks:[{ url:"https://192.0.2.10/confluent-public/site/rocky92/BaseOS",ok:false,status:404 }],errors:[{ code:"REPOSITORY_UNAVAILABLE",message:"安装源或启动资源不可访问。",detail:"BaseOS 返回 404" }],warnings:[],template:null,templates:[],templateCount:0,templateState:"missing" }
      ]
    };
    throw new Error(`未模拟接口：${path}`);
  })
}));

describe("模板仓库模式", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("同一镜像展示多套安装模板和各自部署状态", async () => {
    render(<DeploymentPage csrfToken="csrf" notify={vi.fn()} go={vi.fn()} initialView="templates" />);
    expect(await screen.findByRole("heading", { name:"系统镜像与安装模板" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name:/系统镜像/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name:/安装模板/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name:"部署任务" })).not.toBeInTheDocument();
    expect(screen.getByText("GPU LVM 标准")).toBeInTheDocument();
    expect(screen.getByText("GPU 本地盘定制")).toBeInTheDocument();
    expect(screen.getByText("草稿，未生效")).toBeInTheDocument();
    expect(screen.getByText("可用于 PXE")).toBeInTheDocument();
    expect(screen.getByText("rhel-9-x86_64-default-gpu-local-v2")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name:"编辑模板" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name:"删除模板" })).toHaveLength(2);
  });

  it("默认使用列表模式并可切换为紧凑卡片", async () => {
    render(<DeploymentPage csrfToken="csrf" notify={vi.fn()} go={vi.fn()} initialView="templates" />);
    expect(await screen.findByRole("button", { name:"列表视图" })).toHaveAttribute("aria-pressed","true");
    expect(screen.getByRole("columnheader", { name:"模板" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name:"卡片视图" }));
    expect(screen.getByRole("button", { name:"卡片视图" })).toHaveAttribute("aria-pressed","true");
    expect(screen.queryByRole("columnheader", { name:"模板" })).not.toBeInTheDocument();
    expect(localStorage.getItem("confluent-template-view")).toBe("cards");
  });

  it("可将现有模板另存为独立草稿副本", async () => {
    const notify = vi.fn();
    render(<DeploymentPage csrfToken="csrf" notify={notify} go={vi.fn()} initialView="templates" />);
    fireEvent.click(await screen.findByRole("button", { name:"另存为 GPU LVM 标准" }));

    expect(screen.getByRole("heading", { name:"另存为模板：GPU LVM 标准" })).toBeInTheDocument();
    const name = screen.getByLabelText("副本名称");
    expect(name).toHaveValue("GPU LVM 标准-副本");
    fireEvent.change(name,{ target:{ value:"GPU LVM 标准-双盘" } });
    fireEvent.click(screen.getByRole("button", { name:"创建副本" }));

    await vi.waitFor(() => expect(vi.mocked(apiRequest)).toHaveBeenCalledWith(
      "/api/v2/platform/templates/tpl-1/clone",
      expect.objectContaining({ method:"POST",body:JSON.stringify({ name:"GPU LVM 标准-双盘" }) })
    ));
    expect(notify).toHaveBeenCalledWith("success","安装模板副本已创建，可继续编辑后发布");
  });

  it("取消或关闭另存为弹窗时不创建副本", async () => {
    render(<DeploymentPage csrfToken="csrf" notify={vi.fn()} go={vi.fn()} initialView="templates" />);
    const open = await screen.findByRole("button", { name:"另存为 GPU LVM 标准" });

    fireEvent.click(open);
    fireEvent.click(screen.getByRole("button", { name:"取消" }));
    expect(screen.queryByRole("dialog", { name:"另存为模板：GPU LVM 标准" })).not.toBeInTheDocument();

    fireEvent.click(open);
    fireEvent.click(screen.getByRole("button", { name:"关闭弹窗" }));
    expect(screen.queryByRole("dialog", { name:"另存为模板：GPU LVM 标准" })).not.toBeInTheDocument();
    expect(vi.mocked(apiRequest)).not.toHaveBeenCalledWith(
      "/api/v2/platform/templates/tpl-1/clone",
      expect.anything()
    );
  });

  it("系统镜像可编辑元数据，存在模板引用时禁止取消管理", async () => {
    render(<DeploymentPage csrfToken="csrf" notify={vi.fn()} go={vi.fn()} initialView="images" />);
    expect(await screen.findByRole("button", { name:"查看配置来源" })).toHaveAttribute("title","查看配置来源");
    const edit = await screen.findByRole("button", { name:"编辑镜像信息" });
    expect(edit).toHaveAttribute("title","编辑镜像信息");
    expect(screen.getByRole("button", { name:"管理安装模板" })).toHaveAttribute("title","管理安装模板");
    fireEvent.click(edit);
    expect(screen.getByRole("heading", { name:"编辑系统镜像：RHEL 8.9 x86_64" })).toBeInTheDocument();
    const name = screen.getByLabelText("工作台显示名称");
    fireEvent.change(name,{ target:{ value:"RHEL 8.9 HPC 标准镜像" } });
    fireEvent.click(screen.getByRole("button", { name:"保存镜像信息" }));
    await vi.waitFor(() => expect(vi.mocked(apiRequest)).toHaveBeenCalledWith(
      "/api/v2/platform/images/img-1",
      expect.objectContaining({ method:"PUT" })
    ));
    expect(screen.getByRole("button", { name:"取消管理" })).toBeDisabled();
    expect(screen.getByRole("button", { name:"取消管理" })).toHaveAttribute("title",expect.stringContaining("2 套安装模板"));
  });

  it("区分可部署与阻断 Profile，并可查看具体问题", async () => {
    render(<DeploymentPage csrfToken="csrf" notify={vi.fn()} go={vi.fn()} initialView="images" />);
    expect(await screen.findByText("可部署 1 / 发现 3")).toBeInTheDocument();
    expect(screen.getAllByText("已阻断")).toHaveLength(2);
    expect(screen.getByText("Confluent 默认 Kickstart")).toBeInTheDocument();
    expect(screen.getByText("2 套安装模板")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name:"修复后可纳入工作台" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name:"修复后可纳入工作台" })[0]).toBeDisabled();
    fireEvent.click(screen.getAllByRole("button", { name:"查看问题" })[0]);
    expect(screen.getByRole("heading", { name:"Profile 检查：legacy-rhel" })).toBeInTheDocument();
    expect(screen.getAllByText(/写死了节点 IP 或主机名/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name:"关闭" }));
    expect(screen.queryByRole("heading", { name:"Profile 检查：legacy-rhel" })).not.toBeInTheDocument();
  });

  it("从服务器 ISO 执行预检并在重复发行版时阻止导入", async () => {
    render(<DeploymentPage csrfToken="csrf" notify={vi.fn()} go={vi.fn()} initialView="images" />);
    fireEvent.click(await screen.findByRole("button", { name:"从 ISO 创建 Profile" }));
    expect(await screen.findByRole("heading", { name:"从 ISO 创建 Confluent Profile" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name:/镜像模板名称/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name:"默认路径中的镜像文件" })).toBeInTheDocument();
    expect(await screen.findByRole("radio", { name:/rhel-8.9-x86_64-dvd.iso/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name:"检查 ISO" }));
    expect(await screen.findByText("禁止导入")).toBeInTheDocument();
    expect(screen.getByText("目标发行版目录已存在，不能重复导入。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name:"确认导入并创建 Profile" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name:"取消" }));
    expect(screen.queryByRole("dialog", { name:"从 ISO 创建 Confluent Profile" })).not.toBeInTheDocument();
  });

  it("可从默认 ISO 库打开服务器文件浏览器并选择其他目录的 ISO", async () => {
    const notify = vi.fn();
    render(<DeploymentPage csrfToken="csrf" notify={notify} go={vi.fn()} initialView="images" />);
    fireEvent.click(await screen.findByRole("button", { name:"从 ISO 创建 Profile" }));
    const browseButton = await screen.findByRole("button", { name:"浏览服务器" });
    await vi.waitFor(() => expect(browseButton).toBeEnabled());
    fireEvent.click(browseButton);
    expect(await screen.findByRole("dialog", { name:"选择服务器中的 ISO" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name:"使用此镜像" })).toBeDisabled();

    fireEvent.keyDown(document,{ key:"Escape" });
    expect(screen.queryByRole("dialog", { name:"选择服务器中的 ISO" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name:"从 ISO 创建 Confluent Profile" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name:"浏览服务器" }));
    expect(await screen.findByRole("dialog", { name:"选择服务器中的 ISO" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name:"服务器根目录" }));
    fireEvent.click(await screen.findByRole("button", { name:/opt.*目录/ }));
    fireEvent.click(await screen.findByRole("button", { name:/rocky-9.4-x86_64.iso.*选择/ }));
    expect(screen.getByRole("button", { name:"使用此镜像" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name:"使用此镜像" }));

    expect(screen.getByRole("radio", { name:/rocky-9.4-x86_64.iso/ })).toBeChecked();
    expect(notify).toHaveBeenCalledWith("success","已选择 rocky-9.4-x86_64.iso，下一步将执行 Confluent 预检");
    expect(screen.queryByRole("dialog", { name:"选择服务器中的 ISO" })).not.toBeInTheDocument();
  });
});
