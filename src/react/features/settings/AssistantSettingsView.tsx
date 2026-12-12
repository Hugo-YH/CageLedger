import { ResponsiveSelector as Selector } from "../../components/ui/ResponsiveSelector";
import { Button as MobileButton, Checkbox, Empty, List, Skeleton } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { ResponsiveSearch } from "../../components/ui/ResponsiveSearch";
import { SettingsPanel as Card } from "./components/SettingsPanel";
import { ResponsiveSelect as Select } from "../../components/ui/ResponsiveSelect";
import { ResponsiveSwitch as Switch } from "../../components/ui/ResponsiveSwitch";
import { Alert, Flex, Radio, Tag, Typography, theme } from "antd";
import { useEffect, useState } from "react";

import type {
  AssistantAccessMode,
  AssistantSettings,
  AssistantSettingsValues,
} from "../../../contracts/assistantSettings";
import { useUsers } from "../../api/administration";
import { useAssistantSettings, useSaveAssistantSettings } from "../../api/assistantSettings";
import { PageSkeleton, PageState } from "../../components/WorkspaceUi";
import { ActionButton, ActionIcon, CommandBar, ListRefreshStatus } from "../../components/ui";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { useUnsavedChanges } from "../../hooks/useUnsavedChanges";

const accessOptions: Array<{ value: AssistantAccessMode; label: string }> = [
  { value: "all_users", label: "所有用户" },
  { value: "selected_users", label: "指定用户" },
  { value: "all_admins", label: "所有系统管理员" },
  { value: "selected_admins", label: "指定系统管理员" },
];

function usesAllowlist(mode: AssistantAccessMode | undefined) {
  return mode === "selected_users" || mode === "selected_admins";
}

function equalValues(left: AssistantSettingsValues, right: AssistantSettingsValues) {
  return (
    left.enabled === right.enabled &&
    left.accessMode === right.accessMode &&
    left.allowAllData === right.allowAllData &&
    (!usesAllowlist(left.accessMode) ||
      (left.allowedUserIds.length === right.allowedUserIds.length &&
        left.allowedUserIds.every((id) => right.allowedUserIds.includes(id))))
  );
}

function isNewer(candidate: AssistantSettings, current: AssistantSettings | null) {
  return !current || Boolean(candidate.updatedAt && candidate.updatedAt > (current.updatedAt ?? ""));
}

export function AssistantSettingsView() {
  const { token } = theme.useToken();
  const mobile = useIsMobileLayout();
  const feedback = useOperationFeedback();
  const settings = useAssistantSettings();
  const save = useSaveAssistantSettings();
  const [draft, setDraft] = useState<AssistantSettingsValues | null>(null);
  const [baseline, setBaseline] = useState<AssistantSettings | null>(null);
  const [saveError, setSaveError] = useState("");
  const saved = settings.data?.item;
  const values = draft ?? saved;
  const dirty = Boolean(draft && baseline && !equalValues(draft, baseline));
  const selectedMode = usesAllowlist(values?.accessMode);
  const users = useUsers(selectedMode);

  useEffect(() => {
    if (!saved || dirty || !isNewer(saved, baseline)) return;
    setDraft(saved);
    setBaseline(saved);
  }, [baseline, dirty, saved]);
  useUnsavedChanges(dirty, save.isPending);

  if (!settings.data || !values) {
    return (
      <section className="workspace-view settings-workspace" data-feature="administration">
        {settings.isError ? (
          <PageState
            title="AI 助手设置加载失败"
            detail="请检查服务连接后重试。"
            retry={() => void settings.refetch()}
          />
        ) : (
          <PageSkeleton label="AI 助手设置" variant="form" />
        )}
      </section>
    );
  }

  const { canUse, model } = settings.data;
  const administratorOnly = values.accessMode === "selected_admins";
  const accountLabel = administratorOnly ? "管理员" : "用户";
  const eligible = users.data?.users.filter((user) => user.active && (!administratorOnly || user.role === "admin"));
  const eligibleIds = new Set(eligible?.map((user) => user.id));
  const allowedIds = eligible ? values.allowedUserIds.filter((id) => eligibleIds.has(id)) : values.allowedUserIds;
  const options =
    eligible?.map((user) => ({
      value: user.id,
      label: `${user.displayName || user.username}（${user.username}）`,
    })) ?? [];
  const invalidSelection = Boolean(values.enabled && selectedMode && eligible && !allowedIds.length);
  const readyToSave = dirty && !invalidSelection && (!values.enabled || !selectedMode || (eligible && !users.isError));
  const refreshing = settings.isFetching || (selectedMode && users.isFetching);

  async function refresh() {
    const [result] = await Promise.all([settings.refetch(), selectedMode ? users.refetch() : undefined]);
    if (dirty && !result.isError) void feedback.message.info("已刷新服务器配置，当前草稿已保留。");
  }

  async function saveChanges() {
    if (!baseline || !values || !readyToSave) return;
    setSaveError("");
    try {
      const { item } = await save.mutateAsync({
        enabled: values.enabled,
        accessMode: values.accessMode,
        allowedUserIds: selectedMode ? allowedIds : [],
        allowAllData: values.allowAllData,
        expectedUpdatedAt: baseline.updatedAt,
      });
      setDraft(item);
      setBaseline(item);
      feedback.success("助手设置已保存");
    } catch (error) {
      setSaveError(error instanceof Error && error.message ? error.message : "助手设置保存失败，请重试。");
    }
  }

  function discardChanges() {
    const latest = saved && isNewer(saved, baseline) ? saved : baseline;
    if (!latest) return;
    setDraft(latest);
    setBaseline(latest);
    setSaveError("");
  }

  return (
    <section className="workspace-view settings-workspace" data-feature="administration">
      <CommandBar
        ariaLabel="AI 助手设置"
        title="AI 助手设置"
        sticky={!mobile}
        context={
          <>
            <Typography.Text type="secondary">
              {settings.data.item.enabled ? (canUse ? "当前账号已获授权" : "当前账号未获授权") : "助手已停用"}
            </Typography.Text>
            {dirty && !mobile && <Tag color="warning">修改未保存</Tag>}
            <ListRefreshStatus active={refreshing && !save.isPending} />
          </>
        }
        responsiveActions={[
          {
            key: "refresh",
            label: "刷新",
            icon: <ActionIcon name="refresh" />,
            loading: refreshing,
            disabled: save.isPending,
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
            tone="primary"
            icon={<ActionIcon name="save" />}
            loading={save.isPending}
            disabled={!readyToSave}
            onClick={() => void saveChanges()}
          >
            保存设置
          </ActionButton>
        }
      />
      <div className="workspace-body settings-workspace-body">
        {saveError ? <Alert type="error" showIcon title={saveError} /> : null}
        {settings.isError ? <Alert type="warning" showIcon title="助手设置刷新失败，当前草稿已保留。" /> : null}
        <div className="settings-option-grid">
          <Card title="启用状态" size="small">
            <Flex align="center" justify="space-between" gap={token.marginSM}>
              <label htmlFor="assistant-settings-enabled">启用 AI 助手</label>
              <Switch
                id="assistant-settings-enabled"
                aria-label="启用 AI 助手"
                checked={values.enabled}
                disabled={save.isPending}
                onChange={(enabled) => setDraft({ ...values, enabled })}
              />
            </Flex>
          </Card>
          <Card title="使用权限" size="small">
            <Flex vertical gap={token.marginSM}>
              {mobile ? (
                <Selector
                  aria-label="使用权限"
                  options={accessOptions}
                  columns={2}
                  disabled={save.isPending}
                  value={[values.accessMode]}
                  onChange={([accessMode]) => {
                    if (accessMode) setDraft({ ...values, accessMode });
                  }}
                />
              ) : (
                <Radio.Group aria-label="使用权限" name="assistant-access" value={values.accessMode}>
                  <div className="settings-access-options">
                    {accessOptions.map(({ value, label }) => (
                      <Radio
                        key={value}
                        value={value}
                        disabled={save.isPending}
                        onChange={() => setDraft({ ...values, accessMode: value })}
                      >
                        {label}
                      </Radio>
                    ))}
                  </div>
                </Radio.Group>
              )}
              {selectedMode ? (
                <Flex vertical gap={token.marginXS}>
                  {mobile ? (
                    <MobileAssistantAccounts
                      label={accountLabel}
                      options={options}
                      selected={eligible ? allowedIds : []}
                      disabled={Boolean(save.isPending || !eligible || users.isError)}
                      loading={users.isFetching && !eligible}
                      onChange={(allowedUserIds) => setDraft({ ...values, allowedUserIds })}
                    />
                  ) : (
                    <>
                      <Flex justify="space-between" align="center" gap={token.marginXS} wrap>
                        <label htmlFor="assistant-settings-users">可使用助手的{accountLabel}</label>
                        {eligible && (
                          <Typography.Text type="secondary" aria-live="polite">
                            已选 {allowedIds.length} / {eligible.length} 人
                          </Typography.Text>
                        )}
                      </Flex>
                      <Select<string[]>
                        id="assistant-settings-users"
                        aria-label={`可使用助手的${accountLabel}`}
                        mode="multiple"
                        allowClear
                        placeholder={`选择${accountLabel}`}
                        showSearch={{ optionFilterProp: "label" }}
                        value={eligible ? allowedIds : []}
                        options={options}
                        loading={users.isFetching}
                        disabled={save.isPending || !eligible || users.isError}
                        status={invalidSelection ? "error" : undefined}
                        aria-invalid={invalidSelection}
                        aria-describedby={invalidSelection ? "assistant-settings-users-error" : undefined}
                        onChange={(allowedUserIds) => setDraft({ ...values, allowedUserIds })}
                      />
                    </>
                  )}
                  {users.isError ? (
                    <Typography.Text type="danger">{accountLabel}名单加载失败，请刷新后重试。</Typography.Text>
                  ) : null}
                  {invalidSelection ? (
                    <Typography.Text id="assistant-settings-users-error" type="danger">
                      启用时请至少选择一位{accountLabel}。
                    </Typography.Text>
                  ) : null}
                  {eligible && allowedIds.length < values.allowedUserIds.length ? (
                    <Typography.Text type="secondary">不符合当前模式的账号会在保存时移除。</Typography.Text>
                  ) : null}
                </Flex>
              ) : null}
            </Flex>
          </Card>
          <Card title="数据范围" size="small">
            <Flex vertical gap={token.marginXS}>
              <Flex align="center" justify="space-between" gap={token.marginSM}>
                <label htmlFor="assistant-settings-all-data">普通账号可查询全部业务数据</label>
                <Switch
                  id="assistant-settings-all-data"
                  aria-label="普通账号可查询全部业务数据"
                  aria-describedby="assistant-settings-scope"
                  checked={values.allowAllData}
                  disabled={save.isPending}
                  onChange={(allowAllData) => setDraft({ ...values, allowAllData })}
                />
              </Flex>
              <Typography.Text id="assistant-settings-scope" type="secondary" aria-live="polite">
                {values.allowAllData
                  ? "获准使用助手的普通账号可查完整业务目录，包括跨饲养间记录。"
                  : "普通账号按已授权饲养间、本人记录和已有业务授权查询。"}
              </Typography.Text>
            </Flex>
          </Card>
          <Card title="模型状态" size="small">
            <Flex align="center" gap={token.marginSM} wrap>
              <Tag color={model.configured ? "success" : "warning"}>
                {model.configured ? "模型已配置" : "模型未配置"}
              </Tag>
              {model.name ? <Typography.Text code>{model.name}</Typography.Text> : null}
            </Flex>
            {!model.configured ? (
              <Typography.Text type="secondary">模型配置完成后可使用自然语言查询。</Typography.Text>
            ) : null}
          </Card>
        </div>
      </div>
    </section>
  );
}

function MobileAssistantAccounts({
  label,
  options,
  selected,
  disabled,
  loading,
  onChange,
}: {
  label: string;
  options: { value: string; label: string }[];
  selected: string[];
  disabled: boolean;
  loading: boolean;
  onChange: (ids: string[]) => void;
}) {
  const [search, setSearch] = useState("");
  const keyword = search.trim().toLowerCase();
  const shown = options.filter((item) => item.label.toLowerCase().includes(keyword));
  if (loading)
    return (
      <div role="status" aria-label="正在读取账号">
        <Skeleton.Paragraph lineCount={3} />
      </div>
    );
  return (
    <div className="mobile-settings-allowlist" role="group" aria-label={`可使用助手的${label}`}>
      <div>
        可使用助手的{label} · 已选 {selected.length}
        <MobileButton fill="none" color="primary" disabled={disabled || !selected.length} onClick={() => onChange([])}>
          清空
        </MobileButton>
      </div>
      <ResponsiveSearch
        aria-label="搜索账号"
        placeholder="搜索姓名或账号"
        value={search}
        allowClear
        onChange={setSearch}
      />
      {shown.length ? (
        <List>
          {shown.map(({ value, label }) => (
            <List.Item key={value}>
              <Checkbox
                checked={selected.includes(value)}
                disabled={disabled}
                onChange={(checked) => onChange(checked ? [...selected, value] : selected.filter((id) => id !== value))}
              >
                {label}
              </Checkbox>
            </List.Item>
          ))}
        </List>
      ) : (
        <Empty description="没有匹配的账号" />
      )}
    </div>
  );
}
