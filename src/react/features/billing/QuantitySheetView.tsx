import { useUnsavedChanges } from "../../hooks/useUnsavedChanges";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { ResponsiveSwitch as Switch } from "../../components/ui/ResponsiveSwitch";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Flex, Tooltip as AntTooltip, Typography } from "antd";
import { CloseOutlined } from "@ant-design/icons";
import type { SessionUser } from "../../api/contracts";
import type { AssistantTarget } from "../../../contracts/assistant";
import { useQuantitySheetDetail } from "../../api/quantitySheets";
import { Tooltip } from "../../components/Tooltip";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { ActionButton, CommandBar, ModalPresence } from "../../components/ui";
import { AsyncActionButton, ModalShell, PageSkeleton, PageState } from "../../components/WorkspaceUi";
import { QuantitySectionMenu } from "./components/QuantityEditorNavigation";
import { ConfirmSave } from "./components/QuantitySheetModals";
import { SavedQuantitySheets } from "./components/SavedQuantitySheets";
import { QuantitySheetEditorForm } from "./components/QuantitySheetEditorForm";
import { useQuantitySheetEditor, type QuantitySheetEditor } from "./hooks/useQuantitySheetEditor";
import { saveHint } from "./quantitySheetEditorModel";

export function QuantitySheetView({
  user,
  mode,
  navigationAction,
  target,
}: {
  user: SessionUser;
  mode: "entry" | "saved";
  navigationAction?: ReactNode;
  target?: AssistantTarget;
}) {
  const [editingId, setEditingId] = useState("");
  const editor = useQuantitySheetEditor(user, mode, Boolean(editingId));
  const editingDetail = useQuantitySheetDetail(editingId);
  const editingSheet = editingDetail.data?.item;
  const {
    draft,
    editorRows,
    initialLoading,
    metadataLoading,
    metadataError,
    metadataHasData,
    metadataReady,
    retryMetadata,
    unit,
    animalDetails,
    setField,
    save,
    startNew,
    loadForEdit,
    editingDialog,
    closeEditor,
    confirmSave,
    setConfirmSave,
    selectedRoom,
    persistSheet,
    lastSaved,
  } = editor;
  const mobile = useIsMobileLayout();
  // Row state is intentionally local. Record the first edit only, rather than
  // collecting all daily values on every keystroke.
  const [original, setOriginal] = useState({
    draft,
    rowCount: editorRows.length,
    editingDialog,
    sourceApplied: false,
  });
  const [rowEdited, setRowEdited] = useState(false);
  const match = editor.iacucMatch;
  if (original.draft.id !== draft.id || original.editingDialog !== editingDialog) {
    setOriginal({ draft, rowCount: editorRows.length, editingDialog, sourceApplied: false });
    setRowEdited(false);
  } else if (
    editingDialog &&
    !original.sourceApplied &&
    match &&
    match.iacuc === draft.iacuc &&
    match.iacuc.trim().toUpperCase() === original.draft.iacuc &&
    (!match.project || draft.project === match.project) &&
    (!match.funding || draft.funding === match.funding)
  ) {
    // Editing protects the saved names. Only the initial project and funding
    // lookup can refresh the baseline, never a concurrent manual edit.
    setOriginal({
      ...original,
      sourceApplied: true,
      draft: {
        ...original.draft,
        iacuc: match.iacuc,
        project: match.project || original.draft.project,
        funding: match.funding || original.draft.funding,
      },
    });
  }
  const markEdited = useCallback(() => setRowEdited(true), []);
  const changed =
    rowEdited ||
    editorRows.length !== original.rowCount ||
    Boolean(editor.paperFiles?.length) ||
    (draft !== original.draft &&
      (Object.keys(draft) as (keyof typeof draft)[]).some((key) => draft[key] !== original.draft[key]));
  const dirty = (mode === "entry" || editingDialog) && changed;
  const confirmLeave = useUnsavedChanges(dirty, save.isPending);
  function leave(action: () => void) {
    if (save.isPending) return;
    if (!dirty) action();
    else
      void confirmLeave().then((approved) => {
        if (approved) action();
      });
  }
  const openEditor = useCallback((id: string) => setEditingId(id), []);
  const dismissEditor = useCallback(() => {
    setEditingId("");
    closeEditor();
  }, [closeEditor]);

  useEffect(() => {
    if (
      !editingId ||
      editingDetail.isFetching ||
      editingDetail.isError ||
      !editingSheet ||
      editingSheet.lockedForSettlement
    )
      return;
    loadForEdit(editingSheet);
    setEditingId("");
  }, [editingDetail.isError, editingDetail.isFetching, editingId, editingSheet, loadForEdit]);

  const editingFormVisible = editingDialog && !editingId && metadataHasData;
  const sectionMenu = !mobile && (
    <QuantitySectionMenu rowCount={editorRows.length} disabled={!metadataHasData || save.isPending} />
  );
  const editSave = (
    <ActionButton
      icon={<ActionIcon name="save" />}
      form="quantity-sheet-entry-form"
      loading={save.isPending}
      disabled={!metadataReady}
      tone="primary"
      type="submit"
    >
      保存统计表
    </ActionButton>
  );
  const entryToolbar =
    mode === "entry" ? (
      <CommandBar
        ariaLabel="数量统计表录入操作"
        title="录入数量统计表"
        className="quantity-entry-toolbar"
        sticky
        context={
          <Tooltip
            content={unit === "animal_day" ? "当前房间按只/天计费，动物数量必须填写。" : "打开后记录动物数量变化。"}
          >
            <div
              className={`quantity-animal-control ${animalDetails ? "enabled" : ""} ${unit === "animal_day" ? "required locked" : ""}`}
            >
              <Switch
                aria-label="动物数量"
                checked={animalDetails}
                disabled={unit === "animal_day"}
                onChange={(checked) => setField("animalDetailEnabled", checked)}
              />
              <span>动物数量</span>
            </div>
          </Tooltip>
        }
        actions={
          <>
            {navigationAction}
            {sectionMenu}
          </>
        }
        responsiveActions={[
          {
            key: "new-quantity-sheet",
            icon: <ActionIcon name="create" />,
            label: "新建",
            disabled: save.isPending,
            onClick: () => leave(startNew),
          },
        ]}
        primaryAction={
          <QuantitySaveTooltip editor={editor}>
            <AsyncActionButton
              icon={<ActionIcon name="save" />}
              className="primary quantity-entry-save-button"
              type="submit"
              form="quantity-sheet-entry-form"
              pending={save.isPending}
              pendingLabel="保存中..."
              disabled={!metadataReady}
            >
              保存统计表
            </AsyncActionButton>
          </QuantitySaveTooltip>
        }
      />
    ) : null;

  const entryHeader = (
    <>
      {entryToolbar}
      {mode === "entry" && lastSaved ? (
        <Alert
          aria-label="上次成功保存的数量统计表"
          role="status"
          type="success"
          showIcon
          title={
            <Flex align="center" gap={16} wrap>
              <strong>上次成功保存</strong>
              <Typography.Text strong>{lastSaved.iacuc}</Typography.Text>
              <Typography.Text>{lastSaved.month}</Typography.Text>
              <Typography.Text>房间 {lastSaved.roomName || "未标注"}</Typography.Text>
              <Typography.Text type="secondary">
                <time dateTime={lastSaved.savedAt}>
                  {new Date(lastSaved.savedAt).toLocaleTimeString("zh-CN", {
                    hour: "2-digit",
                    minute: "2-digit",
                    hour12: false,
                  })}
                </time>
              </Typography.Text>
            </Flex>
          }
        />
      ) : null}
    </>
  );

  if (initialLoading)
    return (
      <section className="billing-layout quantity-billing-layout react-quantity-layout">
        {entryHeader}
        <PageSkeleton embedded label="数量统计表" variant="form" />
      </section>
    );
  if (mode === "entry" && metadataError && !metadataHasData) {
    return (
      <section className="billing-layout quantity-billing-layout react-quantity-layout">
        {entryHeader}
        <PageState title="房间或负责人配置加载失败" retry={retryMetadata} />
      </section>
    );
  }

  return (
    <section className="billing-layout quantity-billing-layout react-quantity-layout">
      {entryHeader}
      {mode === "entry" && metadataError && metadataHasData ? (
        <Alert
          role="alert"
          type="error"
          showIcon
          title="房间或负责人配置更新失败，草稿已保留"
          action={<Button onClick={retryMetadata}>重试</Button>}
        />
      ) : null}
      {mode === "entry" ? (
        <QuantitySheetEditorForm onEdited={markEdited} editor={editor} user={user} mode={mode} />
      ) : (
        <SavedQuantitySheets onEdit={openEditor} navigationAction={navigationAction} target={target} />
      )}
      <ModalPresence>
        {mode === "saved" && (editingId || editingDialog) ? (
          <ModalShell
            ariaLabel="编辑数量统计表"
            className="quantity-edit-modal"
            busy={save.isPending}
            onClose={() => leave(dismissEditor)}
          >
            <div className="modal-shell-head">
              <div>
                <h2>编辑数量统计表</h2>
                <p style={{ overflowWrap: "anywhere" }}>
                  {editingId
                    ? editingDetail.isError
                      ? "读取失败，可重试或关闭。"
                      : editingSheet?.lockedForSettlement
                        ? `${editingSheet.month} · ${editingSheet.iacuc}`
                        : "正在读取统计表…"
                    : `${draft.month} · ${draft.iacuc}`}
                </p>
              </div>
              <Flex role="group" aria-label={mobile ? undefined : "编辑数量统计表操作"} align="center" gap={8} wrap>
                <ActionButton
                  aria-label="关闭"
                  icon={mobile ? undefined : <CloseOutlined aria-hidden />}
                  disabled={save.isPending}
                  onClick={() => leave(dismissEditor)}
                >
                  关闭
                </ActionButton>
                {!mobile && editingFormVisible ? (
                  <>
                    {sectionMenu}
                    <QuantitySaveTooltip editor={editor}>{editSave}</QuantitySaveTooltip>
                  </>
                ) : null}
              </Flex>
            </div>
            <div className="modal-shell-body">
              {editingId ? (
                editingDetail.isError ? (
                  <PageState
                    title="数量统计表加载失败"
                    detail={editingDetail.error?.message}
                    retry={() => void editingDetail.refetch()}
                  />
                ) : editingSheet?.lockedForSettlement ? (
                  <PageState title="数量统计表已锁定" detail="该数量统计表已用于结算，不能编辑或删除。" />
                ) : (
                  <PageSkeleton compact label="编辑数量统计表" rows={4} variant="form" />
                )
              ) : metadataError && !metadataHasData ? (
                <PageState title="房间或负责人配置加载失败" retry={retryMetadata} />
              ) : metadataLoading && !metadataHasData ? (
                <PageSkeleton compact label="房间与负责人配置" rows={4} variant="form" />
              ) : (
                <div className="react-quantity-layout quantity-edit-context">
                  {metadataError ? (
                    <Alert
                      role="alert"
                      type="error"
                      showIcon
                      title="房间或负责人配置更新失败，草稿已保留"
                      action={<Button onClick={retryMetadata}>重试</Button>}
                    />
                  ) : null}
                  <QuantitySheetEditorForm onEdited={markEdited} editor={editor} user={user} mode={mode} />
                </div>
              )}
            </div>
            {mobile && editingFormVisible ? (
              <div className="react-quantity-layout quantity-edit-submit" role="group" aria-label="编辑数量统计表操作">
                {editSave}
              </div>
            ) : null}
          </ModalShell>
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {confirmSave ? (
          <ConfirmSave
            key={confirmSave.sheet.id}
            sheet={confirmSave.sheet}
            room={selectedRoom}
            paperFileCount={confirmSave.paperFiles.length}
            hasSavedPaper={Boolean(editor.savedPaperAttachment)}
            onCancel={() => setConfirmSave(null)}
            onConfirm={() => void persistSheet()}
            pending={save.isPending}
          />
        ) : null}
      </ModalPresence>
    </section>
  );
}

function QuantitySaveTooltip({ editor, children }: { editor: QuantitySheetEditor; children: ReactNode }) {
  const [hint, setHint] = useState("保存前核对统计表");
  const [open, setOpen] = useState(false);
  function showHint(visible: boolean) {
    setOpen(visible);
    if (!visible || !editor.metadataReady) return;
    // Read the local drafts on demand. The initial editor rows omit later keystrokes.
    const rows = editor.editorRows.map((row, index) => editor.rowRefs.current[index]?.getRow() ?? row);
    setHint(saveHint(rows, editor.animalDetails));
  }
  return (
    <AntTooltip
      title={editor.metadataReady ? hint : "房间或负责人配置尚未就绪"}
      destroyOnHidden
      trigger="hover"
      open={open}
      onOpenChange={showHint}
    >
      {/* The confirmation modal moves focus during commit. Avoid the trigger's synchronous blur flush. */}
      <span
        className="tooltip-anchor"
        onFocus={() => showHint(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(false)}
      >
        {children}
      </span>
    </AntTooltip>
  );
}
