import { Checkbox, Flex, Segmented, Typography } from "antd";
import { useState } from "react";
import type { CageMonthFilters, MonthlyCages, RoomMonthlyExport } from "../../../../contracts/husbandry";
import { Modal } from "../../../components/ui/Modal";
import { roomChoices } from "./model";

type Props = {
  filters: CageMonthFilters;
  report: MonthlyCages;
  busy: boolean;
  onClose: () => void;
  onDownload: (options?: RoomMonthlyExport) => void;
};

export function ExportDialog({ filters, report, busy, onClose, onDownload }: Props) {
  const [layout, setLayout] = useState<"roomMonthly" | "summary">("roomMonthly");
  const [archive, setArchive] = useState(false);
  const rooms = roomChoices(report.options.rooms, filters.facilities).filter(
    (room) => !filters.roomIds.length || filters.roomIds.includes(room.id),
  );
  const isMonthly = layout === "roomMonthly";
  const multiple = rooms.length > 1;
  const room = rooms[0];
  const action = isMonthly && multiple ? "下载 ZIP" : "下载 Excel";

  return (
    <Modal
      open
      title="导出饲养运行数据"
      okText={action}
      onCancel={onClose}
      onOk={() => onDownload(isMonthly ? { layout, archive } : undefined)}
      confirmLoading={busy}
      okButtonProps={{ disabled: !rooms.length || (isMonthly && !report.inventoryDays.length) }}
      cancelButtonProps={{ disabled: busy }}
    >
      <Flex vertical gap="middle">
        <Segmented<"roomMonthly" | "summary">
          block
          aria-label="导出内容"
          value={layout}
          disabled={busy}
          options={[
            { label: "饲养月报表", value: "roomMonthly" },
            { label: "负责人汇总", value: "summary" },
          ]}
          onChange={setLayout}
        />
        {isMonthly ? (
          <>
            <Flex vertical gap="small">
              <Typography.Text strong>
                {report.period} ·{" "}
                {multiple ? rooms.length + " 个饲养间" : room.facilityName + " · " + (room.displayName ?? room.name)}
              </Typography.Text>
              <Typography.Text type="secondary">
                {multiple ? "每个饲养间一份 Excel，打包成 ZIP。" : "导出一份 Excel。"}
                文件名自动包含设施、月份和饲养间。
              </Typography.Text>
            </Flex>
            <Flex vertical gap="small">
              <Typography.Text strong>笼数盘点日（每个周五和月末）</Typography.Text>
              <Typography.Text>{report.inventoryDays.join("、")} 日</Typography.Text>
              <Typography.Text type="secondary">
                总只数取 {report.asOf} 的结余。月末恰逢周五时只列一次。
              </Typography.Text>
            </Flex>
            <Checkbox disabled={busy} checked={archive} onChange={(e) => setArchive(e.target.checked)}>
              存档打印版（隐藏所在笼架和填写说明）
            </Checkbox>
          </>
        ) : (
          <Typography.Text>
            按笼数导出 {report.period} 所选饲养间的全部项目负责人，包含「负责人汇总」和「逐日趋势」两张工作表。
          </Typography.Text>
        )}
      </Flex>
    </Modal>
  );
}
