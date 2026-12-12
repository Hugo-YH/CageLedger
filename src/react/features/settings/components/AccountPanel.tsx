import { useState, type ReactNode } from "react";
import { Collapse, Space, Tag, Typography } from "antd";
import { Collapse as MobileCollapse, Button as MobileButton, Tag as MobileTag } from "antd-mobile";
import type { ManagedUser } from "../../../api/contracts";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";

function UserListLabel({ current, user }: { current: boolean; user: ManagedUser }) {
  return (
    <Space size={8} wrap>
      <Typography.Text strong>{user.displayName}</Typography.Text>
      <Typography.Text type="secondary">{user.username}</Typography.Text>
      <Tag color={user.role === "admin" ? "blue" : "default"}>
        {user.role === "admin" ? "系统管理员" : `${user.roomIds.length} 个授权饲养间`}
      </Tag>
      {current ? <Tag color="processing">当前账号</Tag> : null}
    </Space>
  );
}

export function AccountPanel({
  user,
  current,
  dirty,
  children,
}: {
  user: ManagedUser;
  current: boolean;
  dirty: boolean;
  children: ReactNode;
}) {
  const mobile = useIsMobileLayout();
  const [expanded, setExpanded] = useState<string[]>([]);
  if (mobile)
    return (
      <MobileCollapse activeKey={expanded} onChange={setExpanded}>
        <MobileCollapse.Panel
          key={user.id}
          title={
            <MobileButton
              fill="none"
              block
              className="mobile-settings-account-heading"
              aria-expanded={expanded.includes(user.id)}
            >
              <strong>{user.displayName || user.username}</strong> {user.username}
              <span>
                <MobileTag color={user.role === "admin" ? "primary" : "default"} fill="outline">
                  {user.role === "admin" ? "系统管理员" : `${user.roomIds.length} 个授权饲养间`}
                </MobileTag>{" "}
                {current && (
                  <MobileTag color="primary" fill="outline">
                    当前账号
                  </MobileTag>
                )}
              </span>
            </MobileButton>
          }
        >
          <div inert={!expanded.includes(user.id)}>{children}</div>
        </MobileCollapse.Panel>
      </MobileCollapse>
    );
  return (
    <Collapse
      className="settings-user-collapse"
      classNames={{ header: "settings-user-collapse-header", body: "settings-user-collapse-body" }}
      activeKey={expanded}
      onChange={setExpanded}
      items={[
        {
          key: user.id,
          className: "settings-user-collapse-item",
          label: <UserListLabel current={current} user={user} />,
          extra: dirty ? <Tag color="warning">未保存</Tag> : undefined,
          children,
        },
      ]}
    />
  );
}
