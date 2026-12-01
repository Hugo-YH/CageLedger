import {
  AppstoreOutlined,
  AuditOutlined,
  BookOutlined,
  CalculatorOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  DownOutlined,
  EditOutlined,
  HomeOutlined,
  InboxOutlined,
  InfoCircleOutlined,
  MessageOutlined,
  QrcodeOutlined,
  ReloadOutlined,
  RobotOutlined,
  ShopOutlined,
  TableOutlined,
  TeamOutlined,
  UnorderedListOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { Button as MobileButton, List, Popup, TabBar } from "antd-mobile";
import { Fragment, useEffect, useState, type ReactNode } from "react";

import type { SessionUser } from "../../api/contracts";
import type { WorkspaceView } from "../../state/ui";
import {
  billingSidebarItems,
  technicalServiceSidebarItems,
  settlementSidebarItems,
  type SettingsIcon,
  type SettingsNavigationGroup,
} from "./workspaceNavigation";
import { SyringeOutlined } from "../../components/ui/SyringeOutlined";
import { useViewVisibility } from "../../state/systemFeatureVisibility";
import { useMobileMotion } from "../../hooks/useMobileMotion";

const settingsIcon: Record<SettingsIcon, ReactNode> = {
  grid: <AppstoreOutlined aria-hidden />,
  book: <BookOutlined aria-hidden />,
  clipboard: <UnorderedListOutlined aria-hidden />,
  building: <ShopOutlined aria-hidden />,
  info: <InfoCircleOutlined aria-hidden />,
  database: <DatabaseOutlined aria-hidden />,
  users: <TeamOutlined aria-hidden />,
  assistant: <RobotOutlined aria-hidden />,
};

const billingIcon: Record<string, ReactNode> = {
  grid: <AppstoreOutlined />,
  calculator: <CalculatorOutlined />,
  book: <BookOutlined />,
  refresh: <ReloadOutlined />,
};

export function MobileNavigation({
  activeView,
  open,
  settingsGroups,
  user,
  onClose,
  onNavigate,
  onOpen,
  onOpenProjectHome,
  onRefresh,
  onSignOut,
}: {
  activeView: WorkspaceView;
  open: boolean;
  settingsGroups: SettingsNavigationGroup[];
  user: SessionUser;
  onClose: () => void;
  onNavigate: (view: WorkspaceView) => void;
  onOpen: () => void;
  onOpenProjectHome: () => void;
  onRefresh: () => void;
  onSignOut: () => void;
}) {
  const reducedMotion = useMobileMotion();
  const visible = useViewVisibility();
  const activeKey = mobileKey(activeView);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose, open]);

  return (
    <>
      <div className="ant-mobile-tabbar" aria-label="移动端主导航" data-ui="mobile-navigation" role="tablist">
        <TabBar
          activeKey={activeKey}
          onChange={(key) => {
            const destination = mobileTabDestination(key);
            if (destination) {
              onNavigate(destination);
              return;
            }
            onOpen();
          }}
        >
          <TabBar.Item
            icon={<DashboardOutlined />}
            key="dashboard"
            title={mobileTabTitle("总览", activeKey === "dashboard")}
          />
          {visible("cages") ? (
            <TabBar.Item
              icon={<AppstoreOutlined />}
              key="cages"
              title={mobileTabTitle("笼位", activeKey === "cages")}
            />
          ) : null}
          {visible("animal-inspection-entry") ? (
            <TabBar.Item icon={<AuditOutlined />} key="animal" title={mobileTabTitle("动物", activeKey === "animal")} />
          ) : null}
          <TabBar.Item icon={<AppstoreOutlined />} key="more" title={mobileTabTitle("更多", false)} />
        </TabBar>
      </div>
      <Popup
        bodyClassName={`ant-mobile-navigation-popup${open ? "" : " ant-mobile-navigation-popup-closed"}`}
        bodyStyle={{ borderRadius: "8px 8px 0 0" }}
        maskClassName={`ant-mobile-navigation-mask${open ? "" : " ant-mobile-navigation-mask-closed"}`}
        disableBodyScroll={open || !reducedMotion}
        destroyOnClose
        position="bottom"
        visible={open}
        onClose={onClose}
        onMaskClick={onClose}
      >
        <div className="ant-mobile-navigation-sheet" data-ui="mobile-navigation-sheet">
          <div className="ant-mobile-sheet-head">
            <div>
              <strong>全部功能</strong>
              <span className="ant-mobile-sheet-subtitle">按业务分组快速切换</span>
            </div>
            <MobileButton fill="none" onClick={onClose} size="mini">
              关闭
            </MobileButton>
          </div>
          <div className="ant-mobile-sheet-scroll">
            <List header="项目门户">
              <List.Item arrow prefix={<HomeOutlined />} onClick={onOpenProjectHome}>
                主页
              </List.Item>
            </List>
            {visible("intake-entry") ? (
              <List header="笼卡管理">
                <MenuItem icon={<EditOutlined />} label="预约消息识别" view="intake-entry" onNavigate={onNavigate} />
                <MenuItem icon={<InboxOutlined />} label="待接收批次" view="intake-batches" onNavigate={onNavigate} />
                <MenuItem
                  icon={<QrcodeOutlined />}
                  label="二维码扫描"
                  view="cage-card-scanner"
                  onNavigate={onNavigate}
                />
              </List>
            ) : null}
            {visible("reception-list") ? (
              <List header="接收管理">
                <MenuItem icon={<BookOutlined />} label="接收列表" view="reception-list" onNavigate={onNavigate} />
              </List>
            ) : null}
            {visible("quarantine-batches") ? (
              <List header="检疫管理">
                <MenuItem icon={<BookOutlined />} label="检疫批次" view="quarantine-batches" onNavigate={onNavigate} />
                <MenuItem
                  icon={<AuditOutlined />}
                  label="寄生虫检测"
                  view="quarantine-parasite"
                  onNavigate={onNavigate}
                />
                <MenuItem icon={<AuditOutlined />} label="ELISA检测" view="quarantine-elisa" onNavigate={onNavigate} />
                <MenuItem icon={<AuditOutlined />} label="PCR检测" view="quarantine-pcr" onNavigate={onNavigate} />
                <MenuItem icon={<AuditOutlined />} label="检疫报告" view="quarantine-reports" onNavigate={onNavigate} />
              </List>
            ) : null}
            {visible("cages") ? (
              <List header="笼位管理">
                <MenuItem icon={<AppstoreOutlined />} label="笼位管理" view="cages" onNavigate={onNavigate} />
              </List>
            ) : null}
            {visible("animal-inspection-entry") ? (
              <List header="动物管理">
                <MenuItem
                  icon={<AuditOutlined />}
                  label="动物巡检"
                  view="animal-inspection-entry"
                  onNavigate={onNavigate}
                />
                <MenuItem
                  icon={<WarningOutlined />}
                  label="异常处置"
                  view="animal-inspection-findings"
                  onNavigate={onNavigate}
                />
                <MenuItem
                  icon={<UnorderedListOutlined />}
                  label="巡检记录"
                  view="animal-inspection-records"
                  onNavigate={onNavigate}
                />
                <MenuItem
                  icon={<BookOutlined />}
                  label="巡检标准"
                  view="animal-inspection-standards"
                  onNavigate={onNavigate}
                />
              </List>
            ) : null}
            {[
              { label: "饲养费管理", icon: <TableOutlined aria-hidden />, items: billingSidebarItems() },
              { label: "技术服务费管理", icon: <SyringeOutlined />, items: technicalServiceSidebarItems() },
              {
                label: "结算管理",
                icon: <CalculatorOutlined aria-hidden />,
                items: settlementSidebarItems(user.role === "admin" || Boolean(user.billingLockAllowed)),
              },
            ]
              .filter(({ items }) => items.some((entry) => entry.view && visible(entry.view)))
              .map(({ label, icon, items }) => (
                <List
                  key={label}
                  header={
                    <>
                      {icon} {label}
                    </>
                  }
                >
                  {items.map((entry) => (
                    <MenuItem
                      icon={billingIcon[entry.icon || ""] || <CalculatorOutlined />}
                      key={entry.view}
                      label={entry.label!}
                      onNavigate={onNavigate}
                      view={entry.view!}
                    />
                  ))}
                </List>
              ))}
            <List header="帮助与反馈">
              <MenuItem icon={<MessageOutlined />} label="帮助与反馈" view="feedback" onNavigate={onNavigate} />
            </List>
            <MobileSettingsNavigation activeView={activeView} groups={settingsGroups} onNavigate={onNavigate} />
          </div>
          <div className="ant-mobile-sheet-actions">
            <MobileButton block fill="outline" onClick={onRefresh}>
              刷新页面
            </MobileButton>
            <MobileButton block color="danger" fill="outline" onClick={onSignOut}>
              退出登录
            </MobileButton>
          </div>
        </div>
      </Popup>
    </>
  );
}

function MobileSettingsNavigation({
  activeView,
  groups,
  onNavigate,
}: {
  activeView: WorkspaceView;
  groups: SettingsNavigationGroup[];
  onNavigate: (view: WorkspaceView) => void;
}) {
  const [expandedGroup, setExpandedGroup] = useState(
    () => groups.find((group) => group.items.some((item) => item.view === activeView))?.key,
  );
  return (
    <List header="系统设置">
      {groups.map(({ key, label, items }) => {
        const expanded = key === expandedGroup;
        const panel = `${key}-mobile-panel`;
        return (
          <Fragment key={key}>
            <List.Item>
              <MobileButton
                aria-controls={panel}
                aria-expanded={expanded}
                block
                className="ant-mobile-settings-group"
                fill="none"
                onClick={() => setExpandedGroup(expanded ? undefined : key)}
              >
                {label}
                <DownOutlined aria-hidden />
              </MobileButton>
            </List.Item>
            <div id={panel} hidden={!expanded}>
              {items.map(({ view, label, icon }) => (
                <List.Item key={view}>
                  <MobileButton
                    aria-current={activeView === view ? "page" : undefined}
                    block
                    className="ant-mobile-settings-entry"
                    fill="none"
                    onClick={() => onNavigate(view)}
                  >
                    {settingsIcon[icon]}
                    {label}
                  </MobileButton>
                </List.Item>
              ))}
            </div>
          </Fragment>
        );
      })}
    </List>
  );
}

function MenuItem({
  icon,
  label,
  view,
  onNavigate,
}: {
  icon: ReactNode;
  label: string;
  view: WorkspaceView;
  onNavigate: (view: WorkspaceView) => void;
}) {
  return (
    <List.Item arrow prefix={icon} onClick={() => onNavigate(view)}>
      {label}
    </List.Item>
  );
}

function mobileTabTitle(label: string, active: boolean) {
  return (
    <span aria-label={label} aria-selected={active} role="tab">
      {label}
    </span>
  );
}

function mobileKey(view: WorkspaceView) {
  if (view === "dashboard") return "dashboard";
  if (view === "cages") return "cages";
  if (isAnimalManagementView(view)) return "animal";
  return "none";
}

function isAnimalManagementView(view: WorkspaceView) {
  return view.startsWith("animal-inspection-");
}

function mobileTabDestination(key: string): WorkspaceView | null {
  const destinations: Record<string, WorkspaceView> = {
    dashboard: "dashboard",
    cages: "cages",
    animal: "animal-inspection-entry",
  };
  return destinations[key] ?? null;
}
