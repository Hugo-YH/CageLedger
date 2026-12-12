import { useRef } from "react";
import { Collapse as MobileCollapse, Stepper, Tag as MobileTag } from "antd-mobile";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { ResponsiveInput as Input } from "../../../components/ui/ResponsiveInput";
import { ResponsiveSwitch as Switch } from "../../../components/ui/ResponsiveSwitch";
import type { CustomBillingSegment } from "../../../api/contracts";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Collapse, InputNumber, Space, Tag, Typography } from "antd";
import { customBillingUsesAllQuantity } from "../../../../domain/quantitySheets";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { ActionButton, DateInput, HelpPopover } from "../../../components/ui";
import type { QuantitySheetEditor } from "../hooks/useQuantitySheetEditor";
import type { QuantitySheetValidationIssue } from "../../../../domain/quantitySheets";
import { quantityValidationProps } from "../quantityValidation";
import { QuantityFieldError } from "./QuantityFieldError";

export function QuantityBillingOptions({ editor }: { editor: QuantitySheetEditor }) {
  const {
    draft,
    optionsExpanded,
    setOptionsExpanded,
    freeCageEnabled,
    tierPriorityEnabled,
    customBillingSegmentCount,
    freeCageAllowance,
    supportsFreeCages,
    supportsTierPriority,
    setFreeCageEnabled,
    setField,
    setFullExemption,
    setTierPriorityEnabled,
    addCustomBillingSegment,
    unit,
    updateCustomBillingSegment,
    removeCustomBillingSegment,
    billingProfile,
    validationIssues = [],
  } = editor;
  const mobile = useIsMobileLayout();
  const preferredInput = useRef<HTMLInputElement | null>(null);
  const badges = billingOptionsBadges({
    freeCageEnabled,
    fullExemption: draft.fullExemption,
    tierPriorityEnabled,
    customBillingSegmentCount,
  });
  const content = (
    <div id="quantity-billing-options-panel" className="quantity-billing-options">
      <div className="quantity-free-cage-module">
        <div className="quantity-free-cage-head">
          <div>
            <Space size={4}>
              <strong>优先减免</strong>
              <HelpPopover label="优先减免说明">开启后，当前伦理号优先参与项目负责人减免额度的分配。</HelpPopover>
            </Space>
            <span>
              {draft.fullExemption
                ? "全额减免已开启，普通优先减免暂停使用。"
                : draft.pi
                  ? supportsFreeCages
                    ? `项目负责人每日总额度 ${freeCageAllowance} 笼`
                    : "当前计费口径没有项目负责人减免额度。"
                  : "选择 IACUC 后显示项目负责人减免额度"}
            </span>
          </div>
          <div
            className={`quantity-animal-toggle quantity-free-cage-toggle ${freeCageEnabled ? "enabled" : ""} ${supportsFreeCages && !draft.fullExemption ? "" : "locked"}`}
          >
            <Switch
              aria-label="优先减免"
              checked={freeCageEnabled}
              disabled={!supportsFreeCages || draft.fullExemption}
              onChange={setFreeCageEnabled}
            />
            <span className="quantity-animal-toggle-label">优先减免</span>
          </div>
        </div>
        {freeCageEnabled ? (
          <div className="quantity-free-cage-field">
            <Space size={4}>
              <label htmlFor="quantity-preferred-free-cages">优先减免笼数/天</label>
              <HelpPopover label="优先减免笼数说明">
                指定的笼数优先分配给当前伦理号，剩余额度继续自动分配。不填写笼数时，当前伦理号优先参与剩余额度的分配。
              </HelpPopover>
            </Space>
            {mobile ? (
              <div aria-label="优先减免笼数/天" role="group">
                <Stepper
                  min={0}
                  step={1}
                  allowEmpty
                  ref={(handle) => {
                    const input = handle?.nativeElement;
                    preferredInput.current = input ?? null;
                    if (!input) return;
                    input.id = "quantity-preferred-free-cages";
                    input.inputMode = "numeric";
                    // Preserve the native desktop step constraint. Rounding here
                    // would silently turn a fractional discount into a valid one.
                    const invalid = draft.preferredFreeCages != null && !Number.isInteger(draft.preferredFreeCages);
                    input.setCustomValidity(invalid ? "请输入整数笼数。" : "");
                  }}
                  value={draft.preferredFreeCages ?? null}
                  style={{
                    "--height": "var(--cl-action-height-mobile)",
                    "--button-width": "var(--cl-action-height-mobile)",
                    "--input-font-size": "var(--cl-input-font-size-mobile)",
                  }}
                  onChange={(value) => setField("preferredFreeCages", value)}
                />
              </div>
            ) : (
              <Input
                type="number"
                id="quantity-preferred-free-cages"
                min="0"
                step="1"
                value={draft.preferredFreeCages ?? ""}
                placeholder="请输入笼数"
                onChange={(event) =>
                  setField("preferredFreeCages", event.target.value === "" ? null : Number(event.target.value))
                }
              />
            )}
          </div>
        ) : null}
        <div className={`quantity-full-exemption-row ${draft.fullExemption ? "enabled" : ""}`}>
          <div>
            <Space size={4}>
              <strong>全额减免</strong>
              <HelpPopover label="全额减免说明">
                当前伦理号在有效期内的每日实际饲养量全部减免，不占用项目负责人的普通减免额度。
              </HelpPopover>
            </Space>
          </div>
          <div className={`quantity-animal-toggle quantity-free-cage-toggle ${draft.fullExemption ? "enabled" : ""}`}>
            <Switch aria-label="全额减免" checked={draft.fullExemption} onChange={setFullExemption} />
            <span className="quantity-animal-toggle-label">全额减免</span>
          </div>
        </div>
        <div className={`quantity-full-exemption-row ${tierPriorityEnabled ? "enabled" : ""}`}>
          <div>
            <Space size={4}>
              <strong>优先梯度</strong>
              <HelpPopover label="优先梯度说明">
                开启后，当前伦理号优先承接本项目负责人在本月超出 160 笼/天后的梯度收费。
              </HelpPopover>
            </Space>
            {draft.fullExemption ? (
              <small>全额减免已开启，优先梯度暂停使用。</small>
            ) : !supportsTierPriority ? (
              <small>当前房间计费口径没有梯度收费。</small>
            ) : null}
          </div>
          <div
            className={`quantity-animal-toggle quantity-free-cage-toggle ${tierPriorityEnabled ? "enabled" : ""} ${supportsTierPriority && !draft.fullExemption ? "" : "locked"}`}
          >
            <Switch
              aria-label="优先梯度"
              checked={tierPriorityEnabled}
              disabled={!supportsTierPriority || draft.fullExemption}
              onChange={setTierPriorityEnabled}
            />
            <span className="quantity-animal-toggle-label">优先梯度</span>
          </div>
        </div>
      </div>
      <div
        className="quantity-free-cage-module quantity-custom-billing-module"
        id="quantity-custom-billing-segments"
        tabIndex={-1}
        role="group"
        aria-label="自定义收费区间"
        aria-describedby={
          quantityValidationProps(validationIssues, { field: "customBillingSegments" })["aria-describedby"]
        }
      >
        <div className="quantity-free-cage-head">
          <div>
            <Space size={4}>
              <strong>自定义收费区间</strong>
              <HelpPopover label="自定义收费区间说明">
                特殊饲养按日期、数量与单价独立计费，不参与减免和梯度累计。
              </HelpPopover>
            </Space>
          </div>
          <ActionButton
            icon={<ActionIcon name="create" />}
            className="compact-action"
            onClick={addCustomBillingSegment}
          >
            新增区间
          </ActionButton>
        </div>
        {customBillingSegmentCount ? (
          <CustomBillingSegmentsEditor
            segments={draft.customBillingSegments}
            unit={unit}
            onChanged={updateCustomBillingSegment}
            onRemoved={removeCustomBillingSegment}
            validationIssues={validationIssues}
          />
        ) : (
          <p className="quantity-custom-billing-empty">
            标准收费 ¥{billingProfile.price.toFixed(2)} / {unit === "animal_day" ? "只/天" : "笼/天"}
          </p>
        )}
        <QuantityFieldError issues={validationIssues} target={{ field: "customBillingSegments" }} />
      </div>
    </div>
  );
  if (mobile)
    return (
      <MobileCollapse
        className="quantity-mobile-options"
        activeKey={optionsExpanded ? ["options"] : []}
        onChange={(keys) => {
          if (!keys.includes("options") && preferredInput.current?.reportValidity() === false) return;
          setOptionsExpanded(keys.includes("options"));
        }}
      >
        <MobileCollapse.Panel
          key="options"
          title={
            <span className="quantity-options-toggle-copy">
              <strong>计费扩展选项</strong>
              {badges.length ? (
                <span className="quantity-options-badges" aria-label="已启用计费扩展选项">
                  {badges.map((badge) => (
                    <MobileTag key={badge} color="primary" fill="outline">
                      {badge}
                    </MobileTag>
                  ))}
                </span>
              ) : null}
            </span>
          }
        >
          <div inert={!optionsExpanded}>{content}</div>
        </MobileCollapse.Panel>
      </MobileCollapse>
    );
  return (
    <div className={`quantity-options-panel ${optionsExpanded ? "expanded" : "collapsed"}`}>
      <Collapse
        className="quantity-options-collapse"
        ghost
        activeKey={optionsExpanded ? ["options"] : []}
        onChange={(keys) => setOptionsExpanded(keys.includes("options"))}
        destroyOnHidden={false}
        classNames={{ header: "quantity-options-toggle" }}
        styles={{ body: { padding: 0 } }}
        items={[
          {
            key: "options",
            id: "quantity-options",
            showArrow: false,
            label: (
              <span className="quantity-options-toggle-content">
                <span className="quantity-options-toggle-copy">
                  <strong>计费扩展选项</strong>
                  {badges.length ? (
                    <span className="quantity-options-badges" aria-label="已启用计费扩展选项">
                      {badges.map((label) => (
                        <Tag key={label} className="quantity-options-badge">
                          {label}
                        </Tag>
                      ))}
                    </span>
                  ) : null}
                </span>
                <span className="quantity-options-toggle-icon" aria-hidden="true">
                  {optionsExpanded ? "收起" : "展开"}
                </span>
              </span>
            ),
            children: content,
          },
        ]}
      />
    </div>
  );
}

function CustomBillingSegmentsEditor({
  segments,
  unit,
  onChanged,
  onRemoved,
  validationIssues,
}: {
  segments: CustomBillingSegment[];
  unit: "animal_day" | "cage_day";
  onChanged: (id: string, update: Partial<CustomBillingSegment>) => void;
  onRemoved: (id: string) => void;
  validationIssues: QuantitySheetValidationIssue[];
}) {
  const quantityLabel = unit === "animal_day" ? "动物数/天" : "笼数/天";
  const unitLabel = unit === "animal_day" ? "只/天" : "笼/天";
  return (
    <div className="custom-billing-segments" aria-label="自定义收费区间">
      {segments.map((segment, index) => (
        <section key={segment.id} className="custom-billing-segment" aria-label={`区间 ${index + 1}`}>
          <div className="custom-billing-segment-head">
            <div>
              <strong>区间 {index + 1}</strong>
              <span>
                {customBillingUsesAllQuantity(segment)
                  ? "按每日实际结余核算"
                  : `预估 ¥${estimateCustomBillingSegment(segment).toFixed(2)}`}
              </span>
            </div>
            <Button danger size="small" onClick={() => onRemoved(segment.id)}>
              删除
            </Button>
          </div>
          <Space wrap>
            <Switch
              aria-label={`区间 ${index + 1} 全部${unit === "animal_day" ? "动物" : "笼位"}按自定义收费`}
              checked={customBillingUsesAllQuantity(segment)}
              onChange={(checked) => onChanged(segment.id, { quantityMode: checked ? "all" : "fixed", quantity: null })}
            />
            <span>全部{unit === "animal_day" ? "动物" : "笼位"}按自定义收费</span>
            <HelpPopover label={`区间 ${index + 1} 实际结余计费说明`}>
              仅在本区间内，按每天实际结余数量计算。
            </HelpPopover>
          </Space>
          <div className="custom-billing-segment-fields">
            <div className="custom-billing-field">
              <span>开始日期</span>
              <DateInput
                {...quantityValidationProps(validationIssues, {
                  field: "customBillingSegments",
                  segmentId: segment.id,
                  segmentField: "startDate",
                })}
                label="开始日期"
                value={segment.startDate}
                onChange={(value) => onChanged(segment.id, { startDate: value })}
              />
              <QuantityFieldError
                issues={validationIssues}
                target={{ field: "customBillingSegments", segmentId: segment.id, segmentField: "startDate" }}
              />
            </div>
            <div className="custom-billing-field">
              <span>结束日期</span>
              <DateInput
                {...quantityValidationProps(validationIssues, {
                  field: "customBillingSegments",
                  segmentId: segment.id,
                  segmentField: "endDate",
                })}
                label="结束日期"
                value={segment.endDate}
                onChange={(value) => onChanged(segment.id, { endDate: value })}
              />
              <QuantityFieldError
                issues={validationIssues}
                target={{ field: "customBillingSegments", segmentId: segment.id, segmentField: "endDate" }}
              />
            </div>
            {customBillingUsesAllQuantity(segment) ? (
              <div className="custom-billing-field">
                <span>{quantityLabel}</span>
                <Typography.Text>当天全部实际结余</Typography.Text>
              </div>
            ) : (
              <label>
                {quantityLabel}
                <InputNumber<number>
                  {...quantityValidationProps(validationIssues, {
                    field: "customBillingSegments",
                    segmentId: segment.id,
                    segmentField: "quantity",
                  })}
                  aria-label={`区间 ${index + 1} 每日数量`}
                  min={1}
                  step={1}
                  value={segment.quantity ?? null}
                  placeholder="每日数量"
                  onChange={(event) => onChanged(segment.id, { quantity: event == null ? null : Number(event) })}
                />
                <QuantityFieldError
                  issues={validationIssues}
                  target={{ field: "customBillingSegments", segmentId: segment.id, segmentField: "quantity" }}
                />
              </label>
            )}
            <label>
              单价（元/{unitLabel}）
              <InputNumber<number>
                {...quantityValidationProps(validationIssues, {
                  field: "customBillingSegments",
                  segmentId: segment.id,
                  segmentField: "unitPrice",
                })}
                aria-label={`区间 ${index + 1} 收费单价`}
                min={0.01}
                step={0.01}
                value={segment.unitPrice ?? null}
                placeholder="收费单价"
                onChange={(event) => onChanged(segment.id, { unitPrice: event == null ? null : Number(event) })}
              />
              <QuantityFieldError
                issues={validationIssues}
                target={{ field: "customBillingSegments", segmentId: segment.id, segmentField: "unitPrice" }}
              />
            </label>
            <div className="custom-billing-segment-note custom-billing-field">
              <span>收费说明</span>
              <Input
                aria-label="收费说明"
                value={segment.note}
                placeholder="例如：特殊饲料"
                onChange={(event) => onChanged(segment.id, { note: event.target.value })}
              />
            </div>
          </div>
        </section>
      ))}
    </div>
  );
}

function estimateCustomBillingSegment(segment: CustomBillingSegment) {
  if (!segment.quantity || !segment.unitPrice) return 0;
  const start = new Date(`${segment.startDate}T00:00:00`);
  const end = new Date(`${segment.endDate}T00:00:00`);
  const days = Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1;
  return Math.max(days, 0) * segment.quantity * segment.unitPrice;
}
function billingOptionsBadges({
  freeCageEnabled,
  fullExemption,
  tierPriorityEnabled,
  customBillingSegmentCount,
}: {
  freeCageEnabled: boolean;
  fullExemption: boolean;
  tierPriorityEnabled: boolean;
  customBillingSegmentCount: number;
}) {
  return [
    freeCageEnabled ? "优先减免" : "",
    fullExemption ? "全额减免" : "",
    tierPriorityEnabled ? "优先梯度" : "",
    customBillingSegmentCount ? `自定义收费 ${customBillingSegmentCount} 条` : "",
  ].filter(Boolean);
}
