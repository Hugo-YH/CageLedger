import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { Radio as MobileRadio } from "antd-mobile";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { useRef, useState } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Form, Radio, Typography } from "antd";
import { Modal } from "../../components/ui/Modal";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { downloadQuarantine } from "../../api/quarantine";

const reportKinds = [
  { value: "quarantine", label: "实验动物检疫检测报告" },
  { value: "self", label: "实验动物自检检测报告" },
];

export function BatchReportExport({
  batchId,
  open,
  onClose,
  readBlocked = false,
}: {
  batchId: string;
  open: boolean;
  onClose: () => void;
  readBlocked?: boolean;
}) {
  const mobile = useIsMobileLayout();
  const feedback = useOperationFeedback();
  const [kind, setKind] = useState("quarantine");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const lock = useRef(false);
  function changeKind(value: string) {
    setKind(value === "self" ? "self" : "quarantine");
    setStatus("");
    setError("");
  }
  async function download() {
    if (lock.current || readBlocked) return;
    lock.current = true;
    setLoading(true);
    setError("");
    setStatus("正在生成汇总 PDF…");
    try {
      const filename = await downloadQuarantine(`batches/${batchId}/summary?kind=${kind}`);
      setStatus("");
      feedback.success("检疫汇总 PDF 已生成，下载已开始", filename);
    } catch (e) {
      setStatus("");
      setError(e instanceof Error ? e.message : "汇总报告下载失败");
    } finally {
      lock.current = false;
      setLoading(false);
    }
  }
  return (
    <Modal
      title="导出检测汇总报告"
      rootClassName="app-modal-root"
      open={open}
      onCancel={onClose}
      footer={[
        <Button key="close" onClick={onClose}>
          关闭
        </Button>,
        <Button
          key="download"
          type="primary"
          icon={<ActionIcon name="download" />}
          disabled={readBlocked}
          loading={loading}
          onClick={() => void download()}
        >
          下载汇总PDF
        </Button>,
      ]}
    >
      <Form layout="vertical">
        <Form.Item label="报告标题">
          {mobile ? (
            <div role="radiogroup" aria-label="报告标题" className="quarantine-report-kind">
              <MobileRadio.Group value={kind} disabled={loading} onChange={(value) => changeKind(String(value))}>
                {reportKinds.map((option) => (
                  <MobileRadio key={option.value} value={option.value}>
                    {option.label}
                  </MobileRadio>
                ))}
              </MobileRadio.Group>
            </div>
          ) : (
            <Radio.Group
              aria-label="报告标题"
              value={kind}
              disabled={loading}
              onChange={(event) => changeKind(String(event.target.value))}
              options={reportKinds}
            />
          )}
        </Form.Item>
      </Form>
      <Typography.Paragraph>
        按旧报告的项目分组汇总当前批次。更正替代原记录，复检单独列明；标题选择不会筛除批次中的动物来源。
        结果按阳性实验组数/已检测实验组数显示，不折算混样动物数。
      </Typography.Paragraph>
      <Typography.Paragraph type="secondary">
        含未出具记录时标为汇总草稿；已出具记录读取冻结快照。签名栏留空，已有报告原件保留。
      </Typography.Paragraph>
      {readBlocked && <Alert type="warning" title="重新读取批次详情后才能导出。请关闭弹窗并重试读取。" />}
      {error && <Alert type="error" title={error} />}
      <Typography.Paragraph role="status" aria-live="polite">
        {status}
      </Typography.Paragraph>
    </Modal>
  );
}
