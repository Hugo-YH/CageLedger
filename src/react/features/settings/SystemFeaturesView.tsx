import { ResponsiveSwitch as Switch } from "../../components/ui/ResponsiveSwitch";
import { List } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { Alert, Card, Flex, Tag, Typography } from "antd";
import { useEffect, useState } from "react";

import {
  DEFAULT_SYSTEM_FEATURE_FLAGS,
  SYSTEM_FEATURE_KEYS,
  type SystemFeatureFlags,
  type SystemFeatureKey,
  type SystemFeatures,
} from "../../../contracts/systemFeatures";
import { useSaveSystemFeatures, useSystemFeatures } from "../../api/systemFeatures";
import { PageSkeleton, PageState } from "../../components/WorkspaceUi";
import { ActionButton, ActionIcon, CommandBar, ListRefreshStatus } from "../../components/ui";
import { useUnsavedChanges } from "../../hooks/useUnsavedChanges";

const featureDetails: Record<SystemFeatureKey, { name: string; description: string }> = {
  intake: { name: "笼卡管理", description: "预约消息识别、待接收批次和二维码扫描入口。" },
  reception: { name: "接收管理", description: "已接收批次查询和接收记录 Excel 导出入口。" },
  quarantine: { name: "检疫管理", description: "检疫批次、检测和报告入口。" },
  cages: { name: "笼位管理", description: "动态笼位图和饲养间占用管理入口。" },
  animal: { name: "动物管理", description: "动物巡检、异常处置和巡检记录入口。" },
  billing: { name: "饲养管理", description: "录入和维护数量统计表，查看饲养运行数据。" },
  "technical-services": { name: "技术服务费管理", description: "技术服务明细录入和历史维护入口。" },
  settlement: { name: "结算管理", description: "结算列表、单据跟踪和汇总导出入口。" },
};

function sameFlags(left: SystemFeatureFlags, right: SystemFeatureFlags) {
  return SYSTEM_FEATURE_KEYS.every((key) => left[key] === right[key]);
}

function isNewerFeatures(candidate: SystemFeatures, current: SystemFeatures | null) {
  if (!current) return true;
  if (candidate.updatedAt === current.updatedAt) return false;
  if (!candidate.updatedAt) return false;
  if (!current.updatedAt) return true;
  return candidate.updatedAt > current.updatedAt;
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function SystemFeaturesView() {
  const mobile = useIsMobileLayout();
  const feedback = useOperationFeedback();
  const [saveError, setSaveError] = useState("");
  const features = useSystemFeatures();
  const save = useSaveSystemFeatures();
  const [draft, setDraft] = useState<SystemFeatureFlags | null>(null);
  const [baseline, setBaseline] = useState<SystemFeatures | null>(null);
  const FeatureList = mobile ? List : "div";
  const dirty = Boolean(draft && baseline && !sameFlags(draft, baseline.enabled));

  useEffect(() => {
    if (!features.data || dirty || !isNewerFeatures(features.data, baseline)) return;
    setDraft(features.data.enabled);
    setBaseline(features.data);
  }, [baseline, dirty, features.data]);

  useUnsavedChanges(dirty, save.isPending);

  const currentDraft = draft ?? features.data?.enabled ?? DEFAULT_SYSTEM_FEATURE_FLAGS;
  const enabledCount = SYSTEM_FEATURE_KEYS.filter((key) => currentDraft[key]).length;
  const changed = SYSTEM_FEATURE_KEYS.filter((key) => baseline && currentDraft[key] !== baseline.enabled[key]);

  if (features.isPending && !features.data) {
    return (
      <section className="workspace-view settings-workspace system-features-page" data-feature="administration">
        <PageSkeleton label="业务入口设置" variant="form" />
      </section>
    );
  }
  if (features.isError && !features.data) {
    return (
      <section className="workspace-view settings-workspace system-features-page" data-feature="administration">
        <PageState title="业务入口设置加载失败" detail="请检查服务连接后重试。" retry={() => void features.refetch()} />
      </section>
    );
  }

  async function refresh() {
    const result = await features.refetch();
    if (dirty && !result.isError) void feedback.message.info("已刷新服务器配置，未覆盖当前未保存的修改。");
  }
  async function saveChanges() {
    if (!baseline || !dirty) return;
    setSaveError("");
    try {
      const response = await save.mutateAsync({ enabled: currentDraft, expectedUpdatedAt: baseline.updatedAt });
      setDraft(response.item.enabled);
      setBaseline(response.item);
      feedback.success("业务入口设置已保存");
    } catch (error) {
      setSaveError(errorMessage(error, "业务入口设置保存失败，请重试。"));
    }
  }
  function discardChanges() {
    const latest = features.data && isNewerFeatures(features.data, baseline) ? features.data : baseline;
    if (!latest) return;
    setDraft(latest.enabled);
    setBaseline(latest);
    setSaveError("");
  }

  return (
    <section className="workspace-view settings-workspace system-features-page" data-feature="administration">
      <CommandBar
        ariaLabel="业务入口设置"
        title="业务入口设置"
        sticky={!mobile}
        description="控制业务入口是否显示；关闭入口后，已有记录、历史数据和业务规则仍会保留。"
        context={
          <>
            <Typography.Text type="secondary" aria-live="polite">
              已启用 {enabledCount} / {SYSTEM_FEATURE_KEYS.length} 个功能
            </Typography.Text>
            {changed.length > 0 && !mobile && <Tag color="warning">{changed.length} 项未保存</Tag>}
            <ListRefreshStatus active={features.isFetching && !save.isPending} />
          </>
        }
        responsiveActions={[
          {
            key: "refresh",
            label: "刷新",
            icon: <ActionIcon name="refresh" />,
            loading: features.isFetching,
            onClick: () => void refresh(),
          },
          ...(dirty
            ? [
                {
                  key: "discard",
                  label: "放弃修改",
                  icon: <ActionIcon name="undo" />,
                  disabled: save.isPending,
                  onClick: discardChanges,
                },
              ]
            : []),
        ]}
        primaryAction={
          <ActionButton
            icon={<ActionIcon name="save" />}
            disabled={!dirty}
            loading={save.isPending}
            tone="primary"
            onClick={() => void saveChanges()}
          >
            保存设置
          </ActionButton>
        }
      />
      <div className="workspace-body settings-workspace-body">
        {saveError ? <Alert showIcon type="error" title={saveError} /> : null}
        {features.isError ? (
          <Alert
            showIcon
            type="error"
            title="业务入口设置更新失败，当前未保存修改已保留"
            action={
              <ActionButton
                icon={<ActionIcon name="refresh" />}
                loading={features.isFetching}
                onClick={() => void refresh()}
              >
                重试
              </ActionButton>
            }
          />
        ) : null}
        <FeatureList className={mobile ? "mobile-settings-features" : "settings-option-grid"}>
          {SYSTEM_FEATURE_KEYS.map((key) => {
            const feature = featureDetails[key];
            const controlId = `system-feature-${key}`;
            const descriptionId = `${controlId}-description`;
            const label = (
              <label className="system-feature-label" htmlFor={controlId}>
                <Typography.Text strong>{feature.name}</Typography.Text>
                <Typography.Text id={descriptionId} type="secondary">
                  {feature.description}
                </Typography.Text>
              </label>
            );
            const control = (
              <Switch
                aria-label={feature.name}
                aria-describedby={descriptionId}
                checked={currentDraft[key]}
                disabled={save.isPending}
                id={controlId}
                onChange={(checked) =>
                  setDraft((previous) => ({ ...(previous ?? DEFAULT_SYSTEM_FEATURE_FLAGS), [key]: checked }))
                }
              />
            );
            if (mobile)
              return (
                <List.Item key={key} extra={control}>
                  {label}
                </List.Item>
              );
            return (
              <Card key={key} size="small" className={changed.includes(key) ? "settings-feature-edited" : undefined}>
                <Flex align="center" gap={16} justify="space-between">
                  {label}
                  <Flex align="center" gap={8}>
                    {changed.includes(key) && <Tag color="warning">{currentDraft[key] ? "待启用" : "待关闭"}</Tag>}
                    {control}
                  </Flex>
                </Flex>
              </Card>
            );
          })}
        </FeatureList>
      </div>
    </section>
  );
}
