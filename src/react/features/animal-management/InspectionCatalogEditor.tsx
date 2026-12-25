import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { ResponsiveInput } from "../../components/ui/ResponsiveInput";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { useMemo, useState, useSyncExternalStore } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Empty, Form, Segmented, Space, Tag, Tree, TreeSelect, Typography } from "antd";
import { Modal } from "../../components/ui/Modal";

import { createClientId } from "../../../domain/id";
import {
  catalogDiff,
  catalogTreeData,
  catalogWorkingCopyReducer,
  nextChildCode,
} from "../../../domain/inspectionCatalog";
import type { CatalogWorkingCopy, CatalogTreeNode } from "../../../domain/inspectionCatalog";
import { usePublishInspectionCatalogDraft, useSaveInspectionCatalogDraft } from "../../api/animalManagement";
import { ApiError } from "../../api/client";
import type { InspectionCatalogDraftResponse, InspectionCatalogNode, InspectionModuleCode } from "../../api/contracts";
import { CommandBar, HelpPopover, ModalPresence } from "../../components/ui";
import { observeViewportResize } from "../../components/ui/mobileViewport";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { InspectionNodeForm } from "./InspectionNodeForm";
import { InspectionPublishModal } from "./InspectionPublishModal";

// Tree needs a numeric viewport to virtualize the expanded catalog. A CSS
// max-height alone leaves every off-screen node mounted during theme changes.
function catalogViewportHeight() {
  return Math.min(Math.floor(window.innerHeight * 0.64), 680);
}

interface ParentOption {
  value: string;
  title: string;
  children?: ParentOption[];
}

function selectableParents(nodes: CatalogTreeNode[]): ParentOption[] {
  return nodes.flatMap((node) => {
    if (node.nodeType === "ITEM" || node.nodeType === "MODULE") return [];
    return [{ value: node.key, title: node.title, children: node.children && selectableParents(node.children) }];
  });
}

function parentPaths(nodes: ParentOption[], path = ""): Array<{ value: string; label: string }> {
  return nodes.flatMap((node) => {
    const label = path ? `${path} / ${node.title}` : node.title;
    return [{ value: node.value, label }, ...parentPaths(node.children ?? [], label)];
  });
}

function searchTree(nodes: CatalogTreeNode[], search: string): CatalogTreeNode[] {
  if (!search) return nodes;
  return nodes.flatMap((node) => {
    if (node.title.toLowerCase().includes(search) || node.key.toLowerCase().includes(search)) return [node];
    const children = searchTree(node.children ?? [], search);
    return children.length ? [{ ...node, children }] : [];
  });
}

export function InspectionCatalogEditor({
  draft,
  onExit,
}: {
  draft: InspectionCatalogDraftResponse;
  onExit: () => void;
}) {
  const feedback = useOperationFeedback();
  const mobile = useIsMobileLayout();
  const treeHeight = useSyncExternalStore(observeViewportResize, catalogViewportHeight);
  const { message } = feedback;
  const [operationError, setOperationError] = useState("");
  const saveDraft = useSaveInspectionCatalogDraft();
  const publishCatalog = usePublishInspectionCatalogDraft();

  const [working, setWorking] = useState<CatalogWorkingCopy>(() => ({
    modules: draft.modules,
    nodes: draft.nodes,
  }));
  const [saved, setSaved] = useState<CatalogWorkingCopy>(() => ({
    modules: draft.modules,
    nodes: draft.nodes,
  }));
  const [savedUpdatedAt, setSavedUpdatedAt] = useState(draft.version.updatedAt);
  const [moduleFilter, setModuleFilter] = useState<string>("");
  const [query, setQuery] = useState("");
  const search = mobile ? "" : query.trim().toLowerCase();
  const [formState, setFormState] = useState<{ node: InspectionCatalogNode; isNew: boolean } | null>(null);
  const [selectedCode, setSelectedCode] = useState<string>("");
  const [addOpen, setAddOpen] = useState(false);
  const [addModule, setAddModule] = useState<InspectionModuleCode>("basicAssessment");
  const [addParentCode, setAddParentCode] = useState<string>("");
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishDiff, setPublishDiff] = useState(() => catalogDiff(draft.active.nodes, working.nodes));

  const diff = useMemo(() => catalogDiff(draft.active.nodes, working.nodes), [draft.active.nodes, working.nodes]);
  const changeMap = useMemo(() => new Map(diff.nodes.map((item) => [item.code, item.change])), [diff.nodes]);
  const dirty = useMemo(() => catalogDiff(saved.nodes, working.nodes).nodes.length > 0, [saved.nodes, working.nodes]);
  const treeData = useMemo(
    () =>
      catalogTreeData(working.modules, working.nodes, (moduleFilter || undefined) as InspectionModuleCode | undefined),
    [working.modules, working.nodes, moduleFilter],
  );
  const results = useMemo(() => searchTree(treeData, search), [treeData, search]);
  const parentOptions = useMemo(
    () => selectableParents(catalogTreeData(working.modules, working.nodes, addModule)[0]?.children ?? []),
    [working.modules, working.nodes, addModule],
  );
  const moduleOptions = useMemo(
    () => [
      { label: "全部模块", value: "" },
      ...working.modules.map((module) => ({ label: module.name, value: module.code })),
    ],
    [working.modules],
  );

  async function handleSave(): Promise<boolean> {
    setOperationError("");
    try {
      const payload = await saveDraft.mutateAsync({
        modules: working.modules,
        nodes: working.nodes,
        expectedUpdatedAt: savedUpdatedAt,
      });
      setSaved({ modules: payload.modules, nodes: payload.nodes });
      setSavedUpdatedAt(payload.version.updatedAt);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setOperationError(
          "草稿已被其他管理员更新。当前编辑内容已保留，请记录需保留内容，退出后重新打开最新草稿，再核对保存。",
        );
      } else {
        setOperationError(error instanceof Error ? error.message : "保存草稿失败");
      }
      return false;
    }
  }

  function handleSaveClick() {
    void (async () => {
      if (await handleSave()) feedback.success("巡检目录草稿已保存");
    })();
  }

  function handlePublishClick() {
    void (async () => {
      if (!dirty && diff.nodes.length === 0) {
        message.info("草稿与当前目录一致，没有可发布的内容");
        return;
      }
      if (dirty && !(await handleSave())) return;
      setPublishDiff(catalogDiff(draft.active.nodes, working.nodes));
      setPublishOpen(true);
    })();
  }

  async function handleConfirmPublish() {
    setOperationError("");
    try {
      await publishCatalog.mutateAsync();
      feedback.success("巡检目录已发布并生效");
      onExit();
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : "发布失败");
    }
  }

  function handleAddConfirm() {
    const parent = working.nodes.find((node) => node.code === addParentCode);
    if (!parent) return;
    const siblings = working.nodes.filter((node) => String(node.parentId) === String(parent.id));
    const node: InspectionCatalogNode = {
      id: createClientId(),
      code: nextChildCode(parent, working.nodes),
      moduleId: parent.moduleId,
      moduleCode: parent.moduleCode,
      parentId: String(parent.id),
      nodeType: "ITEM",
      inputType: "severity",
      name: "新条目",
      sortOrder: Math.max(0, ...siblings.map((item) => item.sortOrder || 0)) + 1,
      config: {},
    };
    setAddOpen(false);
    setFormState({ node, isNew: true });
  }

  function handleNodeSave(node: InspectionCatalogNode) {
    setWorking((state) =>
      catalogWorkingCopyReducer(state, formState?.isNew ? { type: "addNode", node } : { type: "applyNode", node }),
    );
    setSelectedCode(node.code);
    setFormState(null);
  }

  function handleNodeDelete(code: string) {
    setWorking((state) => catalogWorkingCopyReducer(state, { type: "removeNode", code }));
    setSelectedCode("");
    setFormState(null);
    message.success("条目已从草稿移除，保存草稿后生效");
  }

  function handleTreeSelect(code: string) {
    const node = working.nodes.find((item) => item.code === code);
    if (!node) return;
    setSelectedCode(code);
    setFormState({ node, isNew: false });
  }

  function closeForm() {
    // Tree uses the selected key to restore focus and scroll after Drawer closes.
    setFormState(null);
  }

  function treeTitle(node: CatalogTreeNode) {
    const change = changeMap.get(node.key);
    return (
      <span className="inspection-tree-title">
        <span className="inspection-tree-name">{node.title}</span>
        {change ? (
          <Tag
            className="inspection-tree-change"
            color={change === "added" ? "green" : change === "modified" ? "orange" : "red"}
          >
            {change === "added" ? "新增" : change === "modified" ? "修改" : "删除"}
          </Tag>
        ) : null}
      </span>
    );
  }

  return (
    <>
      {operationError && !publishOpen ? <Alert showIcon type="error" title={operationError} /> : null}
      <CommandBar
        ariaLabel="巡检目录编辑操作"
        title="编辑巡检标准"
        sticky
        context={
          <Typography.Text type="secondary">
            {dirty ? <Tag color="orange">有未保存的修改</Tag> : <Tag color="green">草稿已保存</Tag>}
            上次保存 {savedUpdatedAt.replace("T", " ").slice(5, 16)}
          </Typography.Text>
        }
        filters={
          <>
            <Segmented
              aria-label="筛选巡检模块"
              className="inspection-editor-module-filter"
              options={moduleOptions}
              value={moduleFilter}
              onChange={(value) => setModuleFilter(String(value))}
            />
            {!mobile && (
              <ResponsiveInput
                aria-label="查找目录条目"
                className="inspection-editor-search"
                placeholder="输入名称或编号查找条目"
                prefix={<ActionIcon name="search" />}
                allowClear
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            )}
          </>
        }
        actions={
          <>
            <Button icon={<ActionIcon name="back" />} onClick={onExit}>
              返回
            </Button>
            <Button icon={<ActionIcon name="create" />} onClick={() => setAddOpen(true)}>
              新增条目
            </Button>
            <Button
              icon={<ActionIcon name="save" />}
              disabled={!dirty || saveDraft.isPending}
              onClick={handleSaveClick}
            >
              保存草稿
            </Button>
          </>
        }
        primaryAction={
          <Button
            type="primary"
            icon={<ActionIcon name="send" />}
            disabled={diff.nodes.length === 0 || saveDraft.isPending || publishCatalog.isPending}
            onClick={handlePublishClick}
          >
            发布
          </Button>
        }
      />
      <Card className="animal-ant-card inspection-editor-panel">
        <div className="inspection-editor-body">
          {results.length ? (
            <Tree
              key={`${moduleFilter}:${search}`}
              aria-label="巡检条目目录"
              className="inspection-editor-tree"
              height={treeHeight}
              treeData={results}
              defaultExpandAll
              showLine
              selectable
              selectedKeys={selectedCode ? [selectedCode] : []}
              titleRender={treeTitle}
              onSelect={(_, { node }) => handleTreeSelect(String(node.key))}
            />
          ) : (
            <Empty description="当前模块没有匹配的条目" />
          )}
        </div>
        <ModalPresence>
          {formState ? (
            <InspectionNodeForm
              key={`${formState.isNew ? "new" : "node"}:${formState.node.id || formState.node.code}`}
              node={formState.node}
              isNew={formState.isNew}
              onSave={handleNodeSave}
              onClose={closeForm}
              onDelete={formState.isNew ? undefined : handleNodeDelete}
            />
          ) : null}
        </ModalPresence>
        <Modal
          className="inspection-add-node-modal"
          open={addOpen}
          title={
            <Space size={4} role="group" aria-label="新增巡检条目">
              新增巡检条目
              <HelpPopover label="新增巡检条目说明">新条目将在保存草稿后纳入目录，发布后进入巡检录入表单。</HelpPopover>
            </Space>
          }
          okText="下一步"
          cancelText="取消"
          onOk={handleAddConfirm}
          onCancel={() => setAddOpen(false)}
          width={420}
        >
          <Form layout="vertical">
            <Form.Item label="巡检模块" required>
              <Select
                aria-label="巡检模块"
                value={addModule}
                onChange={(value) => {
                  setAddModule(value);
                  setAddParentCode("");
                }}
                options={[
                  { value: "basicAssessment", label: "基础评估" },
                  { value: "advancedAssessment", label: "进阶评估" },
                  { value: "abnormalAnimalAssessment", label: "异常动物（小鼠）评估" },
                ]}
              />
            </Form.Item>
            <Form.Item label="所属分类 / 子分类" required>
              {mobile ? (
                <Select
                  aria-label="所属分类 / 子分类"
                  value={addParentCode || undefined}
                  placeholder="选择条目归属的分类"
                  onChange={setAddParentCode}
                  options={parentPaths(parentOptions)}
                />
              ) : (
                <TreeSelect
                  aria-label="所属分类 / 子分类"
                  value={addParentCode || undefined}
                  placeholder="选择条目归属的分类"
                  onChange={setAddParentCode}
                  treeData={parentOptions}
                  treeDefaultExpandAll
                  showSearch={{ treeNodeFilterProp: "title" }}
                />
              )}
            </Form.Item>
          </Form>
        </Modal>
        <InspectionPublishModal
          open={publishOpen}
          diff={publishDiff}
          pending={publishCatalog.isPending}
          error={operationError}
          onCancel={() => setPublishOpen(false)}
          onConfirm={() => void handleConfirmPublish()}
        />
      </Card>
    </>
  );
}
