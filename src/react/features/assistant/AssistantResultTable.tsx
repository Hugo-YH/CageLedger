import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Flex, Table, Typography, type TableColumnsType } from "antd";
import { useEffect, useRef, useState } from "react";

import type { AssistantQueryResult, AssistantTarget } from "../../../contracts/assistant";
import { loadAssistantPage } from "../../api/assistant";
import { ApiError } from "../../api/client";
import { formatCell, isExactRecordTarget, number } from "./assistantResultFormatting";

export type AssistantResultNavigation = {
  mobile: boolean;
  canLocate: (target: AssistantTarget) => boolean;
  locate: (target: AssistantTarget) => Promise<void>;
  onReference?: (result: AssistantQueryResult, row?: number) => void;
  onRecover?: () => void;
};

export function RecordButton({
  target,
  mobile,
  locate,
  label,
}: Omit<AssistantResultNavigation, "canLocate"> & { target: AssistantTarget; label?: string }) {
  const exact = isExactRecordTarget(target);
  return (
    <Button
      type="link"
      size="small"
      style={{ minHeight: mobile ? 44 : undefined, alignSelf: "start" }}
      onClick={() => void locate(target)}
    >
      {label ?? (exact ? "定位记录" : "打开业务页面")}
    </Button>
  );
}

export function AssistantResultTable({
  initial,
  mobile,
  canLocate,
  locate,
  onReference,
  onRecover,
}: AssistantResultNavigation & { initial: AssistantQueryResult }) {
  const [result, setResult] = useState(initial);
  const [pendingOffset, setPendingOffset] = useState<number | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  const { page, nextOffset } = result;
  const status = error instanceof ApiError ? error.status : undefined;
  const accessDenied = status === 401 || status === 403;
  const expired = status === 410;
  const canReference = Boolean(onReference && result.reference && !expired);
  const pending = pendingOffset !== null;
  const rows = accessDenied
    ? []
    : result.rows.map((cells, index) => ({ cells, index, target: result.targets?.[index] }));
  const columns: TableColumnsType<(typeof rows)[number]> = result.columns.map((column) => ({
    key: column.key,
    title: column.label,
    render: (_, row) => (
      <span style={{ overflowWrap: "anywhere" }}>{formatCell(result.dataset, column, row.cells[column.key])}</span>
    ),
  }));
  const actions = ({ target, index }: (typeof rows)[number]) => (
    <>
      {target && canLocate(target) ? <RecordButton target={target} mobile={mobile} locate={locate} /> : null}
      {canReference ? (
        <Button
          type="link"
          size="small"
          style={{ minHeight: mobile ? 44 : undefined }}
          aria-label={`追问本页第 ${index + 1} 条`}
          onClick={() => onReference?.(result, index + 1)}
        >
          追问这条
        </Button>
      ) : null}
    </>
  );
  if (canReference || rows.some(({ target }) => target && canLocate(target))) {
    columns.push({ key: "location", title: "操作", render: (_, row) => actions(row) });
  }

  async function goTo(offset: number | null) {
    if (!page || offset == null || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPendingOffset(offset);
    setError(null);
    try {
      const reply = await loadAssistantPage(page.token, offset, controller.signal);
      if (!controller.signal.aborted) {
        setResult(reply);
        onReference?.(reply);
      }
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason : new Error("分页查询失败，请重试。"));
    } finally {
      if (!controller.signal.aborted) {
        setPendingOffset(null);
        request.current = null;
      }
    }
  }

  return (
    <Card size="small" title={result.label} style={{ minWidth: 0 }} aria-busy={pending}>
      <Flex vertical gap="small">
        {rows.length > 0 && mobile ? (
          <ul className="assistant-records" aria-label={result.label}>
            {rows.map((row) => (
              <li key={row.index}>
                <dl>
                  {result.columns.map((column) => (
                    <div key={column.key}>
                      <dt>{column.label}</dt>
                      <dd>{formatCell(result.dataset, column, row.cells[column.key])}</dd>
                    </div>
                  ))}
                </dl>
                {actions(row)}
              </li>
            ))}
          </ul>
        ) : rows.length ? (
          <Table
            aria-label={result.label}
            columns={columns}
            dataSource={rows}
            rowKey="index"
            pagination={false}
            size="small"
            scroll={{ x: "max-content" }}
          />
        ) : !accessDenied ? (
          <Typography.Text type="secondary">未找到符合条件的记录。</Typography.Text>
        ) : null}
        {error ? <Alert showIcon type="error" role="alert" title={error.message} /> : null}
        {expired && onRecover ? (
          <Button
            type="link"
            size="small"
            style={{ alignSelf: "start", minHeight: mobile ? 44 : undefined }}
            onClick={onRecover}
          >
            恢复来源查询
          </Button>
        ) : null}
        {page && !accessDenied && !expired ? (
          <Flex align="center" justify="space-between" gap="small" wrap>
            <Typography.Text type="secondary" aria-live="polite">
              {rows.length > 1
                ? `第 ${number.format(page.offset + 1)}–${number.format(page.offset + rows.length)} 条`
                : rows.length === 1
                  ? `第 ${number.format(page.offset + 1)} 条`
                  : "本页暂无记录"}
            </Typography.Text>
            <Flex gap="small">
              <Button
                aria-label="上一页"
                disabled={pending || page.previousOffset == null}
                loading={pending && pendingOffset === page.previousOffset}
                style={{ minHeight: mobile ? 44 : undefined }}
                onClick={() => void goTo(page.previousOffset)}
              >
                上一页
              </Button>
              <Button
                aria-label="下一页"
                disabled={pending || nextOffset == null}
                loading={pending && pendingOffset === nextOffset}
                style={{ minHeight: mobile ? 44 : undefined }}
                onClick={() => void goTo(nextOffset)}
              >
                下一页
              </Button>
            </Flex>
          </Flex>
        ) : !page && nextOffset != null ? (
          <Typography.Text type="secondary">还有更多结果，可继续询问并缩小查询范围。</Typography.Text>
        ) : null}
      </Flex>
    </Card>
  );
}
