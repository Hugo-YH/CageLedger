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
  RightOutlined,
  RobotOutlined,
  ShopOutlined,
  TableOutlined,
  TeamOutlined,
  UnorderedListOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { Button as MobileButton, List, Popup, SafeArea, TabBar, type ButtonRef } from "antd-mobile";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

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
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { registerMobileOverlay } from "../../components/ui/mobileOverlayHistory";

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

const MOBILE_TABS = [
  { key: "dashboard", label: "总览", view: "dashboard", icon: <DashboardOutlined aria-hidden /> },
  { key: "cages", label: "笼位", view: "cages", icon: <AppstoreOutlined aria-hidden /> },
  { key: "animal", label: "动物", view: "animal-inspection-entry", icon: <AuditOutlined aria-hidden /> },
  { key: "more", label: "更多", view: null, icon: <AppstoreOutlined aria-hidden /> },
] as const;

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
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const visible = useViewVisibility();
  const activeKey = mobileKey(activeView);
  const tabs = MOBILE_TABS.filter(({ view }) => view === null || visible(view));
  const [focusedTab, setFocusedTab] = useState<string>();
  const tabStop = [focusedTab, activeKey].find((candidate) => tabs.some(({ key }) => key === candidate)) ?? "more";
  const sheetId = useId();
  const moreButton = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const focusedSheet = useRef(false);
  const closeSheet = useRef(onClose);
  useLayoutEffect(() => {
    closeSheet.current = onClose;
  }, [onClose]);

  const focusCloseButton = useCallback(
    (button: ButtonRef | null) => {
      if (!open || !button?.nativeElement || focusedSheet.current) return;
      focusedSheet.current = true;
      button.nativeElement.focus({ preventScroll: true });
    },
    [open],
  );

  useLayoutEffect(() => {
    if (open || !focusedSheet.current) return;
    focusedSheet.current = false;
    moreButton.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const layer = registerMobileOverlay(() => closeSheet.current());
    const handleSheetKeyboard = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !layer.top()) return;
      if (event.key === "Tab" && sheet.current?.contains(document.activeElement)) {
        wrapSheetFocus(event, sheet.current);
        return;
      }
      if (event.key !== "Escape") return;
      const activeDialog = document.activeElement?.closest('[role="dialog"]');
      if (activeDialog && activeDialog !== sheet.current) return;
      event.preventDefault();
      closeSheet.current();
    };
    window.addEventListener("keydown", handleSheetKeyboard);
    return () => {
      layer.dispose();
      window.removeEventListener("keydown", handleSheetKeyboard);
    };
  }, [open]);

  return (
    <>
      <div
        className="ant-mobile-tabbar"
        aria-label="移动端主导航"
        data-ui="mobile-navigation"
        role="tablist"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocusedTab(undefined);
        }}
      >
        <TabBar
          activeKey={activeKey}
          onChange={(key) => {
            const destination = tabs.find((tab) => tab.key === key)?.view;
            if (destination) {
              onNavigate(destination);
              return;
            }
            onOpen();
          }}
        >
          {tabs.map(({ key, label, icon }) => (
            <TabBar.Item
              icon={icon}
              key={key}
              title={
                <button
                  aria-controls={key === "more" && open ? sheetId : undefined}
                  aria-expanded={key === "more" ? open : undefined}
                  aria-haspopup={key === "more" ? "dialog" : undefined}
                  aria-selected={activeKey === key}
                  className="ant-mobile-tab-control"
                  onFocus={() => setFocusedTab(key)}
                  onKeyDown={moveTabFocus}
                  ref={key === "more" ? moreButton : undefined}
                  role="tab"
                  tabIndex={key === tabStop ? 0 : -1}
                  type="button"
                >
                  {label}
                </button>
              }
            />
          ))}
        </TabBar>
        <SafeArea position="bottom" />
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
        <div
          aria-label="全部功能"
          aria-modal={open}
          className="ant-mobile-navigation-sheet"
          data-ui="mobile-navigation-sheet"
          id={sheetId}
          inert={!open}
          ref={sheet}
          role="dialog"
        >
          <div className="ant-mobile-sheet-head">
            <div>
              <strong>全部功能</strong>
              <span className="ant-mobile-sheet-subtitle">按业务分组快速切换</span>
            </div>
            <MobileButton fill="none" onClick={onClose} ref={focusCloseButton} size="mini">
              关闭
            </MobileButton>
          </div>
          <div className="ant-mobile-sheet-scroll">
            <List header="项目门户">
              <SheetLink icon={<HomeOutlined />} label="主页" onClick={onOpenProjectHome} />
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
  return <SheetLink icon={icon} label={label} onClick={() => onNavigate(view)} />;
}

function SheetLink({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <List.Item className="ant-mobile-sheet-link-row">
      <MobileButton block className="ant-mobile-sheet-link" fill="none" onClick={onClick}>
        <span aria-hidden="true">{icon}</span>
        <span className="ant-mobile-sheet-link-label">{label}</span>
        <RightOutlined aria-hidden />
      </MobileButton>
    </List.Item>
  );
}

function moveTabFocus(event: ReactKeyboardEvent<HTMLButtonElement>) {
  const tabList = event.currentTarget.closest('[role="tablist"]');
  if (!tabList) return;
  const tabs = Array.from(tabList.querySelectorAll<HTMLButtonElement>('button[role="tab"]'));
  const index = tabs.indexOf(event.currentTarget);
  if (index < 0) return;
  const nextByKey: Record<string, number> = {
    ArrowLeft: (index - 1 + tabs.length) % tabs.length,
    ArrowRight: (index + 1) % tabs.length,
    Home: 0,
    End: tabs.length - 1,
  };
  const next = tabs[nextByKey[event.key]];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

function wrapSheetFocus(event: KeyboardEvent, sheet: HTMLDivElement) {
  const buttons = Array.from(sheet.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")).filter(
    (button) => !button.closest("[hidden]"),
  );
  const first = buttons.at(0);
  const last = buttons.at(-1);
  if (event.target !== (event.shiftKey ? first : last)) return;
  event.preventDefault();
  (event.shiftKey ? last : first)?.focus();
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
