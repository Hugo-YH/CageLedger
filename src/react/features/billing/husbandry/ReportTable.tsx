import { Card, Flex, Progress, Table, Tag, Typography, type TableProps } from "antd";
import { useState } from "react";
import type { PrincipalCages, ProtocolCages } from "../../../../contracts/husbandry";
import { tagColors } from "../../../../theme/visual-system.mjs";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { ResponsiveSearch } from "../../../components/ui/ResponsiveSearch";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import {
  cageChange,
  changeLabel,
  count,
  groupRooms,
  principalName,
  principalRooms,
  protocolName,
  shareLabel,
} from "./model";

type UsageRow = PrincipalCages | ProtocolCages;

function rowName(row: UsageRow) {
  return "pi" in row ? principalName(row.pi) : protocolName(row.iacuc);
}

const areaColors = new Map([
  ["保种区", tagColors.husbandryArea.breeding],
  ["实验区", tagColors.husbandryArea.experiment],
  ["生物岛", tagColors.husbandryArea.bioisland],
]);

function changeColumn(key: "difference" | "rate", title: string): NonNullable<TableProps<UsageRow>["columns"]>[number] {
  return {
    title,
    key,
    width: "10%",
    align: "right",
    className: "husbandry-comparison",
    sorter: (a, b, order) => {
      const left = cageChange(a)[key];
      const right = cageChange(b)[key];
      if (left == null || right == null)
        return (Number(left == null) - Number(right == null)) * (order === "descend" ? -1 : 1);
      return left - right;
    },
    render: (_, row) => {
      const value = cageChange(row)[key];
      return (
        <span className={value ? (value > 0 ? "husbandry-added" : "husbandry-removed") : undefined}>
          <span className="husbandry-mobile-label">{title} </span>
          {changeLabel(value, key === "rate")}
        </span>
      );
    },
  };
}

function RoomCounts({ row }: { row: UsageRow }) {
  const rooms = "pi" in row ? principalRooms(row.protocols) : row.rooms;
  if (!rooms?.length) return <>—</>;
  return (
    <div className="husbandry-distribution" role="group" aria-label="饲养间及月末笼数">
      {groupRooms(rooms).map(([area, members]) => (
        <div className="husbandry-area" key={area}>
          <Tag
            className="husbandry-area-tag"
            variant="outlined"
            color={areaColors.get(area) ?? tagColors.status.default}
          >
            {area}
          </Tag>
          <div className="husbandry-room-list">
            {members.map((room) => (
              <span className="husbandry-room" key={room.id}>
                {room.name}
                <span>（{room.closing == null ? "—" : count(room.closing) + "笼"}）</span>
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function ReportTable({
  rows,
  selected,
  protocol,
  onSelect,
}: {
  rows: PrincipalCages[];
  selected?: PrincipalCages;
  protocol?: ProtocolCages;
  onSelect: (pi: string, iacuc?: string) => void;
}) {
  const mobile = useIsMobileLayout();
  const [principalSearch, setPrincipalSearch] = useState("");
  const [protocolSearch, setProtocolSearch] = useState("");
  const search = selected ? protocolSearch : principalSearch;
  const label = selected ? "伦理编号" : "项目负责人";
  const searchLabel = selected ? "伦理编号或实验负责人" : label;
  const entries = selected ? selected.protocols : rows;
  const term = search.trim().toLowerCase();
  const visible = term
    ? entries.filter(
        (row) =>
          rowName(row).toLowerCase().includes(term) || ("owner" in row && row.owner.toLowerCase().includes(term)),
      )
    : entries;
  const columns: TableProps<UsageRow>["columns"] = [
    {
      title: label,
      key: selected ? "iacuc" : "pi",
      width: selected ? "14%" : "13%",
      render: (_, row) => (
        <Button
          type="link"
          className="husbandry-name"
          aria-label={"查看" + rowName(row) + "的在养趋势" + ("pi" in row ? "和伦理用笼情况" : "")}
          aria-current={row === protocol || undefined}
          onClick={() => {
            if ("pi" in row) {
              setProtocolSearch("");
              onSelect(row.pi);
            } else if (selected) {
              onSelect(selected.pi, row.iacuc);
            }
          }}
        >
          <span>{rowName(row)}</span>
        </Button>
      ),
    },
    ...(selected
      ? [
          {
            title: "实验负责人",
            dataIndex: "owner",
            width: "12%",
            render: (owner: string) => owner || "—",
          },
        ]
      : []),
    {
      title: "饲养间及笼数",
      key: "rooms",
      className: "husbandry-room-cell",
      render: (_, row) => <RoomCounts row={row} />,
    },
    {
      title: "月初",
      key: "opening",
      className: "husbandry-opening",
      align: "right",
      width: "8%",
      render: (_, row) => (
        <span>
          <span className="husbandry-mobile-label">月初 </span>
          {count(row.opening)}
        </span>
      ),
    },
    {
      title: mobile ? "日均" : "日均（笼）",
      dataIndex: "average",
      align: "right",
      width: "10%",
      render: (value: number | null) => <strong>{count(value)}</strong>,
    },
    {
      title: mobile ? "月末" : "月末（笼）",
      dataIndex: "closing",
      align: "right",
      width: "10%",
      render: count,
    },
    ...(selected ? [] : [changeColumn("difference", "净变化"), changeColumn("rate", "变化率")]),
    {
      title: mobile ? "占比" : "笼日占比",
      dataIndex: "share",
      width: selected ? "16%" : "14%",
      align: "right",
      render: (share: number | null) => (
        <div className="husbandry-share">
          {share != null && <Progress aria-hidden percent={share * 100} showInfo={false} size="small" />}
          <span>{shareLabel(share)}</span>
        </div>
      ),
    },
  ];
  return (
    <Card size="small">
      <Flex wrap gap="small" align="center" justify="space-between" className="husbandry-heading">
        <Flex gap="small" align="center" wrap>
          <Typography.Text strong className="husbandry-title">
            {selected ? "伦理用笼情况" : "负责人用笼情况"}
          </Typography.Text>
          <Typography.Text type="secondary" className="husbandry-note">
            {selected
              ? `点伦理编号查看趋势。末列占比按${principalName(selected.pi)}的总笼日计算`
              : "点姓名查看个人趋势和伦理明细。各饲养间显示月末笼数"}
          </Typography.Text>
        </Flex>
        {entries.length > 10 && (
          <ResponsiveSearch
            aria-label={"搜索" + searchLabel}
            placeholder={"搜索" + searchLabel}
            className="husbandry-search"
            allowClear
            value={search}
            onChange={selected ? setProtocolSearch : setPrincipalSearch}
          />
        )}
      </Flex>
      <Table<UsageRow>
        key={label}
        size="small"
        className={selected ? "husbandry-table husbandry-protocols" : "husbandry-table"}
        classNames={{ body: { cell: "husbandry-cell" }, header: { cell: "husbandry-cell" } }}
        tableLayout="fixed"
        pagination={false}
        rowKey={selected ? "iacuc" : "pi"}
        rowClassName={(row) => (row === protocol ? "husbandry-current" : "")}
        locale={{ emptyText: "没有匹配的" + label }}
        columns={columns}
        dataSource={visible}
      />
    </Card>
  );
}
