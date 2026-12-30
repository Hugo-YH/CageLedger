import { FileExcelOutlined, ReloadOutlined } from "@ant-design/icons";
import { Alert, Empty, Segmented } from "antd";
import { memo, useCallback, useState, type ReactNode } from "react";
import type { CageMonthFilters, MonthlyCages, RoomMonthlyExport } from "../../../contracts/husbandry";
import { exportMonthlyCages, useMonthlyCages } from "../../api/husbandry";
import { CommandBar, DateInput, HelpPopover, ModalPresence } from "../../components/ui";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { PageSkeleton } from "../../components/WorkspaceUi";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { ExportDialog } from "./husbandry/ExportDialog";
import { TrendCard } from "./husbandry/HusbandryPlots";
import { ProtocolDetails } from "./husbandry/ProtocolDetails";
import { ReportTable } from "./husbandry/ReportTable";
import { type BalanceUnit, previousMonth, roomChoices, selectFacilities } from "./husbandry/model";

function allRooms(period: string): CageMonthFilters {
  return { period, facilities: [], roomIds: [] };
}

export default function HusbandryView({ navigationAction }: { navigationAction?: ReactNode }) {
  const [filters, setFilters] = useState(() => allRooms(previousMonth()));
  const [unit, setUnit] = useState<BalanceUnit>("笼");
  const [failure, setFailure] = useState("");
  const [showExport, setShowExport] = useState(false);
  const [exporting, setExporting] = useState(false);
  const query = useMonthlyCages(filters);
  const report = query.isPlaceholderData ? undefined : query.data;
  const rooms = query.data?.options.rooms ?? [];
  const facilities = new Map(rooms.map((room) => [room.facility, room.facilityName]));
  const mobile = useIsMobileLayout();
  const feedback = useOperationFeedback();
  const canExport = !!report?.sheetCount && !query.isFetching && !query.isError;
  function change(next: CageMonthFilters) {
    setFilters(next);
    setFailure("");
  }
  function reload() {
    setFailure("");
    void query.refetch();
  }
  async function download(options?: RoomMonthlyExport) {
    if (!report || exporting || !canExport) return;
    setFailure("");
    setExporting(true);
    try {
      const file = await exportMonthlyCages(filters, report.version, options);
      feedback.success("饲养运行数据已生成", file + " 已开始下载。");
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "导出失败");
    } finally {
      setShowExport(false);
      setExporting(false);
    }
  }
  const selectProps = {
    mode: "multiple" as const,
    allowClear: true,
    maxTagCount: "responsive" as const,
    size: mobile ? ("large" as const) : ("middle" as const),
    showSearch: { optionFilterProp: "label" },
    disabled: exporting || !rooms.length,
  };
  return (
    <section className="husbandry-report" aria-label="饲养运行数据工作区">
      <CommandBar
        title="饲养运行数据"
        actions={navigationAction}
        context={
          <HelpPopover label="饲养运行数据说明">
            <p>
              只统计所选月份已保存的数量统计表。按笼数或按只数切换月初、日均、月末和在养折线。每天取各表最后的已知结余，无变动时沿用。明确登记的
              0 也计入。
            </p>
            <p>
              上下两根柱分别表示当天新增、减少的动物只数，含按只登记的分笼和转入转出，两项分别合计。仅登记笼数的表不计入动物增减。未登记的数量不从结余差额推算。
            </p>
            <p>
              月初取表内期初或 1 日首次变动前的结余。月初或月末数据不全时不计算净变化，月初为 0
              时不计算变化率。下方用笼表和负责人汇总始终按笼统计。
            </p>
            <p>兔、犬、猴按只登记时，缺少的笼数按一只一笼补算。手填笼数优先，补算不改原表和结算。</p>
            <p>
              日均用每天的已知结余合计除以筛选范围内该单位有记录的天数，四舍五入显示。月末笼数取最后一天。占比按各负责人笼日占所选范围总笼日计算，联合负责人按一组统计。
            </p>
            <p>
              房号后显示月末结余笼数，同一项目负责人在同一饲养间的多个伦理合并统计，缺少记录时显示“—”。点姓名查看个人趋势、各伦理的实验负责人和分房间笼数。点伦理编号查看该伦理的饲养间分布及每日明细。用顶部下拉框切换同一项目负责人名下的伦理。房间占比按当前伦理的总笼日计算。伦理占比按该项目负责人的总笼日计算。导出按月份、设施和饲养间筛选。饲养月报表按房间分文件，列出每个周五和月末的笼数、六类动物增减和月末总只数。也可导出全部项目负责人的汇总和逐日笼数。
            </p>
          </HelpPopover>
        }
        primaryAction={
          <Button
            type="primary"
            icon={<FileExcelOutlined />}
            loading={exporting}
            disabled={!canExport}
            onClick={() => setShowExport(true)}
          >
            导出 Excel
          </Button>
        }
      />
      <ModalPresence>
        {showExport && !query.isError && report && report.sheetCount > 0 ? (
          <ExportDialog
            key={report.version}
            filters={filters}
            report={report}
            busy={exporting || query.isFetching}
            onClose={() => {
              if (!exporting) setShowExport(false);
            }}
            onDownload={download}
          />
        ) : null}
      </ModalPresence>
      <div className="husbandry-filters">
        <DateInput
          label="报表月份"
          picker="month"
          required
          disabled={exporting}
          value={filters.period}
          max={previousMonth()}
          onChange={(value) => {
            if (value && value !== filters.period) change(allRooms(value));
          }}
        />
        <Select<string[]>
          {...selectProps}
          aria-label="设施"
          placeholder="全部设施"
          options={Array.from(facilities, ([value, label]) => ({ value, label }))}
          value={filters.facilities}
          onChange={(values) => change(selectFacilities(filters, values, rooms))}
        />
        <Select<string[]>
          {...selectProps}
          aria-label="饲养间"
          placeholder="全部房间"
          className="husbandry-rooms"
          options={roomChoices(rooms, filters.facilities).map((room) => ({
            value: room.id,
            label:
              facilities.size > 1 && filters.facilities.length !== 1
                ? room.facilityName + " · " + (room.displayName ?? room.name)
                : (room.displayName ?? room.name),
          }))}
          value={filters.roomIds}
          onChange={(roomIds) => change({ ...filters, roomIds })}
        />
        <Segmented<BalanceUnit>
          className="husbandry-units"
          aria-label="在养趋势单位"
          size={mobile ? "large" : "middle"}
          block
          options={[
            { label: "按笼数", value: "笼" },
            { label: "按只数", value: "只" },
          ]}
          value={unit}
          onChange={setUnit}
        />
        <Button
          disabled={exporting || (!filters.facilities.length && !filters.roomIds.length)}
          onClick={() => change(allRooms(filters.period))}
        >
          重置筛选
        </Button>
        <Button
          aria-label="刷新"
          icon={<ReloadOutlined />}
          disabled={exporting}
          loading={query.isFetching}
          onClick={reload}
        >
          刷新
        </Button>
      </div>
      {(failure || query.isError) && (
        <Alert
          type="error"
          title={failure || query.error?.message}
          action={<Button onClick={reload}>重新加载</Button>}
        />
      )}
      {report ? (
        !report.sheetCount ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={filters.period + " 所选范围没有已保存的数量统计表"}
          />
        ) : (
          <ReportContent key={report.version} report={report} unit={unit} />
        )
      ) : (
        !query.isError && <PageSkeleton variant="table" label="加载饲养运行数据" />
      )}
    </section>
  );
}

const ReportContent = memo(function ReportContent({ report, unit }: { report: MonthlyCages; unit: BalanceUnit }) {
  const [selection, setSelection] = useState<{ pi: string; iacuc?: string }>();
  const [principalSearch, setPrincipalSearch] = useState("");
  const [protocolSearch, setProtocolSearch] = useState("");
  const selected = report.principals.find((row) => row.pi === selection?.pi);
  const protocol = selected?.protocols.find((row) => row.iacuc === selection?.iacuc);
  const selectTrend = useCallback(
    (pi?: string, iacuc?: string) => {
      if (!selected) setProtocolSearch("");
      setSelection(pi === undefined ? undefined : { pi, iacuc });
    },
    [selected],
  );
  if (selected && protocol) {
    return (
      <ProtocolDetails
        key={protocol.iacuc}
        report={report}
        selected={selected}
        protocol={protocol}
        unit={unit}
        onSelect={selectTrend}
      />
    );
  }
  return (
    <>
      <TrendCard report={report} selected={selected} unit={unit} onSelect={selectTrend} />
      <ReportTable
        rows={report.principals}
        selected={selected}
        search={selected ? protocolSearch : principalSearch}
        onSearch={selected ? setProtocolSearch : setPrincipalSearch}
        onSelect={selectTrend}
      />
    </>
  );
});
