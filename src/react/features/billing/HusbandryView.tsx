import { FileExcelOutlined } from "@ant-design/icons";
import { Alert, Flex, Segmented, Tabs, Typography } from "antd";
import { useState, type ReactNode } from "react";
import type { ReportFilters } from "../../../contracts/husbandry";
import { exportHusbandry, useHusbandryReport } from "../../api/husbandry";
import { CommandBar, DateInput, HelpPopover } from "../../components/ui";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { PageSkeleton } from "../../components/WorkspaceUi";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { ReportTable } from "./husbandry/ReportTable";
import { HusbandryOverview } from "./husbandry/HusbandryOverview";

const order = [
  "overview",
  "projects",
  "daily",
  "deliveries",
  "support",
  "rooms",
  "species",
  "arrivals",
  "fridays",
  "issues",
];

const scopeLabels = { roomId: "饲养间", species: "动物种类", pi: "项目负责人", iacuc: "IACUC" } as const;
const facilities = [
  { label: "珠江新城", value: "zhujiang" },
  { label: "生物岛", value: "bioisland" },
];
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
  function chooseFacility(facility?: string) {
    setFilters({ ...filters, facility, roomId: undefined });
    reset();
  }
  function changeSection(key: string) {
    setSection(key);
    reset();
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
    <section className="husbandry-report" aria-label="饲养运行报表工作区">
      <CommandBar
        title="饲养运行报表"
        actions={navigationAction}
        context={
          <HelpPopover label="饲养运行报表说明">
            <p>按已保存数量表统计，包含减免和检疫间。每周取周五，月末另列。未确认只数可在伦理项目明细核对。</p>
            <p>
              笼日和只日分别累加每日笼数和登记只数。日均各除以有相应记录的天数，四舍五入取整。部分登记日只计已知小计。
            </p>
            <p>
              完整日 P95 将各表都有笼数的日期按当日总笼数升序排列，取天数乘 95% 后向上取整的位次。少于 20
              个样本时等于最高值，仅供描述负荷。
            </p>
            <p>
              只日是饲养量，同一只动物连续在养两天计 2
              只日。日结余可由上次记录结转，不能据此判断是否当天盘点。分组和导出按当前筛选，课题组按数量表的负责人组合归集。
            </p>
            <p>生物岛非豚鼠按每日结余只数一只一笼折算。豚鼠取实登笼数，缺填待补。折算仅用于报表。</p>
            <p>
              到货按实收日逐笔统计，含分批到货，缺实收数量时仅补入核实量。接收核对沿用整单收齐范围，购入按实际入驻日。生物岛隔离兔只统计启用后可核实的余量，未盘点存量另列待核。
            </p>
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
          aria-label="报表期间"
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
          onChange={chooseFacility}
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
          <HusbandryOverview
            key={report.period + "-" + filters.facility}
            report={report}
            facility={filters.facility}
            visible={section === "overview"}
            navigation={
              <Tabs
                tabBarGutter={16}
                styles={{ header: { marginBottom: 0 } }}
                activeKey={section}
                items={[...report.sections]
                  .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
                  .map((s) => ({
                    key: s.key,
                    label: s.label + (s.key === "issues" ? `（${s.total}）` : ""),
                  }))}
                onChange={changeSection}
              />
            }
            choose={chooseFacility}
            open={changeSection}
            chooseMonth={(value) => {
              setMonth(value);
              setAnnual(false);
              changeSection("overview");
            }}
            drill={(key, value) => {
              setFilters({ ...filters, [key]: value });
              changeSection("projects");
            }}
          />
          {report.undatedReceipts > 0 && (
            <Typography.Text type="secondary">
              有 {report.undatedReceipts} 笔接收缺实际接收日期，已在数据核对清单单列，未计入各期接收笔数。
            </Typography.Text>
          )}
          <ReportTable key={section} section={current} report={report} page={page} setPage={setPage} />
        </>
      ) : query.isPending ? (
        <PageSkeleton variant="table" label="加载饲养运行报表" />
      ) : null}
    </section>
  );
}
