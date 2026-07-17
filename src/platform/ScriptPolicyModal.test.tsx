import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ScriptPolicyModal, type ScriptPolicyPayload } from "./ScriptPolicyModal";
import type { NodeGroupRecord, ScriptPolicy, ScriptRecord } from "./types";

const groups: NodeGroupRecord[] = [
  { id:"group-gpu",name:"gpu",purpose:"GPU 计算节点",memberExpression:"gpu[01-02]",builtin:false,syncStatus:"synced",assignedNodes:["gpu01","gpu02"] },
  { id:"group-hpc",name:"hpc",purpose:"HPC 节点",memberExpression:"gpu01,cpu01",builtin:false,syncStatus:"synced",assignedNodes:["gpu01","cpu01"] }
];

const scripts: ScriptRecord[] = [
  { id:"script-1",slug:"network-baseline",name:"网络基线",category:"postscript",language:"bash",stage:"post",description:"",status:"published",currentVersionId:"version-1",currentVersion:{ id:"version-1",version:2,content:"#!/bin/bash",checksum:"abc",riskLevel:"medium",publishedAt:"2026-07-14T00:00:00Z" } },
  { id:"script-2",slug:"gpu-tuning",name:"GPU 调优",category:"postscript",language:"python",stage:"firstboot",description:"",status:"published",currentVersionId:"version-2",currentVersion:{ id:"version-2",version:1,content:"print('ok')",checksum:"def",riskLevel:"medium",publishedAt:"2026-07-14T00:00:00Z" } }
];

describe("脚本应用策略编辑器", () => {
  it("支持节点组继承、成员排除和独立节点混合选择", async () => {
    const user=userEvent.setup();
    const onSubmit=vi.fn<(payload:ScriptPolicyPayload) => void>();
    render(<ScriptPolicyModal open value={null} groups={groups} nodes={["gpu01","gpu02","cpu01","login01"]} scripts={scripts} saving={false} onClose={vi.fn()} onSubmit={onSubmit} />);

    expect(screen.queryByLabelText("脚本作用范围")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("策略名称"),"GPU 安装基线");
    await user.click(screen.getByRole("checkbox",{ name:/^gpu GPU 计算节点/ }));
    expect(screen.getByRole("checkbox",{ name:/^gpu01 由节点组自动包含/ })).toBeChecked();
    const inheritedNode=screen.getByRole("checkbox",{ name:/^gpu02 由节点组自动包含/ });
    await user.click(inheritedNode);
    expect(screen.getByRole("checkbox",{ name:/^gpu02 已从所选节点组排除/ })).not.toBeChecked();
    await user.click(screen.getByRole("checkbox",{ name:/^login01 未选择/ }));
    await user.click(screen.getByRole("checkbox",{ name:/^网络基线/ }));
    await user.click(screen.getByRole("button",{ name:"创建并应用" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      scopeType:"group",
      groupNames:["gpu"],
      nodeNames:["login01"],
      excludedNodeNames:["gpu02"],
      scripts:[{ scriptId:"script-1",versionId:"version-1",sortOrder:100 }]
    });
  });

  it("只选择独立节点时自动保存为节点策略", async () => {
    const user=userEvent.setup();
    const onSubmit=vi.fn<(payload:ScriptPolicyPayload) => void>();
    render(<ScriptPolicyModal open value={null} groups={groups} nodes={["gpu01","login01"]} scripts={scripts} saving={false} onClose={vi.fn()} onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText("策略名称"),"登录节点基线");
    await user.click(screen.getByRole("checkbox",{ name:/^login01 未选择/ }));
    await user.click(screen.getByRole("checkbox",{ name:/^网络基线/ }));
    await user.click(screen.getByRole("button",{ name:"创建并应用" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      scopeType:"node",
      groupNames:[],
      nodeNames:["login01"]
    })));
  });

  it("编辑全局默认策略时不显示范围选择器和范围对象", async () => {
    const user=userEvent.setup();
    const onSubmit=vi.fn<(payload:ScriptPolicyPayload) => void>();
    const policy: ScriptPolicy = {
      id:"policy-default",name:"全局默认安装策略",description:"兜底策略",scopeType:"global",priority:0,enabled:true,isDefault:true,
      syncStatus:"synced",lastAppliedAt:"",lastError:"",groupNames:[],nodeNames:[],excludedNodeNames:[],effectiveNodeNames:[],
      scripts:[{ scriptId:"script-1",scriptName:"网络基线",versionId:"version-1",version:2,sortOrder:100,params:{} }]
    };
    render(<ScriptPolicyModal open value={policy} groups={groups} nodes={["gpu01","gpu02"]} scripts={scripts} saving={false} onClose={vi.fn()} onSubmit={onSubmit} />);

    expect(screen.queryByLabelText("脚本作用范围")).not.toBeInTheDocument();
    expect(screen.getByText("全局默认策略")).toBeInTheDocument();
    expect(screen.queryByRole("region",{ name:"作用对象" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button",{ name:"保存并应用" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ scopeType:"global",groupNames:[],nodeNames:[],excludedNodeNames:[] })));
  });

  it("没有范围对象或脚本时给出中文校验提示并阻止提交", async () => {
    const user=userEvent.setup();
    const onSubmit=vi.fn();
    render(<ScriptPolicyModal open value={null} groups={groups} nodes={["gpu01"]} scripts={scripts} saving={false} onClose={vi.fn()} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText("策略名称"),"空策略");
    await user.click(screen.getByRole("button",{ name:"创建并应用" }));
    expect(screen.getByRole("alert")).toHaveTextContent("请至少选择一个节点组或节点");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
