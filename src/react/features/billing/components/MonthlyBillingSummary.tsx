import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { useState, type ReactNode } from "react";
import { Alert, Button, Card, Form, Tag, Typography } from "antd";
import { ExclamationCircleOutlined, FileExcelOutlined } from "@ant-design/icons";

import { exportMonthlyBillingSummary } from "../../../api/settlements";
import { CommandBar, DateInput, HelpPopover } from "../../../components/ui";

const currentMonth = new Date().toISOString().slice(0, 7);

export function MonthlyBillingSummary({ navigationAction }: { navigationAction?: ReactNode }) {
  const feedback = useOperationFeedback();
  const [month, setMonth] = useState(currentMonth);
  const [notice, setNotice] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [exporting, setExporting] = useState(false);

  async function exportWorkbook() {
    setNotice(null);
    setExporting(true);
    try {
      const filename = await exportMonthlyBillingSummary(month);
      feedback.success("月度汇总已生成", `${filename} 已开始下载。`);
    } catch (error) {
      setNotice({ type: "error", text: error instanceof Error ? error.message : "汇总导出失败" });
    } finally {
      setExporting(false);
    }
  }

  return (
    <section className="monthly-billing-summary-layout" aria-label="月度汇总导出工作区">
      <CommandBar
        title="汇总导出"
        context={
          <>
            <HelpPopover label="汇总导出说明" icon={<ExclamationCircleOutlined aria-hidden="true" />}>
              按 IACUC 和设施汇总当月饲养费及技术服务费，供线下报销登记使用。
            </HelpPopover>
            <Tag className="monthly-summary-permission" color="blue">
              管理员或锁定授权账号导出
            </Tag>
          </>
        }
        className="monthly-summary-controls"
        ariaLabel="月度结算汇总操作"
        actions={navigationAction}
        filters={
          <Form className="monthly-summary-form" layout="vertical">
            <Form.Item htmlFor="monthly-billing-month" label="结算月份">
              <DateInput id="monthly-billing-month" label="结算月份" picker="month" value={month} onChange={setMonth} />
            </Form.Item>
          </Form>
        }
        primaryAction={
          <Button
            icon={<FileExcelOutlined aria-hidden />}
            loading={exporting}
            disabled={!month}
            type="primary"
            onClick={() => void exportWorkbook()}
          >
            导出月度汇总 Excel
          </Button>
        }
      />
      <Card className="monthly-billing-summary-card">
        <Alert
          type="info"
          showIcon
          title="导出范围"
          description="包含当月饲养费及技术服务费明细；新增技术服务费列，无该费用时显示0.00，保留零金额有效记录。"
        />
        <Typography.Paragraph className="monthly-summary-hint" type="secondary">
          伦理经费和实验日期来自 IACUC 索引；报销单经费本编号、单号、金额与备注仅使用单据跟踪已登记报销单。
        </Typography.Paragraph>
        {notice ? (
          <Alert
            role={notice.type === "error" ? "alert" : "status"}
            showIcon
            title={notice.text}
            type={notice.type}
            action={
              notice.type === "error" ? (
                <Button disabled={!month} loading={exporting} onClick={() => void exportWorkbook()}>
                  重试导出
                </Button>
              ) : undefined
            }
          />
        ) : null}
      </Card>
    </section>
  );
}
