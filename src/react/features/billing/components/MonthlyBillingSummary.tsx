import { Form as MobileForm, Card as MobileCard } from "antd-mobile";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { useState, type ReactNode } from "react";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Card, Flex, Form, Tag, Typography } from "antd";
import { FileExcelOutlined } from "@ant-design/icons";

import { exportMonthlyBillingSummary } from "../../../api/settlements";
import { FeeTypeTag } from "../../../components/BillingTags";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { CommandBar, DateInput, HelpPopover } from "../../../components/ui";

const currentMonth = new Date().toISOString().slice(0, 7);

export function MonthlyBillingSummary({ navigationAction }: { navigationAction?: ReactNode }) {
  const mobile = useIsMobileLayout();
  const feedback = useOperationFeedback();
  const [month, setMonth] = useState(currentMonth);
  const [failure, setFailure] = useState<{ month: string; text: string } | null>(null);
  const [exporting, setExporting] = useState(false);

  function changeMonth(next: string) {
    setMonth(next);
    setFailure(null);
  }

  async function exportWorkbook() {
    if (!month || exporting) return;
    setFailure(null);
    setExporting(true);
    try {
      const filename = await exportMonthlyBillingSummary(month);
      feedback.success("月度汇总已生成", `${filename} 已开始下载。`);
    } catch (error) {
      setFailure({ month, text: error instanceof Error ? error.message : "汇总导出失败" });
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
            <HelpPopover label="汇总导出说明">
              <p>
                按 IACUC 和设施汇总当月饲养费及技术服务费明细，供线下报销登记使用。无技术服务费时该列显示
                0.00，零金额的有效记录仍会保留。
              </p>
              <p>伦理经费和实验日期来自 IACUC 索引。报销单经费本编号、单号、金额与备注取自单据跟踪中的已登记报销单。</p>
            </HelpPopover>
            <Tag className="monthly-summary-permission" color="blue">
              管理员或锁定授权账号导出
            </Tag>
          </>
        }
        className="monthly-summary-controls"
        ariaLabel="月度结算汇总操作"
        actions={navigationAction}
        primaryAction={
          <Button
            icon={<FileExcelOutlined aria-hidden />}
            loading={exporting}
            aria-busy={exporting}
            disabled={!month}
            type="primary"
            onClick={() => void exportWorkbook()}
          >
            导出月度汇总 Excel
          </Button>
        }
      />
      {mobile ? (
        <MobileCard title="结算月份">
          <MobileForm layout="vertical">
            <MobileForm.Item label="按月导出费用明细">
              <DateInput
                id="monthly-billing-month"
                label="结算月份"
                picker="month"
                value={month}
                onChange={changeMonth}
              />
            </MobileForm.Item>
          </MobileForm>
          <p>按 IACUC 和设施汇总饲养费及技术服务费。生成后可在浏览器下载列表打开 Excel 文件。</p>
        </MobileCard>
      ) : (
        <Card className="monthly-billing-summary-card" title="月度费用明细">
          <Flex wrap gap={32} align="start">
            <Form className="monthly-summary-form" layout="vertical">
              <Form.Item
                htmlFor="monthly-billing-month"
                label="结算月份"
                required
                validateStatus={month ? undefined : "error"}
                help={month ? undefined : "请选择结算月份后导出"}
              >
                <DateInput
                  id="monthly-billing-month"
                  label="结算月份"
                  picker="month"
                  value={month}
                  disabled={exporting}
                  onChange={changeMonth}
                />
              </Form.Item>
            </Form>
            <Flex vertical gap={8} flex="1 1 320px">
              <Flex wrap align="center" gap={8}>
                <Typography.Text strong>汇总范围</Typography.Text>
                <FeeTypeTag feeType="feeding" />
                <FeeTypeTag feeType="technical_service" />
              </Flex>
              <Typography.Text type="secondary">
                按 IACUC 和设施汇总当月费用，保留金额为零的有效记录。导出的 Excel 可用于线下报销登记。
              </Typography.Text>
            </Flex>
          </Flex>
        </Card>
      )}
      {failure?.month === month ? (
        <Alert
          role="alert"
          showIcon
          title={`${month} 月度汇总导出失败`}
          description={failure.text}
          type="error"
          action={
            <Button
              icon={<ActionIcon name="refresh" />}
              disabled={!month}
              loading={exporting}
              onClick={() => void exportWorkbook()}
            >
              重试导出
            </Button>
          }
        />
      ) : null}
    </section>
  );
}
