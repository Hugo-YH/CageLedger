import { ResponsiveInput as Input } from "../../components/ui/ResponsiveInput";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Checkbox as MobileCheckbox } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { Alert, Checkbox, Form, Space, Typography } from "antd";
import type { UploadFile } from "antd";
import { useRef, useState } from "react";

import {
  MAX_ASSISTANT_FEEDBACK_CONTEXT,
  type FeedbackKind,
  type FeedbackSubmission,
} from "../../../contracts/feedback";
import { uploadFeedbackAttachment, useCreateFeedback, useRefreshFeedback } from "../../api/feedback";
import { ApiError } from "../../api/client";
import { Drawer } from "../../components/ui/Drawer";
import { useEditingLayout } from "../../components/ui/useEditingLayout";
import { useLatestRequest } from "../../hooks/useLatestRequest";
import { captureDiagnostics } from "../../diagnostics/collector";
import { APP_VERSION } from "../../version";
import { FeedbackDiagnosticsPreview } from "./FeedbackDiagnosticsPreview";
import { ScreenshotPicker } from "./ScreenshotPicker";
import { KIND_LABEL } from "./feedbackPresentation";
import { useUnsavedChanges } from "../../hooks/useUnsavedChanges";
import { validateAndFocus } from "../../utils/validateAndFocus";

type Draft = { title: string; kind: FeedbackKind; module: string; description: string };

function FeedbackOption({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  children: string;
}) {
  const mobile = useIsMobileLayout();
  if (mobile)
    return (
      <MobileCheckbox checked={checked} disabled={disabled} onChange={onChange} className="feedback-mobile-checkbox">
        {children}
      </MobileCheckbox>
    );
  return (
    <Checkbox checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)}>
      {children}
    </Checkbox>
  );
}

function TitleCount() {
  const title = Form.useWatch("title") as string | undefined;
  return <span>{title?.length ?? 0} / 200</span>;
}

export function FeedbackCreateDrawer({
  build,
  open,
  page,
  assistantRequestId,
  initialAssistantContext,
  initialModule = "",
  defaultIncludeDiagnostics = true,
  submissionNotice,
  onClose,
  onDismissed,
  onCreated,
}: {
  build: string;
  open: boolean;
  page: string;
  assistantRequestId?: string;
  initialAssistantContext?: string;
  initialModule?: string;
  defaultIncludeDiagnostics?: boolean;
  submissionNotice?: string;
  onClose: () => void;
  onDismissed?: () => void;
  onCreated: (id: string) => void;
}) {
  const { mobile, ...titleFocus } = useEditingLayout();
  const feedback = useOperationFeedback();
  const [form] = Form.useForm<Draft>();
  const create = useCreateFeedback({ refresh: false });
  const refreshFeedback = useRefreshFeedback();
  const requestId = useRef(crypto.randomUUID());
  const restoreFocus = useRef(false);
  const attachmentRequestIds = useRef(new Map<string, string>());
  const saving = useRef(false);
  const request = useLatestRequest(open);
  const [files, setFiles] = useState<UploadFile[]>([]);
  const [uploadError, setUploadError] = useState("");
  const [createdId, setCreatedId] = useState("");
  const [busy, setBusy] = useState(false);
  const [assistantContext, setAssistantContext] = useState(initialAssistantContext ?? "");
  const [includeAssistantContext, setIncludeAssistantContext] = useState(Boolean(initialAssistantContext));
  const [includeDiagnostics, setIncludeDiagnostics] = useState(defaultIncludeDiagnostics);
  const [previewDiagnostics, setPreviewDiagnostics] = useState(false);
  const [diagnostics, setDiagnostics] = useState(captureDiagnostics);
  const submission = useRef<FeedbackSubmission | null>(null);
  const [submissionLocked, setSubmissionLocked] = useState(false);
  const environment = {
    appVersion: APP_VERSION,
    build,
    page,
    browser: navigator.userAgent,
    ...(assistantRequestId ? { assistantRequestId } : {}),
  };
  const environmentDescription = `版本 ${environment.appVersion}${environment.build ? ` · Build ${environment.build}` : ""}；当前页面 ${environment.page}；浏览器 ${environment.browser}`;
  const pending = create.isPending || busy;
  const [changed, setChanged] = useState(false);
  const contextChanged = Boolean(
    initialAssistantContext && (!includeAssistantContext || assistantContext !== initialAssistantContext),
  );
  const confirmLeave = useUnsavedChanges(
    open && ((!createdId && (changed || contextChanged)) || files.length > 0),
    pending,
  );
  const close = () => {
    if (saving.current || pending) return;
    void confirmLeave().then((leave) => {
      if (leave && !saving.current) {
        restoreFocus.current = true;
        onClose();
      }
    });
  };
  async function save() {
    if (saving.current || !open) return;
    saving.current = true;
    const isCurrent = request.begin();
    setBusy(true);
    setUploadError("");
    let writtenId = createdId;
    let writeStarted = false;
    let complete = false;
    try {
      const values = submission.current ? null : await validateAndFocus(form);
      // Validation may finish after navigation or a parent closes the drawer.
      // Only a still-active form may start a new business write.
      if (!isCurrent()) return;
      if (!submission.current && values) {
        const context = includeAssistantContext ? assistantContext.trim() : "";
        submission.current = {
          ...values,
          requestId: requestId.current,
          environment,
          ...(context ? { assistantContext: context } : {}),
          ...(includeDiagnostics ? { diagnostics } : {}),
        };
        setSubmissionLocked(true);
      }
      writeStarted = true;
      const item = createdId ? { id: createdId } : (await create.mutateAsync(submission.current!)).item;
      writtenId = item.id;
      if (!createdId && isCurrent()) setCreatedId(item.id);
      // Complete attachments for a write already initiated, even if navigation
      // has retired its UI. A stale completion must not open another drawer.
      const failed: UploadFile[] = [];
      for (const uploadFile of files) {
        const file = uploadFile.originFileObj;
        if (!file) continue;
        try {
          let attachmentRequestId = attachmentRequestIds.current.get(uploadFile.uid);
          if (!attachmentRequestId) {
            attachmentRequestId = crypto.randomUUID();
            attachmentRequestIds.current.set(uploadFile.uid, attachmentRequestId);
          }
          await uploadFeedbackAttachment(item.id, attachmentRequestId, file);
        } catch {
          failed.push(uploadFile);
        }
      }
      if (!isCurrent()) return;
      setFiles(failed);
      if (failed.length) {
        setUploadError("反馈已提交，但部分截图上传失败。本地已保留，可重试。");
        feedback.warning(
          "反馈已提交，截图未全部上传",
          `${failed.length} 张截图已保留，请在当前抽屉重试上传。`,
          `feedback:${item.id}:submission`,
        );
        return;
      }
      feedback.success(createdId ? "反馈截图已补传" : "反馈已提交", undefined, `feedback:${item.id}:submission`);
      complete = true;
    } catch (error) {
      if (!isCurrent()) return;
      if (
        typeof error === "object" &&
        error !== null &&
        "errorFields" in error &&
        Array.isArray(error.errorFields) &&
        error.errorFields.length
      )
        return;
      if (!createdId && error instanceof ApiError && error.status >= 400 && error.status < 500) {
        submission.current = null;
        setSubmissionLocked(false);
      }
      setUploadError(error instanceof Error ? error.message : "提交失败，请重试");
    } finally {
      try {
        if (writeStarted) await refreshFeedback(writtenId || undefined);
      } finally {
        setBusy(false);
        saving.current = false;
      }
    }
    if (complete && isCurrent()) onCreated(writtenId);
  }
  return (
    <Drawer
      destroyOnHidden
      drawerRender={(node) => (
        <div className="feedback-drawer-render" data-feature="feedback">
          {node}
        </div>
      )}
      closable={pending ? { disabled: true } : true}
      keyboard={!pending}
      mask={{ closable: !pending }}
      open={open}
      size={560}
      title="提交反馈"
      onClose={close}
      afterOpenChange={(visible) => {
        if (!visible && restoreFocus.current) {
          restoreFocus.current = false;
          if (onDismissed) requestAnimationFrame(onDismissed);
        }
      }}
      footer={
        <Space>
          <Button disabled={pending} onClick={close}>
            取消
          </Button>
          <Button
            aria-label={createdId && files.length ? "重试上传" : "提交"}
            type="primary"
            disabled={pending}
            loading={pending}
            onClick={() => void save()}
          >
            {createdId && files.length ? "重试上传" : "提交"}
          </Button>
        </Space>
      }
    >
      {submissionNotice ? <Alert showIcon type="info" title={submissionNotice} /> : null}
      <Form
        disabled={Boolean(createdId) || pending || submissionLocked}
        form={form}
        layout="vertical"
        initialValues={{ kind: "bug", module: initialModule, title: "", description: "" }}
        onValuesChange={(_, values: Draft) =>
          setChanged(
            Boolean(values.title || values.module !== initialModule || values.description || values.kind !== "bug"),
          )
        }
      >
        <Form.Item
          name="title"
          label="标题"
          extra={mobile ? <TitleCount /> : undefined}
          rules={[{ required: true, message: "请填写标题" }]}
        >
          <Input {...titleFocus} showCount={mobile ? undefined : true} maxLength={200} />
        </Form.Item>
        <div className="feedback-classification">
          <Form.Item name="kind" label="类型" rules={[{ required: true }]}>
            <Select
              aria-label="类型"
              options={Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label }))}
            />
          </Form.Item>
          <Form.Item name="module" label="涉及模块" rules={[{ required: true, message: "请填写涉及模块" }]}>
            <Input maxLength={100} placeholder="例如：笼位管理" />
          </Form.Item>
        </div>
        <Form.Item name="description" label="问题描述" rules={[{ required: true, message: "请描述遇到的情况" }]}>
          <Input.TextArea
            rows={7}
            maxLength={5000}
            showCount
            placeholder="支持 Markdown 标题、列表、引用和代码；截图请通过附件上传"
          />
        </Form.Item>
        {initialAssistantContext ? (
          <>
            <Form.Item>
              <FeedbackOption
                disabled={Boolean(createdId) || pending || submissionLocked}
                checked={includeAssistantContext}
                onChange={setIncludeAssistantContext}
              >
                附带助手上下文
              </FeedbackOption>
            </Form.Item>
            {includeAssistantContext ? (
              <Form.Item label="助手上下文" extra="可删减或修改这段内容。提交后仅你和管理员可在站内查看。">
                <Input.TextArea
                  aria-label="助手上下文"
                  rows={5}
                  maxLength={MAX_ASSISTANT_FEEDBACK_CONTEXT}
                  showCount
                  value={assistantContext}
                  onChange={(event) => setAssistantContext(event.target.value)}
                />
              </Form.Item>
            ) : null}
          </>
        ) : null}
        <ScreenshotPicker
          canAdd={!createdId && !pending && !submissionLocked}
          canRemove={!pending}
          files={files}
          onError={setUploadError}
          onFiles={setFiles}
        />
      </Form>
      <Alert
        showIcon
        type="info"
        title="将随反馈一并提交的环境信息"
        description={
          assistantRequestId ? (
            <>
              {environmentDescription}
              <div>
                查询编号 <Typography.Text code>{assistantRequestId}</Typography.Text>（仅站内留档）
              </div>
            </>
          ) : (
            environmentDescription
          )
        }
      />
      <section className="feedback-diagnostics" aria-label="反馈诊断选项">
        <Space wrap>
          <FeedbackOption
            checked={includeDiagnostics}
            disabled={pending || submissionLocked}
            onChange={setIncludeDiagnostics}
          >
            提交反馈时附带诊断信息
          </FeedbackOption>
          <Button
            aria-expanded={previewDiagnostics}
            aria-controls="feedback-diagnostics-preview"
            onClick={() => setPreviewDiagnostics((value) => !value)}
          >
            {previewDiagnostics ? "收起诊断信息" : "预览诊断信息"}
          </Button>
        </Space>
        <Typography.Paragraph type="secondary">
          仅附带近期错误、失败请求和简短操作轨迹，最多 50
          条。不会包含表单内容、业务明细或登录凭据；诊断摘要将随反馈同步到项目工单。取消勾选后不会提交该摘要。
        </Typography.Paragraph>
        {previewDiagnostics ? (
          <div id="feedback-diagnostics-preview">
            <FeedbackDiagnosticsPreview snapshot={diagnostics} />
            <Button disabled={pending || submissionLocked} onClick={() => setDiagnostics(captureDiagnostics())}>
              更新诊断信息
            </Button>
          </div>
        ) : null}
      </section>
      {uploadError ? <Alert className="feedback-submit-error" showIcon type="warning" title={uploadError} /> : null}
    </Drawer>
  );
}
