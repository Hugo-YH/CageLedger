import { Flex, Typography, type TableProps } from "antd";
import { useState } from "react";
import type { HusbandryReport, ReportRow, ReportSection } from "../../../../contracts/husbandry";
import { useQuantitySheetDetail } from "../../../api/quantitySheets";
import { DataTable, ModalPresence } from "../../../components/ui";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { ResponsiveSelect as Select } from "../../../components/ui/ResponsiveSelect";
import { QuantityPreviewModal } from "../components/QuantityPreviewModal";
import { IsolationReview } from "../components/IsolationReview";

const identities = ["period", "facilityName", "roomName", "species", "pi"];
const views: Record<string, string[]> = {
  运行负荷: [
    "cageDays",
    "animalDays",
    "recordedAvgCages",
    "recordedAvgAnimals",
    "p95Cages",
    "completeDays",
    "arrivalIssues",
    "scopePeakDate",
    "scopePeakCages",
    "scopePeakMissing",
  ],
  存栏与服务: ["cages", "registered", "animals", "roomCount", "speciesCount", "piCount", "iacucCount", "endIacucCount"],
  到货与入驻: [
    "deliveryOrders",
    "deliveryCount",
    "delivered",
    "openDeliveries",
    "unquantifiedDeliveries",
    "received",
    "moved",
    "arrivalIssues",
  ],
  数量表增减: ["opening", "purchased", "split", "transferIn", "transferOut", "sampled", "deaths", "movementSheets"],
  数据质量: [
    "sheetCount",
    "calendarDays",
    "recordedDays",
    "completeDays",
    "animalRecordedDays",
    "animalCompleteDays",
    "closingSheets",
    "confirmedSheets",
    "uncategorizedSheets",
    "duplicateSheets",
    "status",
  ],
};
const display = (value: number | string | null) => (value == null || value === "" ? "—" : value);

export function ReportTable({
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
  const [preset, setPreset] = useState(section.key === "species" ? "数量表增减" : "运行负荷");
  const presets = Object.entries(views).filter(([, keys]) => section.columns.some((c) => keys.includes(c.key)));
  const canSwitch = section.columns.some((c) => c.key === "p95Cages");
  const visible =
    canSwitch && preset !== "全部字段"
      ? [...identities, ...views[preset]].flatMap((key) => section.columns.filter((c) => c.key === key))
      : section.columns;
  const [sheetId, setSheetId] = useState("");
  const [review, setReview] = useState<ReportRow>();
  const detail = useQuantitySheetDetail(sheetId);
  const actions = section.rows.some((r) => r.sheetId || r.revision);
  const columns: TableProps<ReportRow>["columns"] = visible.map((c) => ({
    key: c.key,
    title: c.label,
    dataIndex: c.key,
    width: ["issue", "status"].includes(c.key) ? 320 : Math.max(120, c.label.length * 16 + 30),
    render: (value: ReportRow[string], row) =>
      c.key === "cages" &&
      value == null &&
      row.facility === "bioisland" &&
      row.species === "豚鼠" &&
      (row.sheetCount || row.sheetId) ? (
        <Typography.Text type="warning">待补</Typography.Text>
      ) : typeof value === "number" && (c.key === "cageShare" || c.key === "animalShare") ? (
        (100 * value).toFixed(1) + "%"
      ) : (
        display(value)
      ),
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
      {canSwitch && (
        <Flex justify="space-between" align="center" gap="small" wrap>
          <Typography.Text strong>
            {section.key === "overview"
              ? report.period.length === 4
                ? "逐月与全年汇总"
                : "本月与上月对照"
              : section.label}
          </Typography.Text>
          <Select
            aria-label="报表字段组"
            value={preset}
            style={{ width: 152 }}
            options={[...presets.map(([value]) => ({ value, label: value })), { value: "全部字段", label: "全部字段" }]}
            onChange={setPreset}
          />
        </Flex>
      )}
      <DataTable<ReportRow>
        key={section.key}
        resizeKey={"husbandry-" + section.key + (canSwitch ? "-" + preset : "")}
        rowKey="_id"
        mobileSummary={[
          "period",
          "date",
          "facilityName",
          "roomName",
          "iacuc",
          "batchNo",
          "receiptDate",
          "delivered",
          "pi",
          "species",
          "cageDays",
          "animalDays",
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
