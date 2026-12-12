import { ResponsiveImage as Image } from "../../components/ui/ResponsiveImage";
import { ResponsiveInput as Input } from "../../components/ui/ResponsiveInput";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { useEffect, useMemo, useRef, useState } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, InputNumber, Space, Typography, Upload } from "antd";
import { Modal } from "../../components/ui/Modal";
import type { QuarantineAttachment, QuarantineTest } from "../../../contracts/quarantine";
import { downloadQuarantine, useQuarantineAttachmentWrite } from "../../api/quarantine";

type Props = {
  test: QuarantineTest;
  attachments: QuarantineAttachment[];
  persist?: (deferRefresh?: boolean) => Promise<QuarantineTest>;
  onVersion?: (t: QuarantineTest) => void;
  busy?: boolean;
  accessDenied?: boolean;
  onBusy?: (busy: boolean) => void;
  onDirty?: (id: string, dirty: boolean) => void;
};
export function RecordAttachments({
  test,
  attachments,
  persist,
  onVersion,
  busy,
  onBusy,
  onDirty,
  accessDenied,
}: Props) {
  const feedback = useOperationFeedback();
  const write = useQuarantineAttachmentWrite();
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [uploading, setUploading] = useState(false);
  const [sampleId, setSampleId] = useState(test.samples[0]?.id ?? "");
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [category, setCategory] = useState(test.method === "parasite" ? "体外" : "原始记录");
  useEffect(() => {
    if (test.method === "parasite" && !test.samples.some((sample) => sample.id === sampleId)) {
      setSampleId(test.samples[0]?.id ?? "");
    }
  }, [sampleId, test.method, test.samples]);
  async function upload(file: File) {
    if (!persist || lock.current || busy || accessDenied) return;
    lock.current = true;
    setUploading(true);
    onBusy?.(true);
    setError("");
    setStatus("正在保存草稿并上传原始资料…");
    try {
      const current = await persist(true);
      const res = await write.mutateAsync({
        path: `tests/${test.id}/attachments?${new URLSearchParams({ sampleId: test.method === "parasite" ? sampleId : "", projectIds: JSON.stringify(projectIds), category, expectedUpdatedAt: current.updatedAt })}`,
        file,
        batchId: test.batchId,
        testId: test.id,
      });
      onVersion?.(res.test);
      setStatus("");
      feedback.success("检疫原始资料已上传", file.name);
    } catch (e) {
      setStatus("");
      setError(e instanceof Error ? e.message : "上传失败");
    } finally {
      lock.current = false;
      setUploading(false);
      onBusy?.(false);
    }
  }
  const items = useMemo(
    () =>
      attachments
        .filter((a) => a.testId === test.id && !a.removed)
        .sort(
          (a, b) =>
            (a.position ?? 0) - (b.position ?? 0) ||
            (a.uploadedAt ?? a.updatedAt).localeCompare(b.uploadedAt ?? b.updatedAt) ||
            a.id.localeCompare(b.id),
        ),
    [attachments, test.id],
  );
  return (
    <>
      {!accessDenied && (
        <>
          {error && <Alert type="error" title={error} />}
          <Typography.Text role="status" aria-live="polite">
            {status}
          </Typography.Text>
          {persist && (
            <Space wrap>
              {test.method === "parasite" && (
                <>
                  <Select
                    aria-label="附件样本"
                    value={sampleId || undefined}
                    placeholder="选择样本"
                    options={test.samples.map((s) => ({ value: s.id, label: `样本 ${s.number}` }))}
                    onChange={setSampleId}
                  />
                  <Select
                    aria-label="附件分类"
                    value={category}
                    options={["体内", "体外"].map((value) => ({ value, label: value }))}
                    onChange={setCategory}
                  />
                </>
              )}
              <Select
                mode="multiple"
                aria-label="附件检测项目"
                placeholder="图中检测项目（可多选）"
                value={projectIds}
                options={test.projects.map((p) => ({ value: p.id, label: p.name }))}
                onChange={setProjectIds}
              />
              <Upload
                disabled={
                  busy ||
                  uploading ||
                  write.isPending ||
                  (test.method === "parasite" && !test.samples.some((s) => s.id === sampleId))
                }
                accept=".png,.jpg,.jpeg,.tif,.tiff,.pdf,.xlsx,.xls"
                showUploadList={false}
                beforeUpload={(file) => {
                  void upload(file);
                  return false;
                }}
              >
                <Button
                  icon={<ActionIcon name="upload" />}
                  aria-label="上传原始资料"
                  disabled={
                    busy ||
                    uploading ||
                    write.isPending ||
                    (test.method === "parasite" && !test.samples.some((s) => s.id === sampleId))
                  }
                  loading={uploading}
                >
                  上传原始资料
                </Button>
              </Upload>
              <Typography.Text type="secondary">
                {test.method === "parasite" && !test.samples.some((s) => s.id === sampleId)
                  ? "请先添加有效样本并选择关联样本，再上传原始资料。"
                  : "上传时保存当前草稿；图片可关联多个项目。"}
              </Typography.Text>
            </Space>
          )}
          {!items.length && (
            <div className="quarantine-record-empty">尚未上传原始记录。图片将自动排列，PDF、Excel 作为附件留档。</div>
          )}
        </>
      )}
      <div className="quarantine-record-images">
        {items.map((attachment) => (
          <AttachmentCard
            key={`${attachment.id}-${attachment.updatedAt}`}
            attachment={attachment}
            test={test}
            persist={persist}
            onVersion={onVersion}
            busy={busy}
            accessDenied={accessDenied}
            onBusy={onBusy}
            onStatus={setStatus}
            onComplete={(removed, name) => feedback.success(removed ? "检疫附件已移除" : "检疫图片信息已保存", name)}
            onDirty={onDirty}
          />
        ))}
      </div>
    </>
  );
}
function AttachmentCard({
  attachment: a,
  test,
  persist,
  onVersion,
  busy,
  accessDenied,
  onBusy,
  onStatus,
  onComplete,
  onDirty,
}: Omit<Props, "attachments"> & {
  attachment: QuarantineAttachment;
  onStatus: (status: string) => void;
  onComplete: (removed: boolean, name: string) => void;
}) {
  const [draft, setDraft] = useState(a);
  const dirty = Boolean(persist) && JSON.stringify(draft) !== JSON.stringify(a);
  useEffect(() => {
    onDirty?.(a.id, dirty);
    return () => onDirty?.(a.id, false);
  }, [a.id, dirty, onDirty]);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState(false);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const feedback = useOperationFeedback();
  const write = useQuarantineAttachmentWrite();
  async function save(removed = false) {
    if (lock.current || busy || accessDenied) return;
    lock.current = true;
    setSaving(true);
    onBusy?.(true);
    onStatus(removed ? "正在移除附件…" : "正在保存图片信息…");
    try {
      setError("");
      const current = await persist!(true);
      const res = await write.mutateAsync({
        path: `attachments/${a.id}`,
        body: { expectedUpdatedAt: current.updatedAt, item: { ...draft, removed } },
        batchId: test.batchId,
        testId: test.id,
      });
      onVersion?.(res.test);
      setRemove(false);
      onStatus("");
      onComplete(removed, a.name);
    } catch (e) {
      onStatus("");
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      lock.current = false;
      setSaving(false);
      onBusy?.(false);
    }
  }
  if (accessDenied) return null;
  const projectIds = draft.projectIds ?? (draft.projectId ? [draft.projectId] : []);
  return (
    <Card size="small" title={a.name} className="quarantine-attachment-card">
      {error && <Alert type="error" title={error} />}
      {dirty && <Typography.Text type="warning">图片信息尚未保存</Typography.Text>}
      {a.mime.startsWith("image/") ? (
        <Image
          loading="lazy"
          decoding="async"
          className="quarantine-record-image"
          src={`/api/quarantine/attachments/${a.id}?preview=1`}
          alt={draft.caption || a.name}
        />
      ) : (
        <Button
          icon={<ActionIcon name="download" />}
          type="link"
          onClick={() => {
            setError("");
            void downloadQuarantine(`attachments/${a.id}`)
              .then((filename) => feedback.success("检疫附件下载已开始", filename))
              .catch((e: Error) => setError(e.message));
          }}
        >
          下载 {a.name}
        </Button>
      )}
      {persist ? (
        <div className="quarantine-record-image-fields">
          <Select
            mode="multiple"
            aria-label={`${a.name} 检测项目`}
            value={projectIds}
            options={test.projects.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(projectIds) => setDraft({ ...draft, projectIds })}
          />
          {test.method === "parasite" && (
            <Space wrap>
              <Select
                aria-label={`${a.name} 样本`}
                value={draft.sampleId}
                options={test.samples.map((s) => ({ value: s.id, label: s.number }))}
                onChange={(sampleId) => setDraft({ ...draft, sampleId })}
              />
              <Select
                aria-label={`${a.name} 分类`}
                value={draft.category}
                options={["体内", "体外", "原始记录"].map((value) => ({ value, label: value }))}
                onChange={(category) => setDraft({ ...draft, category })}
              />
            </Space>
          )}
          <Input.TextArea
            aria-label={`${a.name} 图注`}
            placeholder="图注或实验说明"
            value={draft.caption ?? ""}
            onChange={(e) => setDraft({ ...draft, caption: e.target.value })}
          />
          <label htmlFor={`attachment-position-${a.id}`}>
            排列顺序（小号在前）
            <InputNumber
              id={`attachment-position-${a.id}`}
              aria-label={`${a.name} 排列顺序`}
              min={0}
              max={100000}
              precision={0}
              value={draft.position ?? 0}
              onChange={(position) => setDraft({ ...draft, position: position ?? 0 })}
            />
          </label>
          <Space wrap>
            <Button
              icon={<ActionIcon name="save" />}
              disabled={busy || saving}
              onClick={() => void save()}
              loading={saving}
            >
              保存图片信息
            </Button>
            <Button
              icon={<ActionIcon name="remove" />}
              danger
              disabled={busy || saving}
              onClick={() => setRemove(true)}
            >
              移除附件
            </Button>
          </Space>
        </div>
      ) : (
        <>
          <p>
            {test.projects
              .filter((p) => projectIds.includes(p.id))
              .map((p) => p.name)
              .join("、")}
          </p>
          <p>
            {a.category} {test.samples.find((s) => s.id === a.sampleId)?.number} {a.caption}
          </p>
        </>
      )}
      <Typography.Paragraph type="secondary">
        上传人：{a.uploadedBy.name} · {a.uploadedAt ?? a.updatedAt}
      </Typography.Paragraph>
      <Modal
        open={remove}
        title="从当前草稿移除此附件？"
        onCancel={() => {
          if (!saving) setRemove(false);
        }}
        onOk={() => void save(true)}
        okButtonProps={{ disabled: busy }}
        confirmLoading={saving}
        cancelButtonProps={{ disabled: saving }}
        okText="移除附件"
      >
        <p>已出具的历史报告和原始上传记录仍会保留。</p>
        {error && <Alert type="error" title={error} />}
      </Modal>
    </Card>
  );
}
