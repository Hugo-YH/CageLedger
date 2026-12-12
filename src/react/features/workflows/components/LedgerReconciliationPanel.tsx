/**
 * 历史核销中心页签，当前 WorkflowCenterView 未挂载；组件测试不代表生产可达。
 * 保留边界见 docs/contracts/frontend-lifecycle.json 与 docs/contracts/current-baseline.md。
 */
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { useLatestRequest } from "../../../hooks/useLatestRequest";
import { useEffect, useMemo, useRef, useState } from "react";
import { tagColors } from "../../../../theme/visual-system.mjs";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Card, Empty, Form, Input, Select, Space, Tag, Typography } from "antd";
import { Modal } from "../../../components/ui/Modal";

import {
  useConfirmReimbursementAllocation,
  useCreateReimbursementAllocation,
  useReimbursementClaim,
  useReimbursementClaims,
  useReverseReimbursementAllocation,
  useSettlementObligations,
} from "../../../api/reimbursementLedger";
import type { ReimbursementAllocation, SessionUser } from "../../../api/contracts";
import { formatMoney } from "../../../components/WorkspaceUi";
import { DataTable } from "../../../components/ui";
import type { TableFilterOption } from "../../../components/FilterableTableHeader";
import { LedgerColumnTitle } from "./LedgerListShared";
import { moneyColumn } from "./ledgerListModel";

const PAGE = { limit: 20, offset: 0 };
const allocationStatusLabels: Record<string, string> = { draft: "草稿", confirmed: "已确认", reversed: "已撤销" };
const LOCAL_FILTER_COLUMNS = ["sourcePi", "fundingOwner", "iacuc", "fundBookNo", "status"] as const;

export function ReconciliationPanel({ user, onOpenClaim }: { user: SessionUser; onOpenClaim: (id: string) => void }) {
  const feedback = useOperationFeedback();
  const activity = useLatestRequest();
  const actionActive = useRef(false);
  const [actionError, setActionError] = useState("");
  const [reverseError, setReverseError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const claims = useReimbursementClaims({ ...PAGE, status: "all" });
  const obligations = useSettlementObligations({ ...PAGE });
  const [claimId, setClaimId] = useState("");
  const [lineId, setLineId] = useState("");
  const [obligationId, setObligationId] = useState("");
  const [amount, setAmount] = useState("");
  const detail = useReimbursementClaim(claimId);
  const create = useCreateReimbursementAllocation(claimId);
  const confirm = useConfirmReimbursementAllocation(claimId);
  const reverse = useReverseReimbursementAllocation(claimId);
  const [reverseTarget, setReverseTarget] = useState("");
  const [reverseReason, setReverseReason] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" }>({ key: "", dir: "desc" });
  const [filters, setFilters] = useState<Record<string, string[]>>({});
  const selected = detail.data?.item;
  const lines = selected?.fundingLines || [];
  const selectedLine = lines.find((line) => line.id === lineId);
  const allocations = lines.flatMap((line) => line.allocations || []);
  useEffect(() => {
    setLineId("");
    setActionError("");
    setReverseError("");
    setRefreshError("");
    setReverseTarget("");
    setReverseReason("");
    activity.invalidate();
  }, [claimId, activity]);
  const writePending = create.isPending || confirm.isPending || reverse.isPending;

  async function refreshSelected(isCurrent = activity.begin(), completed = "") {
    setRefreshError("");
    try {
      const result = await detail.refetch();
      if (result?.isError) throw result.error;
    } catch (error) {
      if (isCurrent())
        setRefreshError(
          `${completed ? `${completed}，但` : ""}报销单详情刷新失败：${error instanceof Error ? error.message : "请重试读取，无需重复核销操作"}`,
        );
    }
  }

  async function createAllocation() {
    if (actionActive.current) return;
    actionActive.current = true;
    const isCurrent = activity.begin();
    setActionError("");
    try {
      await create.mutateAsync({ claimId, fundingLineId: lineId, obligationId, amount: Number(amount) });
      if (!isCurrent()) return;
      setAmount("");
      feedback.success("核销草稿已创建", selected?.documentNumber);
      await refreshSelected(isCurrent, "核销草稿已创建");
    } catch (error) {
      if (isCurrent()) setActionError(error instanceof Error ? error.message : "创建核销草稿失败，请核对后重试");
    } finally {
      actionActive.current = false;
    }
  }

  async function confirmAllocation(id: string) {
    if (actionActive.current) return;
    actionActive.current = true;
    const isCurrent = activity.begin();
    setActionError("");
    try {
      await confirm.mutateAsync(id);
      if (!isCurrent()) return;
      feedback.success("核销分摊已确认", selected?.documentNumber);
      await refreshSelected(isCurrent, "核销分摊已确认");
    } catch (error) {
      if (isCurrent()) setActionError(error instanceof Error ? error.message : "确认核销失败，请核对后重试");
    } finally {
      actionActive.current = false;
    }
  }

  async function reverseAllocation() {
    if (actionActive.current) return;
    actionActive.current = true;
    const isCurrent = activity.begin();
    setReverseError("");
    try {
      await reverse.mutateAsync({ id: reverseTarget, reason: reverseReason });
      if (!isCurrent()) return;
      setReverseTarget("");
      setReverseReason("");
      feedback.success("核销分摊已撤销", selected?.documentNumber);
      await refreshSelected(isCurrent, "核销分摊已撤销");
    } catch (error) {
      if (isCurrent()) setReverseError(error instanceof Error ? error.message : "撤销核销失败，请核对后重试");
    } finally {
      actionActive.current = false;
    }
  }

  function toggleSort(key: string) {
    setSort((current) => ({ key, dir: current.key === key && current.dir === "asc" ? "desc" : "asc" }));
  }
  function setFilter(key: string, values: string[]) {
    setFilters((current) => ({ ...current, [key]: values }));
  }

  const allocationOptions = useMemo(() => {
    const maps: Record<string, Map<string, number>> = Object.fromEntries(
      LOCAL_FILTER_COLUMNS.map((column) => [column, new Map<string, number>()]),
    );
    for (const item of allocations) {
      for (const column of LOCAL_FILTER_COLUMNS) {
        const value = String(item[column] ?? "");
        maps[column].set(value, (maps[column].get(value) ?? 0) + 1);
      }
    }
    return Object.fromEntries(
      LOCAL_FILTER_COLUMNS.map((column) => [
        column,
        [...maps[column].entries()]
          .map(([value, count]) => ({
            value,
            label: column === "status" ? (allocationStatusLabels[value] ?? value) : value || "（空）",
            count,
          }))
          .sort((a, b) => a.label.localeCompare(b.label, "zh-CN")),
      ]),
    );
  }, [allocations]);

  const visibleAllocations = useMemo(() => {
    const filtered = allocations.filter((item) =>
      Object.entries(filters).every(([column, values]) => {
        if (!values.length) return true;
        return values.includes(String(item[column as keyof ReimbursementAllocation] ?? ""));
      }),
    );
    if (!sort.key) return filtered;
    const direction = sort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const left = a[sort.key as keyof ReimbursementAllocation];
      const right = b[sort.key as keyof ReimbursementAllocation];
      if (typeof left === "number" && typeof right === "number") return (left - right) * direction;
      return String(left ?? "").localeCompare(String(right ?? ""), "zh-CN", { numeric: true }) * direction;
    });
  }, [allocations, filters, sort]);

  const title = (column: string, label: string, options: TableFilterOption[], filterable = true) => (
    <LedgerColumnTitle
      column={column}
      filterable={filterable}
      label={label}
      localOptions={options}
      onFilter={(values) => setFilter(column, values)}
      onSort={() => toggleSort(column)}
      params={PAGE}
      values={filters[column] || []}
    />
  );

  return (
    <section className="ledger-section reconciliation-section" aria-label="核销中心">
      {actionError ? <Alert role="alert" showIcon type="error" title={actionError} /> : null}
      {refreshError ? (
        <Alert
          role="alert"
          showIcon
          type="warning"
          title={refreshError}
          action={<Button onClick={() => void refreshSelected()}>重试读取详情</Button>}
        />
      ) : null}
      <Card className="reconciliation-form-card" size="small" title="创建核销草稿">
        <Form className="reconciliation-picker" layout="vertical">
          <Form.Item label="报销单">
            <Select
              allowClear
              options={(claims.data?.items || []).map((claim) => ({
                label: `${claim.documentNumber} · ${claim.fundingOwner}`,
                value: claim.id,
              }))}
              placeholder="请选择报销单"
              value={claimId || undefined}
              onChange={(value) => setClaimId(value || "")}
            />
          </Form.Item>
          <Form.Item label="经费明细">
            <Select
              allowClear
              disabled={!selected}
              options={lines.map((line) => ({
                label: `${line.fundBookNo} · 可用 ${formatMoney(line.unallocatedAmount)}`,
                value: line.id,
              }))}
              placeholder="请选择经费本号"
              value={lineId || undefined}
              onChange={(value) => setLineId(value || "")}
            />
          </Form.Item>
          <Form.Item label="结算应收">
            <Select
              allowClear
              options={(obligations.data?.items || [])
                .filter((item) => item.outstandingAmount > 0)
                .map((item) => ({
                  label: `${item.month} · ${item.sourcePi} · ${item.iacuc} · 待核销 ${formatMoney(item.outstandingAmount)}`,
                  value: item.id,
                }))}
              placeholder="请选择结算应收"
              value={obligationId || undefined}
              onChange={(value) => setObligationId(value || "")}
            />
          </Form.Item>
          <Form.Item label="本次金额">
            <Input
              inputMode="decimal"
              min="0"
              step="0.01"
              type="number"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              placeholder={selectedLine ? String(selectedLine.unallocatedAmount) : "0.00"}
            />
          </Form.Item>
          <Form.Item>
            <Button
              disabled={!claimId || !lineId || !obligationId || writePending}
              loading={create.isPending}
              type="primary"
              onClick={() => void createAllocation()}
            >
              创建草稿
            </Button>
          </Form.Item>
        </Form>
      </Card>
      {selected ? (
        <Alert
          action={
            <Button size="small" onClick={() => onOpenClaim(selected.id)}>
              编辑报销单
            </Button>
          }
          description="费用产生项目负责人和报销经费负责人会同时保留在每条分摊记录中。"
          title={`当前报销单：${selected.documentNumber}`}
          showIcon
          type="info"
        />
      ) : null}
      <DataTable
        className="antd-data-table reimbursement-table"
        columns={[
          {
            key: "sourcePi",
            title: title("sourcePi", "费用产生负责人", allocationOptions.sourcePi),
            dataIndex: "sourcePi",
          },
          {
            key: "fundingOwner",
            title: title("fundingOwner", "报销经费负责人", allocationOptions.fundingOwner),
            dataIndex: "fundingOwner",
          },
          { key: "iacuc", title: title("iacuc", "IACUC", allocationOptions.iacuc), dataIndex: "iacuc" },
          {
            key: "fundBookNo",
            title: title("fundBookNo", "经费本号", allocationOptions.fundBookNo),
            dataIndex: "fundBookNo",
          },
          { ...moneyColumn("本次金额", "amount"), key: "amount", title: title("amount", "本次金额", [], false) },
          {
            key: "status",
            title: title("status", "状态", allocationOptions.status),
            render: (_, item) => (
              <Tag
                color={
                  item.status === "confirmed"
                    ? tagColors.status.success
                    : item.status === "draft"
                      ? tagColors.status.warning
                      : tagColors.status.default
                }
              >
                {item.status === "draft" ? "草稿" : item.status === "confirmed" ? "已确认" : "已撤销"}
              </Tag>
            ),
          },
          {
            key: "actions",
            title: "操作",
            fixed: "right",
            width: 96,
            render: (_, item) => (
              <Space size={4}>
                {user.role === "admin" && item.status === "draft" ? (
                  <Button
                    loading={confirm.isPending}
                    type="primary"
                    disabled={writePending}
                    onClick={() => void confirmAllocation(item.id)}
                  >
                    确认
                  </Button>
                ) : null}
                {user.role === "admin" && item.status === "confirmed" ? (
                  <Button
                    danger
                    disabled={writePending}
                    onClick={() => {
                      setReverseError("");
                      setReverseTarget(item.id);
                    }}
                  >
                    撤销
                  </Button>
                ) : null}
              </Space>
            ),
          },
        ]}
        dataSource={visibleAllocations}
        locale={{ emptyText: <Empty description="选择报销单后可创建与查看核销分摊" /> }}
        pagination={false}
        resizeKey="reimbursement-allocations"
        rowKey="id"
        scroll={{ x: 960 }}
      />
      <Modal
        cancelText="取消"
        confirmLoading={reverse.isPending}
        okButtonProps={{ danger: true, disabled: !reverseReason.trim() }}
        okText="确认撤销"
        open={Boolean(reverseTarget)}
        title="撤销核销"
        onCancel={() => setReverseTarget("")}
        onOk={() => void reverseAllocation()}
      >
        {reverseError ? <Alert role="alert" showIcon type="error" title={reverseError} /> : null}
        <Typography.Paragraph type="secondary">撤销后会恢复经费明细与结算应收余额。</Typography.Paragraph>
        <Form layout="vertical">
          <Form.Item label="撤销原因">
            <Input.TextArea rows={3} value={reverseReason} onChange={(event) => setReverseReason(event.target.value)} />
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}
