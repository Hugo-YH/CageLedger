import { formatPersonNames } from "../../../../domain/personNames";
import type { CageRoom, QuantitySheet, QuantitySheetRow } from "../../../api/contracts";
import { Space } from "antd";
import { ActionButton } from "../../../components/ui/ActionButton";
import { Modal } from "../../../components/ui/Modal";
import { roomBillingProfile } from "../../../../domain/quantitySheets";

export function ConfirmSave({
  sheet,
  room,
  paperFileCount = 0,
  pending,
  onCancel,
  onConfirm,
}: {
  sheet: QuantitySheet;
  room?: CageRoom;
  paperFileCount?: number;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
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
          <ActionButton loading={pending} tone="primary" onClick={onConfirm}>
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
      <div className="quantity-save-confirm-kicker">保存前核对</div>
      <div className="quantity-save-confirm-content">
        <div className="quantity-confirm-profile">
          <div>
            <strong>{room?.name || "未选择房间"}</strong>
            <span>
              {profile.facilityLabel} · {profile.item} · {profile.customerLabel}
            </span>
          </div>
          <strong>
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
          {paperFileCount ? (
            <div>
              <dt>纸质附件</dt>
              <dd>{paperFileCount} 个文件，将合并为一份 PDF</dd>
            </div>
          ) : null}
        </dl>
      </div>
    </Modal>
  );
}

function hasRowContent(row: QuantitySheetRow) {
  return Boolean(row.date || row.addedCount || row.removedCount || row.animalCount != null || row.cageCount != null);
}
