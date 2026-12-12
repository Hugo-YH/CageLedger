/**
 * 历史台账迁入页签，当前工作区未挂载；对应后端兼容入口继续保留。
 * 保留边界见 docs/contracts/frontend-lifecycle.json 与 docs/contracts/current-baseline.md。
 */
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { useState } from "react";
import { tagColors } from "../../../../theme/visual-system.mjs";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Empty, Tag } from "antd";
import type { TableProps } from "antd";

import type { SessionUser } from "../../../api/contracts";
import { useLegacyReimbursements, useMigrateLegacyReimbursement } from "../../../api/reimbursementLedger";
import { formatMoney } from "../../../components/WorkspaceUi";
import { DataTable } from "../../../components/ui";
import { LedgerColumnTitle } from "./LedgerListShared";

const PAGE = { limit: 20, offset: 0 };

export function LegacyPanel({ user }: { user: SessionUser }) {
  const feedback = useOperationFeedback();
  const [migrationError, setMigrationError] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "", dir: "desc" });
  const [filters, setFilters] = useState<Record<string, string[]>>({});
  const params = { ...PAGE, sortKey: sort.key, sortDir: sort.dir, columnFilters: filters };
  const query = useLegacyReimbursements(params);
  const migrate = useMigrateLegacyReimbursement();
  const items = query.data?.items || [];

  async function migrateRecord(id: string) {
    setMigrationError("");
    try {
      await migrate.mutateAsync(id);
      feedback.success("历史台账已迁入核销体系");
    } catch (error) {
      setMigrationError(error instanceof Error ? error.message : "历史台账迁入失败，请核对后重试");
    }
  }

  function toggleSort(key: string) {
    setSort((current) => ({ key, dir: current.key === key && current.dir === "asc" ? "desc" : "asc" }));
  }
  function setFilter(key: string, values: string[]) {
    setFilters((current) => ({ ...current, [key]: values }));
  }
  const title = (column: string, label: string, filterable = true) => (
    <LedgerColumnTitle
      column={column}
      filterable={filterable}
      label={label}
      onFilter={(values) => setFilter(column, values)}
      onSort={() => toggleSort(column)}
      params={params}
      list="reimbursement-legacy"
      values={filters[column] || []}
    />
  );

  const columns: TableProps<Record<string, unknown>>["columns"] = [
    { key: "month", title: title("month", "月份"), render: (_, item) => String(item.month || "-") },
    { key: "pi", title: title("pi", "费用产生负责人"), render: (_, item) => String(item.pi || "-") },
    {
      key: "reimbursementFormNo",
      title: title("reimbursementFormNo", "报销单号"),
      render: (_, item) => String(item.reimbursementFormNo || "-"),
    },
    {
      key: "fundBookNo",
      title: title("fundBookNo", "经费本号"),
      render: (_, item) => String(item.fundBookNo || "-"),
    },
    {
      key: "payableAmount",
      title: title("payableAmount", "应缴", false),
      align: "right",
      render: (_, item) => formatMoney(Number(item.payableAmount || 0)),
    },
    {
      key: "paidAmount",
      title: title("paidAmount", "已缴", false),
      align: "right",
      render: (_, item) => formatMoney(Number(item.paidAmount || 0)),
    },
    {
      key: "actions",
      title: "迁入",
      fixed: "right",
      width: 96,
      render: (_, item) =>
        user.role === "admin" && item.migrationEligible ? (
          <Button
            icon={<ActionIcon name="import" />}
            type="primary"
            loading={migrate.isPending}
            onClick={() => void migrateRecord(String(item.id))}
          >
            迁入
          </Button>
        ) : (
          <Tag color={tagColors.status.warning}>待核对</Tag>
        ),
    },
  ];

  return (
    <section className="ledger-section" aria-label="历史台账">
      {migrationError ? <Alert showIcon role="alert" type="error" title={migrationError} /> : null}
      <Alert
        description="具备报销单号、经费本号及匹配结算应收的记录可由系统管理员迁入新核销体系。"
        title="历史台账保留只读展示"
        showIcon
        type="info"
      />
      <DataTable
        className="antd-data-table reimbursement-table"
        columns={columns}
        dataSource={items}
        locale={{ emptyText: <Empty description="当前没有历史台账记录" /> }}
        pagination={false}
        resizeKey="reimbursement-legacy"
        rowKey={(item) => String(item.id)}
        scroll={{ x: 860 }}
      />
    </section>
  );
}
