import { FileExcelOutlined } from "@ant-design/icons";
import { Alert, Card, Flex, Segmented, Statistic, Tabs, Typography, type TableProps } from "antd";
import { useState, type ReactNode } from "react";
import type { HusbandryReport, ReportFilters, ReportRow, ReportSection } from "../../../contracts/husbandry";
import { exportHusbandry, useHusbandryReport } from "../../api/husbandry";
import { useQuantitySheetDetail } from "../../api/quantitySheets";
import { CommandBar, DataTable, DateInput, HelpPopover, ModalPresence } from "../../components/ui";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { PageSkeleton } from "../../components/WorkspaceUi";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { QuantityPreviewModal } from "./components/QuantityPreviewModal";
import { IsolationReview } from "./components/IsolationReview";

const scopeLabels = { roomId: "饲养间", species: "动物种类", pi: "项目负责人", iacuc: "IACUC" } as const;
const facilities = [
  { label: "珠江新城", value: "zhujiang" },
  { label: "生物岛", value: "bioisland" },
];
const display = (value: number | string | null) => (value == null || value === "" ? "—" : value);

function Highlights({ report, facility }: { report: HusbandryReport; facility?: string }) {
  const series = report.sections[0].rows.filter((row) => row.facility === (facility || "all"));
  const summary = series.find((r) => r.period === report.period);
  if (!summary) return null;
  const year = report.period.length === 4;
  const monthly = series.filter((r) => String(r.period).length === 7);
  const peak = Math.max(1, ...monthly.map((r) => Number(r.recordedAvgCages) || 0));
  return (
    <Card size="small">
      <Flex vertical gap="small">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(124px,1fr))", gap: 12 }}>
          {Object.entries({
            cages: "期末笼数",
            animals: "期末已确认只数",
            cageDays: "已知笼日",
            recordedAvgCages: "登记日均笼数",
            recordedMaxCages: "单日最高笼数",
            iacucCount: "在养伦理数",
          }).map(([key, label]) => (
            <Statistic key={key} title={label} value={display(summary[key])} />
          ))}
        </div>
        {year && (
          <Flex vertical gap={4}>
            <Typography.Text type="secondary">逐月日均笼数 · 按有笼数登记的日期计算</Typography.Text>
            <Flex wrap gap="small">
              {monthly.map((r) => (
                <Flex key={r.period} vertical gap={2} flex="1 0 60px" style={{ minWidth: 0 }}>
                  <span>{String(r.period).slice(-2)} 月</span>
                  {r.recordedAvgCages != null && (
                    <meter
                      aria-label={r.period + " 月日均笼数"}
                      style={{ width: "100%" }}
                      min={0}
                      max={peak}
                      value={Number(r.recordedAvgCages)}
                    />
                  )}
                  <strong>{display(r.recordedAvgCages)}</strong>
                </Flex>
              ))}
            </Flex>
          </Flex>
        )}
        <Typography.Text type="secondary">
          截至 {report.asOf} · 笼数有登记 {summary.recordedDays} 天，其中完整 {summary.completeDays} 天 ·{" "}
          {summary.status || "已核对"} · 空缺以 — 显示
        </Typography.Text>
        {report.undatedReceipts > 0 && (
          <Typography.Text type="secondary">
            另有 {report.undatedReceipts} 笔接收缺实际接收日期，已在数据核对清单单列，未计入各期接收笔数。
          </Typography.Text>
        )}
      </Flex>
    </Card>
  );
}

function ReportTable({
  section,
  page,
  setPage,
  report,
}: {
  section: ReportSection;
  page: number;
  setPage: (page: number) => void;
  report: HusbandryReport;
}) {
  const [sheetId, setSheetId] = useState("");
  const [review, setReview] = useState<ReportRow>();
  const detail = useQuantitySheetDetail(sheetId);
  const actions = section.rows.some((r) => r.sheetId || r.revision);
  const columns: TableProps<ReportRow>["columns"] = section.columns.map((c) => ({
    key: c.key,
    title: c.label,
    dataIndex: c.key,
    width: ["issue", "status"].includes(c.key) ? 320 : Math.max(120, c.label.length * 16 + 30),
    render: display,
  }));
  if (actions)
    columns.unshift({
      title: "操作",
      key: "actions",
      width: 126,
      render: (_, r) =>
        r.sheetId ? (
          <Button size="small" onClick={() => setSheetId(String(r.sheetId))}>
            查看数量表
          </Button>
        ) : r.revision ? (
          <Button size="small" onClick={() => setReview(r)}>
            核对隔离差额
          </Button>
        ) : null,
    });
  return (
    <>
      <DataTable<ReportRow>
        key={section.key}
        resizeKey={"husbandry-" + section.key}
        rowKey="_id"
        mobileSummary={[
          "period",
          "date",
          "facilityName",
          "roomName",
          "iacuc",
          "batchNo",
          "cages",
          "recordedAvgCages",
          "arrivalIssues",
          "animals",
          "issue",
          "actions",
        ]}
        dataSource={section.rows.map((r, i) => ({ ...r, _id: String(i) }))}
        columns={columns}
        size="small"
        scroll={{ x: "max-content" }}
        pagination={
          section.key === "overview"
            ? false
            : {
                current: page,
                pageSize: report.pageSize,
                showSizeChanger: false,
                total: section.total,
                onChange: setPage,
                showTotal: (n) => `共 ${n} 条`,
              }
        }
        locale={{ emptyText: "本期没有符合筛选条件的记录" }}
      />
      <ModalPresence>
        {sheetId ? (
          <QuantityPreviewModal
            sheet={detail.data?.item}
            loading={detail.isPending}
            error={detail.error?.message}
            onRetry={() => void detail.refetch()}
            onClose={() => setSheetId("")}
          />
        ) : null}
      </ModalPresence>
      <ModalPresence>
        {review ? <IsolationReview row={review} asOf={report.asOf} close={() => setReview(undefined)} /> : null}
      </ModalPresence>
    </>
  );
}

function beijingMonth() {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7);
}
export default function HusbandryView({ navigationAction }: { navigationAction?: ReactNode }) {
  const [month, setMonth] = useState(beijingMonth);
  const [annual, setAnnual] = useState(false);
  const [filters, setFilters] = useState<Omit<ReportFilters, "period">>({});
  const [section, setSection] = useState("overview");
  const [page, setPage] = useState(1);
  const [failure, setFailure] = useState("");
  const [exporting, setExporting] = useState(false);
  const params = { period: annual ? month.slice(0, 4) : month, ...filters };
  const query = useHusbandryReport(params, section, page);
  const report = query.data;
  const current = report?.sections.find((s) => s.key === section);
  const feedback = useOperationFeedback();
  function reset() {
    setPage(1);
    setFailure("");
  }
  async function download() {
    if (!report || exporting) return;
    setFailure("");
    setExporting(true);
    try {
      const file = await exportHusbandry(params, report.version);
      feedback.success("饲养运行报表已生成", file + " 已开始下载。");
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "导出失败");
    } finally {
      setExporting(false);
    }
  }
  const thisYear = Number(beijingMonth().slice(0, 4));
  const reload = () => {
    setFailure("");
    void query.refetch();
  };
  return (
    <section
      className="monthly-billing-summary-layout"
      style={{ gridTemplateColumns: "minmax(0, 1fr)" }}
      aria-label="饲养运行报表工作区"
    >
      <CommandBar
        title="饲养运行报表"
        actions={navigationAction}
        context={
          <HelpPopover label="饲养运行报表说明">
            <p>按已保存数量表统计，包含减免和检疫间。每周取周五，月末另列。未确认只数可在伦理项目明细核对。</p>
            <p>登记日均为已知笼日除以有笼数登记的天数。部分项目缺报时只算已登记的小计，完整日均值另列。</p>
            <p>接收按实收日，购入按实际入驻日。生物岛隔离兔只统计启用后可核实的余量，未盘点存量另列待核。</p>
            <p>当期接收只统计期内接收的批次明细，期末待核包含往期未结项。年报待核取最后一期。</p>
            <p>月报总览同时列上月，年报按月累计笼日，期末取最后一期。导出包含当前筛选的全部分表和所有页。</p>
          </HelpPopover>
        }
        primaryAction={
          <Button
            type="primary"
            icon={<FileExcelOutlined />}
            disabled={!report || query.isFetching || query.isError}
            loading={exporting}
            onClick={() => void download()}
          >
            导出 Excel
          </Button>
        }
      />
      <Flex wrap gap="small" align="center">
        <Segmented
          value={annual ? "年报" : "月报"}
          options={["月报", "年报"]}
          onChange={(v) => {
            setAnnual(v === "年报");
            reset();
          }}
        />
        {annual ? (
          <Select
            aria-label="报表年份"
            value={params.period}
            style={{ width: 112 }}
            onChange={(year) => {
              setMonth(year + "-01");
              reset();
            }}
            options={Array.from({ length: thisYear - 1999 }, (_, i) => ({
              value: String(thisYear - i),
              label: thisYear - i + " 年",
            }))}
          />
        ) : (
          <div style={{ width: 152 }}>
            <DateInput
              label="报表月份"
              picker="month"
              value={month}
              max={beijingMonth()}
              onChange={(value) => {
                if (value) {
                  setMonth(value);
                  reset();
                }
              }}
            />
          </div>
        )}
        <Select
          aria-label="设施"
          placeholder="全部设施"
          allowClear
          value={filters.facility}
          options={facilities}
          style={{ flex: "1 0 112px", minWidth: 0, maxWidth: 188 }}
          onChange={(facility) => {
            setFilters({ ...filters, facility, roomId: undefined });
            reset();
          }}
        />
        {(Object.keys(scopeLabels) as Array<keyof typeof scopeLabels>).map((key) => (
          <Select
            key={key}
            aria-label={scopeLabels[key]}
            allowClear
            showSearch={{ optionFilterProp: "label" }}
            placeholder={scopeLabels[key]}
            value={filters[key]}
            options={report?.options[key] ?? []}
            style={{ flex: "1 0 116px", minWidth: 0, maxWidth: 220 }}
            onChange={(value) => {
              setFilters({ ...filters, [key]: value });
              reset();
            }}
          />
        ))}
        <Flex gap="small">
          <Button
            onClick={() => {
              setFilters({});
              reset();
            }}
          >
            重置筛选
          </Button>
          <Button loading={query.isFetching} onClick={reload}>
            刷新
          </Button>
        </Flex>
      </Flex>
      {(failure || query.isError) && (
        <Alert type="error" title={failure || query.error?.message} action={<Button onClick={reload}>重试</Button>} />
      )}
      {report && current ? (
        <>
          <Highlights report={report} facility={filters.facility} />
          <Tabs
            activeKey={section}
            items={report.sections.map((s) => ({
              key: s.key,
              label: s.label + (s.key === "issues" ? `（${s.total}）` : ""),
            }))}
            onChange={(key) => {
              setSection(key);
              reset();
            }}
          />
          <ReportTable key={section} section={current} report={report} page={page} setPage={setPage} />
        </>
      ) : query.isPending ? (
        <PageSkeleton variant="table" label="加载饲养运行报表" />
      ) : null}
    </section>
  );
}
