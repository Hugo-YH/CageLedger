import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { ResponsiveInput as Input } from "../../../components/ui/ResponsiveInput";
import { Alert, Space, Table, Typography } from "antd";
import type { CageSlot } from "../../../api/contracts";
import { HelpPopover } from "../../../components/ui/HelpPopover";
import { slotKey } from "../model";

export function ManualSlotFields({
  cols,
  slots,
  existingSlots,
  manualCodes,
  missingCount,
  duplicates,
  onChange,
}: {
  cols: number;
  slots: CageSlot[];
  existingSlots: CageSlot[];
  manualCodes: Record<string, string>;
  missingCount: number;
  duplicates: Set<string>;
  onChange: (key: string, value: string) => void;
}) {
  const mobile = useIsMobileLayout();
  const saved = new Set(existingSlots.map(slotKey));
  const slotsByRow = new Map<number, CageSlot[]>();
  for (const slot of slots) {
    const row = slotsByRow.get(slot.row);
    if (row) row.push(slot);
    else slotsByRow.set(slot.row, [slot]);
  }
  const rows = Array.from(slotsByRow, ([row, positions]) => ({ row, positions }));
  return (
    <section aria-label="自由编号">
      <Space size={4}>
        <Typography.Text strong>自由编号</Typography.Text>
        <HelpPopover label="自由编号说明">
          {saved.size ? "扩建时请填写新增笼位的编号。" : "按实际位置逐格填写编号，同一笼架内编号不可重复。"}
        </HelpPopover>
      </Space>
      {duplicates.size > 0 && <Alert showIcon type="error" title="请修改重复的笼位编号" />}
      {missingCount > 0 && <p>还需填写 {missingCount} 个编号</p>}
      <Table
        rowKey="row"
        dataSource={rows}
        pagination={false}
        size="small"
        scroll={{ x: 72 + cols * 128 }}
        columns={[
          { title: "位置", width: 72, fixed: "left", rowScope: "row", render: (_, { row }) => `第 ${row} 行` },
          ...Array.from({ length: cols }, (_, index) => ({
            title: `第 ${index + 1} 列`,
            key: index,
            width: 128,
            render: (_: unknown, { positions }: (typeof rows)[number]) => {
              const slot = positions[index];
              const key = slotKey(slot);
              if (saved.has(key)) return slot.code;
              const duplicate = duplicates.has(slot.code ?? "");
              return (
                <Input
                  aria-label={`第 ${slot.row} 行第 ${slot.col} 列笼位编号`}
                  aria-invalid={duplicate}
                  status={duplicate ? "error" : undefined}
                  size={mobile ? undefined : "small"}
                  value={manualCodes[key] ?? ""}
                  onChange={(event) => onChange(key, event.target.value)}
                />
              );
            },
          })),
        ]}
      />
    </section>
  );
}
