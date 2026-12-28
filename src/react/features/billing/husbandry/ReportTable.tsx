import { Card, Flex, Progress, Table, Typography, type TableProps } from "antd";
import { useState } from "react";
import type { PrincipalCages } from "../../../../contracts/husbandry";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { ResponsiveSearch } from "../../../components/ui/ResponsiveSearch";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { count, principalName, shareLabel } from "./model";

export function ReportTable({
  rows,
  selected,
  onSelect,
}: {
  rows: PrincipalCages[];
  selected?: string;
  onSelect: (pi: string | null) => void;
}) {
  const mobile = useIsMobileLayout();
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const visible = term ? rows.filter((row) => principalName(row.pi).toLowerCase().includes(term)) : rows;
  const columns: TableProps<PrincipalCages>["columns"] = [
    {
      title: "项目负责人",
      dataIndex: "pi",
      render: (pi: string) => (
        <Button
          type="link"
          className="husbandry-name"
          aria-label={"查看" + principalName(pi) + "的在养趋势"}
          aria-pressed={pi === selected}
          onClick={() => onSelect(pi === selected ? null : pi)}
        >
          <span>{principalName(pi)}</span>
        </Button>
      ),
    },
    {
      title: mobile ? "日均" : "日均（笼）",
      dataIndex: "average",
      align: "right",
      width: mobile ? "21%" : "18%",
      render: (value: number | null) => <strong>{count(value)}</strong>,
    },
    {
      title: mobile ? "月末" : "月末（笼）",
      dataIndex: "closing",
      align: "right",
      width: mobile ? "19%" : "18%",
      render: count,
    },
    {
      title: mobile ? "占比" : "笼日占比",
      dataIndex: "share",
      width: mobile ? "26%" : "35%",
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
            负责人用笼情况
          </Typography.Text>
          <Typography.Text type="secondary" className="husbandry-note">
            点姓名查看个人趋势
          </Typography.Text>
        </Flex>
        {rows.length > 10 && (
          <ResponsiveSearch
            aria-label="搜索项目负责人"
            placeholder="搜索项目负责人"
            className="husbandry-search"
            allowClear
            value={search}
            onChange={setSearch}
          />
        )}
      </Flex>
      <Table<PrincipalCages>
        size="small"
        className="husbandry-table"
        classNames={{ body: { cell: "husbandry-cell" }, header: { cell: "husbandry-cell" } }}
        tableLayout="fixed"
        pagination={false}
        rowKey="pi"
        locale={{ emptyText: "没有匹配的项目负责人" }}
        columns={columns}
        dataSource={visible}
        rowClassName={(row) => (row.pi === selected ? "husbandry-selected" : "")}
      />
    </Card>
  );
}
