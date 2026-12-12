import { ResponsiveInput as Input } from "../../components/ui/ResponsiveInput";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { useUnsavedChanges } from "../../hooks/useUnsavedChanges";
import { useState, type ReactNode } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Form, Space } from "antd";
import { Modal } from "../../components/ui/Modal";
import type { QuarantineOverview } from "../../../contracts/quarantine";
import { useQuarantineWrite } from "../../api/quarantine";

export function BatchCompletion({
  detail,
  readBlocked = false,
  accessDenied = false,
  readFeedback,
}: {
  detail: QuarantineOverview;
  readBlocked?: boolean;
  accessDenied?: boolean;
  readFeedback?: ReactNode;
}) {
  const feedback = useOperationFeedback();
  const [open, setOpen] = useState(false);
  const [conclusionOpen, setConclusionOpen] = useState(false);
  const [conclusion, setConclusion] = useState(detail.item.conclusion);
  const [handling, setHandling] = useState(detail.item.handling);
  const [error, setError] = useState("");
  const write = useQuarantineWrite();
  const reasons = detail.completionReasons;
  const confirmLeave = useUnsavedChanges(
    conclusionOpen && (conclusion !== detail.item.conclusion || handling !== detail.item.handling),
    write.isPending,
  );
  async function complete() {
    if (readBlocked) return;
    try {
      await write.mutateAsync({
        path: `batches/${detail.item.id}/complete`,
        body: {
          expectedUpdatedAt: detail.item.updatedAt,
          expectedTestVersions: Object.fromEntries(detail.tests.map((t) => [t.id, t.updatedAt])),
        },
      });
      feedback.success("整批检疫已确认完成", detail.item.name);
      setOpen(false);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "确认失败");
    }
  }
  async function saveConclusion() {
    if (readBlocked) return;
    try {
      await write.mutateAsync({
        path: `batches/${detail.item.id}`,
        method: "PUT",
        body: {
          item: { ...detail.item, conclusion, handling },
          expectedUpdatedAt: detail.item.updatedAt,
        },
      });
      feedback.success("检疫结论已保存", detail.item.name);
      setConclusionOpen(false);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    }
  }
  if (accessDenied) return null;
  if (detail.item.completedAt)
    return (
      <Alert
        type="success"
        title={`整批已检疫 · 确认人：${detail.item.completedBy?.name ?? ""}`}
        description={`覆盖的 ${detail.item.sources.length} 个来源统一关联本批次报告，包括未直接采样的动物。`}
      />
    );
  return (
    <Space orientation="vertical">
      <Alert type="info" title={reasons.length ? reasons.join("；") : "三类检测已完成，可以确认整批检疫完成"} />
      <Button
        icon={<ActionIcon name="edit" />}
        disabled={readBlocked}
        onClick={() => {
          setConclusion(detail.item.conclusion);
          setHandling(detail.item.handling);
          setConclusionOpen(true);
        }}
      >
        {detail.item.conclusion ? "修改检疫结论" : "填写检疫结论"}
      </Button>
      <Button
        icon={<ActionIcon name="reserve" />}
        type="primary"
        disabled={readBlocked || Boolean(reasons.length)}
        onClick={() => setOpen(true)}
      >
        确认检疫完成
      </Button>
      <Modal
        open={conclusionOpen}
        title="填写检疫结论"
        onCancel={() => {
          if (!write.isPending)
            void confirmLeave().then((leave) => {
              if (leave) setConclusionOpen(false);
            });
        }}
        cancelButtonProps={{ disabled: write.isPending }}
        closable={!write.isPending}
        onOk={() => void saveConclusion()}
        okButtonProps={{ disabled: readBlocked }}
        confirmLoading={write.isPending}
        okText="保存检疫结论"
      >
        {readFeedback}
        <Form layout="vertical" disabled={write.isPending}>
          <Form.Item label="最终结论" required>
            <Input.TextArea
              aria-label="检疫最终结论"
              value={conclusion}
              onChange={(event) => setConclusion(event.target.value)}
            />
          </Form.Item>
          <Form.Item label="异常处理说明">
            <Input.TextArea
              aria-label="异常处理说明"
              value={handling}
              onChange={(event) => setHandling(event.target.value)}
            />
          </Form.Item>
        </Form>
        {error && <Alert type="error" title={error} />}
      </Modal>
      <Modal
        open={open}
        title="确认整批检疫完成"
        onCancel={() => {
          if (!write.isPending) setOpen(false);
        }}
        cancelButtonProps={{ disabled: write.isPending }}
        closable={!write.isPending}
        onOk={() => void complete()}
        okButtonProps={{ disabled: readBlocked }}
        confirmLoading={write.isPending}
        okText="确认整批已检疫"
      >
        {readFeedback}
        <p>
          将本批次覆盖的 {detail.item.sources.length}{" "}
          个来源统一标记为已检疫，并关联已出具的报告。未直接采样的动物同样属于本次检疫覆盖范围。
        </p>
        <p>最终结论：{detail.item.conclusion}</p>
        {error && <Alert type="error" title={error} />}
      </Modal>
    </Space>
  );
}
