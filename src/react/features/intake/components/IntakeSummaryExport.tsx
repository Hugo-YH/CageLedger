import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Form, Space, Typography } from "antd";
import dayjs from "dayjs";
import { useState } from "react";

import { useExportIntakeSummary } from "../../../api/intake";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { DateInput, Dialog, HelpPopover } from "../../../components/ui";

export function IntakeSummaryExport({ open, onClose }: { open: boolean; onClose: () => void }) {
  const feedback = useOperationFeedback();
  const [startDate, setStartDate] = useState(() => dayjs().format("YYYY-MM-DD"));
  const [endDate, setEndDate] = useState(() => dayjs().format("YYYY-MM-DD"));
  const exportSummary = useExportIntakeSummary();
  const invalid = !startDate || !endDate || startDate > endDate;
  const close = () => {
    if (!exportSummary.isPending) {
      exportSummary.reset();
      onClose();
    }
  };
  return (
    <Dialog
      open={open}
      title={
        <Space size={4} role="group" aria-label="接收汇总">
          接收汇总
          <HelpPopover label="接收汇总说明">
            导出按预约接收日期分组，入驻饲养按房间排列，直接取材单独列出，保留预约明细和状态。
          </HelpPopover>
        </Space>
      }
      width={560}
      onClose={close}
      footer={
        <Space>
          <Button disabled={exportSummary.isPending} onClick={close}>
            取消
          </Button>
          <Button
            type="primary"
            icon={<ActionIcon name="download" />}
            disabled={invalid}
            loading={exportSummary.isPending}
            onClick={() =>
              exportSummary.mutate(
                { startDate, endDate },
                { onSuccess: (filename) => feedback.success("接收汇总 Word 已生成，下载已开始", filename) },
              )
            }
          >
            导出 Word
          </Button>
        </Space>
      }
    >
      <Form layout="vertical" disabled={exportSummary.isPending}>
        <Form.Item label="开始日期" htmlFor="intake-summary-start">
          <DateInput
            id="intake-summary-start"
            label="开始日期"
            value={startDate}
            onChange={(value) => {
              setStartDate(value);
              exportSummary.reset();
            }}
            required
          />
        </Form.Item>
        <Form.Item
          label="结束日期"
          htmlFor="intake-summary-end"
          validateStatus={startDate > endDate ? "error" : undefined}
          help={startDate > endDate ? "结束日期不能早于开始日期" : undefined}
        >
          <DateInput
            id="intake-summary-end"
            label="结束日期"
            value={endDate}
            onChange={(value) => {
              setEndDate(value);
              exportSummary.reset();
            }}
            required
          />
        </Form.Item>
        <Typography.Paragraph type="secondary">
          按预约接收日期导出，包含开始和结束当天的全部批次（含草稿、已接收），不受当前表格筛选或勾选影响。
        </Typography.Paragraph>
        {exportSummary.isError ? (
          <Alert role="alert" showIcon type="error" title={exportSummary.error.message} />
        ) : null}
      </Form>
    </Dialog>
  );
}
