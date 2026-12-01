import { Alert, Card, Flex, Radio, Select, Space, Switch, Typography, theme } from "antd";
import { useEffect, useState } from "react";

import type { AssistantSettings, AssistantSettingsValues } from "../../../contracts/assistantSettings";
import { useUsers } from "../../api/administration";
import { useAssistantSettings, useSaveAssistantSettings } from "../../api/assistantSettings";
import { PageSkeleton, PageState } from "../../components/WorkspaceUi";
import { ActionButton, ActionIcon, CommandBar, ListRefreshStatus } from "../../components/ui";
import { useOperationFeedback } from "../../hooks/useOperationFeedback";
import { useUnsavedChanges } from "../../hooks/useUnsavedChanges";

function equalValues(left: AssistantSettingsValues, right: AssistantSettingsValues) {
  return (
    left.enabled === right.enabled &&
    left.accessMode === right.accessMode &&
    (left.accessMode === "all_admins" ||
      (left.allowedUserIds.length === right.allowedUserIds.length &&
        left.allowedUserIds.every((id) => right.allowedUserIds.includes(id))))
  );
}

function isNewer(candidate: AssistantSettings, current: AssistantSettings | null) {
  return !current || Boolean(candidate.updatedAt && candidate.updatedAt > (current.updatedAt ?? ""));
}

export function AssistantSettingsView() {
  const { token } = theme.useToken();
  const feedback = useOperationFeedback();
  const settings = useAssistantSettings();
  const save = useSaveAssistantSettings();
  const [draft, setDraft] = useState<AssistantSettingsValues | null>(null);
  const [baseline, setBaseline] = useState<AssistantSettings | null>(null);
  const [saveError, setSaveError] = useState("");
  const saved = settings.data?.item;
  const values = draft ?? saved;
  const dirty = Boolean(draft && baseline && !equalValues(draft, baseline));
  const selectedMode = values?.accessMode === "selected_admins";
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
  const admins = users.data?.users.filter((user) => user.role === "admin" && user.active);
  const eligibleIds = new Set(admins?.map((user) => user.id));
  const allowedIds = admins ? values.allowedUserIds.filter((id) => eligibleIds.has(id)) : values.allowedUserIds;
  const invalidSelection = Boolean(values.enabled && selectedMode && admins && !allowedIds.length);
  const readyToSave = dirty && !invalidSelection && (!values.enabled || !selectedMode || (admins && !users.isError));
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
      {saveError ? <Alert type="error" showIcon title={saveError} /> : null}
      <CommandBar
        ariaLabel="AI 助手设置"
        title="AI 助手设置"
        context={
          <Typography.Text type="secondary">
            {settings.data.item.enabled ? (canUse ? "当前账号已获授权" : "当前账号未获授权") : "助手已停用"}
          </Typography.Text>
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
        <ListRefreshStatus active={refreshing && !save.isPending} />
        <Flex vertical gap={token.marginSM}>
          {settings.isError ? <Alert type="warning" showIcon title="助手设置刷新失败，当前草稿已保留。" /> : null}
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
              <Radio.Group aria-label="使用权限" name="assistant-access" value={values.accessMode}>
                <Space wrap>
                  <Radio
                    value="all_admins"
                    disabled={save.isPending}
                    onChange={() => setDraft({ ...values, accessMode: "all_admins" })}
                  >
                    所有系统管理员
                  </Radio>
                  <Radio
                    value="selected_admins"
                    disabled={save.isPending}
                    onChange={() => setDraft({ ...values, accessMode: "selected_admins" })}
                  >
                    指定系统管理员
                  </Radio>
                </Space>
              </Radio.Group>
              {selectedMode ? (
                <Flex vertical gap={token.marginXS}>
                  <label htmlFor="assistant-settings-admins">可使用助手的管理员</label>
                  <Select<string[]>
                    id="assistant-settings-admins"
                    aria-label="可使用助手的管理员"
                    mode="multiple"
                    allowClear
                    placeholder="选择系统管理员"
                    showSearch={{ optionFilterProp: "label" }}
                    value={admins ? allowedIds : []}
                    options={admins?.map((user) => ({
                      value: user.id,
                      label: `${user.displayName || user.username}（${user.username}）`,
                    }))}
                    loading={users.isFetching}
                    disabled={save.isPending || !admins || users.isError}
                    status={invalidSelection ? "error" : undefined}
                    onChange={(allowedUserIds) => setDraft({ ...values, allowedUserIds })}
                  />
                  {users.isError ? (
                    <Typography.Text type="danger">管理员名单加载失败，请刷新后重试。</Typography.Text>
                  ) : null}
                  {invalidSelection ? (
                    <Typography.Text type="danger">启用时请至少选择一位管理员。</Typography.Text>
                  ) : null}
                  {admins && allowedIds.length < values.allowedUserIds.length ? (
                    <Typography.Text type="secondary">已不具备管理员资格的账号会在保存时移除。</Typography.Text>
                  ) : null}
                </Flex>
              ) : null}
            </Flex>
          </Card>
          <Card title="模型状态" size="small">
            <Flex align="center" gap={token.marginSM} wrap>
              <Typography.Text type={model.configured ? undefined : "warning"}>
                {model.configured ? "模型已配置" : "模型未配置"}
              </Typography.Text>
              {model.name ? <Typography.Text code>{model.name}</Typography.Text> : null}
            </Flex>
            {!model.configured ? (
              <Typography.Text type="secondary">模型配置完成后可使用自然语言查询。</Typography.Text>
            ) : null}
          </Card>
        </Flex>
      </div>
    </section>
  );
}
