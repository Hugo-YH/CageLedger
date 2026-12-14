import { useBalanceReview } from "../../../api/husbandry";
import { formatPersonNames } from "../../../../domain/personNames";
import type { CageRoom, QuantitySheet } from "../../../api/contracts";
import { Alert, Flex, Space, Typography } from "antd";
import { ActionButton } from "../../../components/ui/ActionButton";
import { Modal } from "../../../components/ui/Modal";
import { roomBillingProfile } from "../../../../domain/quantitySheets";
import { hasRowContent } from "../quantitySheetEditorModel";

export function ConfirmSave({
  sheet,
  room,
  paperFileCount = 0,
  hasSavedPaper = false,
  pending,
  onCancel,
  onConfirm,
}: {
  sheet: QuantitySheet;
  room?: CageRoom;
  paperFileCount?: number;
  hasSavedPaper?: boolean;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (token?: string) => void;
}) {
  const review = useBalanceReview(sheet);
  const result = review.data;
  const filled = sheet.rows.filter(hasRowContent).length;
  const profile = roomBillingProfile(room);
  return (
    <Modal
      centered
      className="quantity-save-confirm"
      footer={
        <Space>
          <ActionButton disabled={pending} onClick={onCancel}>
            取消
          </ActionButton>
          {result?.canConfirm && (
            <ActionButton disabled={pending} onClick={() => onConfirm()}>
              保存待核
            </ActionButton>
          )}
          <ActionButton
            loading={pending}
            disabled={review.isFetching || review.isError}
            tone="primary"
            onClick={() => onConfirm(result?.canConfirm ? result.token : undefined)}
          >
            {pending ? "正在保存…" : "确认保存"}
          </ActionButton>
        </Space>
      }
      open
      closable={!pending}
      keyboard={!pending}
      mask={{ closable: !pending }}
      title="确认保存数量统计表"
      onCancel={() => {
        if (!pending) onCancel();
      }}
    >
      <div style={{ overflowWrap: "anywhere" }}>
        <div className="quantity-confirm-profile">
          <Flex vertical gap={4}>
            <strong>{room?.name || "未选择房间"}</strong>
            <Typography.Text type="secondary">
              {profile.facilityLabel} · {profile.item} · {profile.customerLabel}
            </Typography.Text>
          </Flex>
          <strong style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
            ¥{profile.price.toFixed(2)} / {profile.unit === "animal_day" ? "只/天" : "笼/天"}
          </strong>
        </div>
        <dl className="quantity-confirm-grid">
          <div>
            <dt>月份</dt>
            <dd>{sheet.month}</dd>
          </div>
          <div>
            <dt>IACUC</dt>
            <dd>{sheet.iacuc}</dd>
          </div>
          <div>
            <dt>项目负责人</dt>
            <dd>{formatPersonNames(sheet.pi) || "-"}</dd>
          </div>
          <div>
            <dt>有效明细</dt>
            <dd>{filled} 行</dd>
          </div>
          <div>
            <dt>减免方式</dt>
            <dd>
              {sheet.fullExemption
                ? "全额减免"
                : sheet.preferredFreeCages
                  ? `优先减免 ${sheet.preferredFreeCages} 笼/天`
                  : "自动分配"}
            </dd>
          </div>
          <div>
            <dt>梯度策略</dt>
            <dd>{sheet.tierCagePriority !== null ? "当前伦理优先承接" : "自动分配"}</dd>
          </div>
        </dl>
        {review.isError ? (
          <Alert
            type="error"
            title={review.error.message}
            action={<ActionButton onClick={() => void review.refetch()}>重试</ActionButton>}
          />
        ) : result ? (
          <Alert
            type={result.issues.length ? "warning" : "info"}
            title={
              result.monthEnd
                ? result.canConfirm
                  ? "确认保存时一并确认月末结余"
                  : "月末结余待核，仍可保存"
                : "截至今日，月末再确认"
            }
            description={
              <Flex vertical gap={4}>
                <strong>
                  {sheet.iacuc} · 结余 {result.animals ?? "—"} 只 · {result.cages ?? "—"} 笼
                </strong>
                {result.purchased != null && (
                  <span>
                    期初 {result.opening ?? "—"} · 购 {result.purchased} · 分 {result.split} · 转入 {result.transferIn}{" "}
                    · 转出 {result.transferOut} · 取材 {result.sampled} · 死 {result.deaths} · 理论{" "}
                    {result.theoretical ?? "—"} 只
                  </span>
                )}
                {sheet.rows
                  .filter((r) => r.purchase)
                  .map((r) => (
                    <span key={r.id}>
                      {r.purchase?.batchNo} · {r.purchase?.verified ? "实收" : "预约"} {r.purchase?.quantity} 只 ·{" "}
                      {r.date} 购入 {r.addedCount} 只
                    </span>
                  ))}
                {result.issues.length > 0 && <span>{result.issues.join("、")}</span>}
              </Flex>
            }
          />
        ) : (
          <span role="status">正在核对结余…</span>
        )}
        {paperFileCount > 0 && hasSavedPaper ? (
          <Alert type="warning" showIcon title={`保存后将用这 ${paperFileCount} 个文件合并的 PDF 替换原纸质附件。`} />
        ) : hasSavedPaper || paperFileCount > 0 ? (
          <Typography.Text type="secondary">
            {hasSavedPaper ? "保留现有纸质附件。" : `纸质附件共 ${paperFileCount} 个文件，将按顺序合并为一份 PDF。`}
          </Typography.Text>
        ) : null}
      </div>
    </Modal>
  );
}
