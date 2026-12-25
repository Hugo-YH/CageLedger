import { ResponsiveInput as Input } from "../../../components/ui/ResponsiveInput";
import { ResponsiveSelect as Select } from "../../../components/ui/ResponsiveSelect";
import { useId, useState } from "react";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Checkbox, Flex, Transfer, Typography } from "antd";
import { CheckList, Checkbox as MobileCheckbox } from "antd-mobile";
import { SettingsField, SettingsForm } from "./SettingsForm";

import type { CageRoom, UserRole } from "../../../api/contracts";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { ResponsiveSearch } from "../../../components/ui/ResponsiveSearch";
import { FormFieldLabel } from "../../../components/ui/FormFieldLabel";

export interface UserDraft {
  username: string;
  displayName: string;
  phone: string;
  password: string;
  role: UserRole;
  roomIds: string[];
  billingLockAllowed: boolean;
}
export type UserErrors = Partial<Record<keyof UserDraft, string>>;

function RoomAccess({
  rooms,
  value,
  disabled,
  onChange,
}: {
  rooms: CageRoom[];
  value: string[];
  disabled: boolean;
  onChange: (value: string[]) => void;
}) {
  const mobile = useIsMobileLayout();
  const [search, setSearch] = useState("");
  const data = rooms.map((room) => ({ key: room.id, title: room.name }));

  if (!mobile) {
    return (
      <Transfer
        aria-label="饲养间授权"
        dataSource={data}
        targetKeys={value}
        titles={["可授权饲养间", "已授权饲养间"]}
        actions={[<Button type="primary">授权</Button>, <Button>移除授权</Button>]}
        showSearch={{ placeholder: "搜索饲养间" }}
        showSelectAll={false}
        disabled={disabled}
        render={(room) => room.title}
        classNames={{
          root: "settings-room-access-transfer",
          section: "settings-room-access-section",
          actions: "settings-room-access-actions",
        }}
        styles={{ section: { width: "100%", minWidth: 0 }, body: { overflowY: "auto" } }}
        onChange={(keys) => onChange(keys.map(String))}
      >
        {({ direction, disabled, filteredItems, selectedKeys, onItemSelect }) => (
          <Flex
            className="settings-room-access-options"
            role="group"
            aria-label={direction === "left" ? "可授权饲养间" : "已授权饲养间"}
            vertical
            gap="small"
          >
            {filteredItems.length ? (
              filteredItems.map((room) => (
                <Checkbox
                  key={room.key}
                  checked={selectedKeys.includes(room.key)}
                  disabled={disabled}
                  onChange={(event) => onItemSelect(room.key, event.target.checked)}
                >
                  {room.title}
                </Checkbox>
              ))
            ) : (
              <Typography.Text type="secondary">没有符合条件的饲养间</Typography.Text>
            )}
          </Flex>
        )}
      </Transfer>
    );
  }

  const query = search.trim().toLocaleLowerCase();
  const filtered = data.filter((room) => room.title.toLocaleLowerCase().includes(query));
  return (
    <Flex className="settings-room-access" vertical gap="small" role="group" aria-label="饲养间授权">
      {!disabled ? <ResponsiveSearch allowClear placeholder="搜索饲养间" value={search} onChange={setSearch} /> : null}
      {filtered.length ? (
        <CheckList
          mode="card"
          multiple
          value={value}
          disabled={disabled}
          onChange={(keys) => onChange(keys.map(String))}
        >
          {filtered.map(({ key, title }) => {
            const checked = value.includes(key);
            return (
              <div
                key={key}
                role="checkbox"
                aria-checked={checked}
                aria-disabled={disabled || undefined}
                tabIndex={disabled ? -1 : 0}
                onKeyDown={(event) => {
                  if (disabled || (event.key !== " " && event.key !== "Enter")) return;
                  event.preventDefault();
                  onChange(checked ? value.filter((id) => id !== key) : [...value, key]);
                }}
              >
                <CheckList.Item value={key}>{title}</CheckList.Item>
              </div>
            );
          })}
        </CheckList>
      ) : disabled ? null : (
        <Typography.Text type="secondary" role="status">
          没有符合条件的饲养间
        </Typography.Text>
      )}
    </Flex>
  );
}

export function UserFields({
  draft,
  errors = {},
  rooms,
  roomsReady,
  roomsError,
  onRetryRooms,
  onChange,
  creating = false,
  disabled = false,
}: {
  draft: UserDraft;
  errors?: UserErrors;
  rooms: CageRoom[];
  roomsReady: boolean;
  roomsError: boolean;
  onRetryRooms?: () => void;
  onChange: (draft: UserDraft) => void;
  creating?: boolean;
  disabled?: boolean;
}) {
  const lockLabel = "允许锁定、解锁结算流程，撤回本人或他人经手的未归档单据、导出月度汇总，并可为已归档流程补录报销单";
  const id = useId();
  const mobile = useIsMobileLayout();
  const update = <K extends keyof UserDraft>(key: K, value: UserDraft[K]) => onChange({ ...draft, [key]: value });
  return (
    <SettingsForm disabled={disabled}>
      <SettingsField
        help={errors.username ? <span id={`${id}-username_help`}>{errors.username}</span> : undefined}
        validateStatus={errors.username ? "error" : undefined}
        htmlFor={`${id}-username`}
        label="登录名"
        required={creating || !mobile}
      >
        <Input
          id={`${id}-username`}
          aria-label="登录名"
          aria-invalid={Boolean(errors.username)}
          aria-required
          aria-describedby={errors.username ? `${id}-username_help` : undefined}
          autoComplete="username"
          value={draft.username}
          onChange={(event) => update("username", event.target.value)}
        />
      </SettingsField>
      <SettingsField
        help={errors.displayName ? <span id={`${id}-display-name_help`}>{errors.displayName}</span> : undefined}
        validateStatus={errors.displayName ? "error" : undefined}
        htmlFor={`${id}-display-name`}
        label={<FormFieldLabel label="显示姓名" help="留空时使用登录名。" />}
      >
        <Input
          id={`${id}-display-name`}
          aria-label="显示姓名"
          aria-invalid={Boolean(errors.displayName)}
          aria-describedby={errors.displayName ? `${id}-display-name_help` : undefined}
          value={draft.displayName}
          onChange={(event) => update("displayName", event.target.value)}
        />
      </SettingsField>
      <SettingsField htmlFor={`${id}-phone`} label="联系电话">
        <Input
          id={`${id}-phone`}
          type="tel"
          autoComplete="tel"
          value={draft.phone}
          placeholder="用于预约消息识别的联系电话"
          onChange={(event) => update("phone", event.target.value)}
        />
      </SettingsField>
      <SettingsField
        help={errors.password ? <span id={`${id}-password_help`}>{errors.password}</span> : undefined}
        validateStatus={errors.password ? "error" : undefined}
        htmlFor={`${id}-password`}
        label={creating ? "初始密码" : "新密码（留空保持）"}
        required={creating}
      >
        <Input.Password
          id={`${id}-password`}
          aria-invalid={Boolean(errors.password)}
          aria-required={creating || undefined}
          aria-describedby={errors.password ? `${id}-password_help` : undefined}
          autoComplete="new-password"
          value={draft.password}
          onChange={(event) => update("password", event.target.value)}
        />
      </SettingsField>
      <SettingsField htmlFor={`${id}-role`} label="角色">
        <Select
          id={`${id}-role`}
          value={draft.role}
          options={[
            { value: "room_admin", label: "房间管理员" },
            { value: "admin", label: "系统管理员" },
          ]}
          onChange={(value) => update("role", value)}
        />
      </SettingsField>
      {draft.role === "room_admin" ? (
        <SettingsField className="room-access-fieldset" label="饲养间授权">
          {!roomsReady ? (
            roomsError ? (
              <Alert
                type="error"
                showIcon
                title="饲养间读取失败，当前授权已保留"
                action={<Button onClick={onRetryRooms}>重试</Button>}
              />
            ) : (
              <Typography.Text role="status">正在读取饲养间…</Typography.Text>
            )
          ) : null}
          <RoomAccess
            rooms={rooms}
            value={draft.roomIds}
            disabled={!roomsReady || disabled}
            onChange={(values) => update("roomIds", values)}
          />
        </SettingsField>
      ) : (
        <p className="muted">系统管理员默认访问全部饲养间。</p>
      )}
      <SettingsField className="settings-billing-access" label="结算流程锁定权限">
        {mobile ? (
          <MobileCheckbox
            checked={draft.billingLockAllowed}
            disabled={disabled}
            onChange={(checked) => update("billingLockAllowed", checked)}
          >
            {lockLabel}
          </MobileCheckbox>
        ) : (
          <Checkbox
            checked={draft.billingLockAllowed}
            onChange={(event) => update("billingLockAllowed", event.target.checked)}
          >
            {lockLabel}
          </Checkbox>
        )}
      </SettingsField>
    </SettingsForm>
  );
}
