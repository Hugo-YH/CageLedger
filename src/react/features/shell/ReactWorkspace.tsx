import { useSaveWorkspaceScroll } from "../../state/workspaceMemory";
import { DesktopNavigation } from "./DesktopNavigation";
import { TableAccount } from "../../components/ui/useListPresentation";
import { WorkspaceMemoryProvider } from "../../state/WorkspaceMemoryProvider";
import { useNavigationGuard } from "../../state/ui";
import {
  AppstoreOutlined,
  AuditOutlined,
  BookOutlined,
  CalculatorOutlined,
  DashboardOutlined,
  MessageOutlined,
  DatabaseOutlined,
  HomeOutlined,
  InfoCircleOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  QrcodeOutlined,
  ReloadOutlined,
  RobotOutlined,
  SettingOutlined,
  ShopOutlined,
  TableOutlined,
  TagsOutlined,
  TeamOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Layout, Menu, Tooltip, Typography, type MenuProps } from "antd";
import {
  lazy,
  memo,
  Suspense,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { SessionUser } from "../../api/contracts";
import type { AssistantRoom, AssistantTarget } from "../../../contracts/assistant";
import { useSystemInfo } from "../../api/administration";
import { useAssistantAccess } from "../../api/assistantSettings";
import { useSystemFeatures } from "../../api/systemFeatures";
import { SystemFeatureVisibilityContext, useViewVisibility } from "../../state/systemFeatureVisibility";
import { PageSkeleton, PageState } from "../../components/WorkspaceUi";
import { useLogout } from "../../api/session";
import { clearUiStorage, persistWorkspaceView } from "../../state/uiStorage";
import { useUiDispatch, useUiState, type WorkspaceView } from "../../state/ui";
import { APP_VERSION } from "../../version";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { WorkspaceErrorBoundary, WorkspaceLoading } from "./WorkspaceErrorBoundary";
import {
  billingSidebarItems,
  technicalServiceSidebarItems,
  settlementSidebarItems,
  isWorkspaceView,
  settingsNavigationGroups,
  type SettingsIcon,
} from "./workspaceNavigation";
import { setDiagnosticPage } from "../../diagnostics/collector";
import { SyringeOutlined } from "../../components/ui/SyringeOutlined";
import { ReleaseAnnouncementGate } from "./ReleaseAnnouncementGate";
import { canOpenWorkspaceView, isViewVisible } from "../../state/workspaceViews";
import { BillingView } from "../billing/BillingView";
import { QuantitySheetView, SettlementCandidateList } from "../billing/billingViews";

const QuarantineView = lazy(() =>
  import("../quarantine/QuarantineView").then((module) => ({ default: module.QuarantineView })),
);
const IntakeView = lazy(() => import("../intake/IntakeView").then((module) => ({ default: module.IntakeView })));
const ReceptionView = lazy(() =>
  import("../reception/ReceptionView").then((module) => ({ default: module.ReceptionView })),
);
const ScannerView = lazy(() => import("../scanner/ScannerView").then((module) => ({ default: module.ScannerView })));
const CagesView = lazy(() => import("../cages/CagesView").then((module) => ({ default: module.CagesView })));
const AssistantDrawer = lazy(() =>
  import("../assistant/AssistantDrawer").then((module) => ({ default: module.AssistantDrawer })),
);
const loadDashboardView = () => import("../dashboard/DashboardView");
const DashboardView = lazy(() => loadDashboardView().then((module) => ({ default: module.DashboardView })));
const MobileNavigation = lazy(() =>
  import("./MobileNavigation").then((module) => ({ default: module.MobileNavigation })),
);
const AnimalManagementView = lazy(() =>
  import("../animal-management/AnimalManagementView").then((module) => ({ default: module.AnimalManagementView })),
);
const TechnicalServiceView = lazy(() =>
  import("../technical-services/TechnicalServiceView").then((module) => ({ default: module.TechnicalServiceView })),
);
const WorkflowCenterView = lazy(() =>
  import("../workflows/WorkflowCenterView").then((module) => ({ default: module.WorkflowCenterView })),
);
const RoomsView = lazy(() => import("../settings/RoomsView").then((module) => ({ default: module.RoomsView })));
const UsersView = lazy(() => import("../settings/UsersView").then((module) => ({ default: module.UsersView })));
const DataView = lazy(() => import("../settings/DataView").then((module) => ({ default: module.DataView })));
const HistoricalLedgerImportView = lazy(() =>
  import("../settings/DataView").then((module) => ({ default: module.HistoricalLedgerImportView })),
);
const PrincipalIdentitiesView = lazy(() =>
  import("../settings/PrincipalIdentitiesView").then((module) => ({ default: module.PrincipalIdentitiesView })),
);
const DataQualityView = lazy(() =>
  import("../settings/DataQualityView").then((module) => ({ default: module.DataQualityView })),
);
const SystemFeaturesView = lazy(() =>
  import("../settings/SystemFeaturesView").then((module) => ({ default: module.SystemFeaturesView })),
);
const AssistantSettingsView = lazy(() =>
  import("../settings/AssistantSettingsView").then((module) => ({ default: module.AssistantSettingsView })),
);
const LogsView = lazy(() => import("../settings/LogsView").then((module) => ({ default: module.LogsView })));
const SystemView = lazy(() => import("../settings/SystemView").then((module) => ({ default: module.SystemView })));
const FeedbackView = lazy(() =>
  import("../feedback/FeedbackView").then((module) => ({ default: module.FeedbackView })),
);
const ResearchersView = lazy(() =>
  import("../researchers/ResearchersView").then((module) => ({ default: module.ResearchersView })),
);

type NavIcon = SettingsIcon | "calculator" | "refresh";

const iconFor: Record<NavIcon, ReactNode> = {
  grid: <AppstoreOutlined />,
  calculator: <CalculatorOutlined />,
  refresh: <ReloadOutlined />,
  book: <BookOutlined />,
  clipboard: <AuditOutlined />,
  building: <ShopOutlined />,
  info: <InfoCircleOutlined />,
  database: <DatabaseOutlined />,
  users: <TeamOutlined />,
  assistant: <RobotOutlined />,
};

function preloadDashboard() {
  void loadDashboardView();
}

export function ReactWorkspace({ user }: { user: SessionUser }) {
  return (
    <WorkspaceMemoryProvider key={user.id}>
      <TableAccount.Provider value={user.id}>
        <WorkspaceFeatures user={user} />
      </TableAccount.Provider>
    </WorkspaceMemoryProvider>
  );
}

function WorkspaceFeatures({ user }: { user: SessionUser }) {
  const features = useSystemFeatures();
  if (!features.data) {
    return features.isError ? (
      <PageState title="系统功能加载失败" retry={() => void features.refetch()} />
    ) : (
      <PageSkeleton label="系统功能" variant="form" />
    );
  }
  return (
    <SystemFeatureVisibilityContext.Provider value={features.data.enabled}>
      <WorkspaceInitialView user={user} />
    </SystemFeatureVisibilityContext.Provider>
  );
}

function WorkspaceInitialView({ user }: { user: SessionUser }) {
  const ui = useUiState();
  const dispatch = useUiDispatch();
  const visible = useViewVisibility();
  const allowed = canOpenWorkspaceView(ui.activeView, user);
  const [ready, setReady] = useState(() => allowed && visible(ui.activeView));
  useEffect(() => {
    if (!allowed || (!ready && !visible(ui.activeView))) {
      persistWorkspaceView("dashboard");
      dispatch({ type: "navigate", view: "dashboard" });
    }
    if (!ready) setReady(true);
  }, [allowed, ready, visible, ui.activeView, dispatch]);
  // Later config refreshes hide entries without unmounting an open form or losing its draft.
  return ready && allowed ? <Workspace user={user} /> : <PageSkeleton label="工作台" variant="form" />;
}

function Workspace({ user }: { user: SessionUser }) {
  const featureVisibility = useContext(SystemFeatureVisibilityContext);
  const { role, billingLockAllowed } = user;
  const visible = useCallback(
    (view: WorkspaceView) =>
      isViewVisible(view, featureVisibility) && canOpenWorkspaceView(view, { role, billingLockAllowed }),
    [featureVisibility, role, billingLockAllowed],
  );
  const ui = useUiState();
  useEffect(() => setDiagnosticPage(ui.activeView), [ui.activeView]);
  const saveScroll = useSaveWorkspaceScroll();
  const dispatch = useUiDispatch();
  const logout = useLogout();
  const navigationGuard = useNavigationGuard();
  const documentNavigationPending = useRef(false);
  const isMobileLayout = useIsMobileLayout();
  const systemInfo = useSystemInfo(!isMobileLayout);
  const assistantAccess = useAssistantAccess(user.id);
  const canUseAssistant = user.active && !assistantAccess.isError && assistantAccess.data?.canUse === true;
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  useLayoutEffect(() => {
    if (!isMobileLayout && mobileNavigationOpen) setMobileNavigationOpen(false);
  }, [isMobileLayout, mobileNavigationOpen]);
  const [assistantTarget, setAssistantTarget] = useState<AssistantTarget>();
  const [assistantRoom, setAssistantRoom] = useState<AssistantRoom>();
  const [lastWorkView, setLastWorkView] = useState<WorkspaceView>(
    ui.activeView === "feedback" ? "dashboard" : ui.activeView,
  );

  const openMenuKeys = useRef<string[]>([]);
  const settingsGroups = useMemo(() => settingsNavigationGroups({ role }), [role]);

  const guardedNavigate = useCallback(
    async (view: WorkspaceView, target?: AssistantTarget) => {
      if (!visible(view)) return false;
      if ((view !== ui.activeView || target) && navigationGuard.current && !(await navigationGuard.current()))
        return false;
      if (view !== ui.activeView || target) setAssistantTarget(target);
      if (view === ui.activeView) {
        setMobileNavigationOpen(false);
        return true;
      }
      saveScroll(ui.activeView);
      if (view !== "feedback") setLastWorkView(view);
      if (view === "dashboard") preloadDashboard();
      persistWorkspaceView(view);
      dispatch({ type: "navigate", view });
      dispatch({ type: "set-settings", expanded: false });
      setMobileNavigationOpen(false);
      return true;
    },
    [visible, ui.activeView, navigationGuard, saveScroll, dispatch],
  );
  const navigate = useCallback((view: WorkspaceView) => void guardedNavigate(view), [guardedNavigate]);
  const canLocate = useCallback(
    (target: AssistantTarget) =>
      isWorkspaceView(target.view) &&
      visible(target.view) &&
      (target.view !== "cages" || !target.roomId || role === "admin" || user.roomIds.includes(target.roomId)),
    [visible, role, user.roomIds],
  );
  const locate = useCallback(
    async (target: AssistantTarget) =>
      canLocate(target) && isWorkspaceView(target.view) && guardedNavigate(target.view, { ...target }),
    [canLocate, guardedNavigate],
  );

  function openProjectHome() {
    void guardedDocumentNavigation(() => window.location.assign("/"));
  }

  function clearLocalCache() {
    void guardedDocumentNavigation(() => {
      clearUiStorage();
      window.location.reload();
    });
  }

  async function guardedDocumentNavigation(action: () => void) {
    if (documentNavigationPending.current) return;
    documentNavigationPending.current = true;
    try {
      if (navigationGuard.current && !(await navigationGuard.current({ documentUnload: true }))) return;
      action();
    } finally {
      documentNavigationPending.current = false;
    }
  }

  async function signOut() {
    if (navigationGuard.current && !(await navigationGuard.current())) return;
    await logout.mutateAsync();
  }

  const items = useMemo<MenuProps["items"]>(
    () =>
      [
        item("project-home", "主页", <HomeOutlined />),
        {
          key: "dashboard",
          icon: <DashboardOutlined />,
          label: <span onPointerEnter={preloadDashboard}>总览</span>,
        },
        {
          key: "intake",
          icon: <TagsOutlined />,
          label: "笼卡管理",
          children: [
            item("intake-entry", "预约消息识别", <TagsOutlined />),
            item("intake-batches", "待接收批次", <BookOutlined />),
            item("cage-card-scanner", "二维码扫描", <QrcodeOutlined />),
          ],
        },
        {
          key: "reception",
          icon: <BookOutlined />,
          label: "接收管理",
          children: [item("reception-list", "接收列表", <BookOutlined />)],
        },
        {
          key: "quarantine",
          icon: <AuditOutlined />,
          label: "检疫管理",
          children: [
            item("quarantine-batches", "检疫批次", <BookOutlined />),
            item("quarantine-parasite", "寄生虫检测", <AuditOutlined />),
            item("quarantine-elisa", "ELISA检测", <AuditOutlined />),
            item("quarantine-pcr", "PCR检测", <AuditOutlined />),
            item("quarantine-reports", "检疫报告", <AuditOutlined />),
          ],
        },
        item("cages", "笼位管理", <AppstoreOutlined />),
        {
          key: "animal",
          icon: <AuditOutlined />,
          label: "动物管理",
          children: [
            item("animal-inspection-entry", "动物巡检", <AuditOutlined />),
            item("animal-inspection-findings", "异常处置", <WarningOutlined />),
            item("animal-inspection-records", "巡检记录", <BookOutlined />),
            item("animal-inspection-standards", "巡检标准", <BookOutlined />),
          ],
        },
        {
          key: "billing",
          icon: <TableOutlined />,
          label: "饲养费管理",
          children: billingSidebarItems().map((entry) =>
            entry.section
              ? { type: "group" as const, key: `billing-section-${entry.section}`, label: entry.section }
              : item(entry.view!, entry.label!, iconFor[entry.icon!], entry.dataUi),
          ),
        },
        {
          key: "technical-services",
          icon: <SyringeOutlined />,
          label: "技术服务费管理",
          children: technicalServiceSidebarItems().map((entry) =>
            item(entry.view!, entry.label!, iconFor[entry.icon!], entry.dataUi),
          ),
        },
        {
          key: "settlement",
          icon: <CalculatorOutlined />,
          label: "结算管理",
          children: settlementSidebarItems(role === "admin" || Boolean(billingLockAllowed)).map((entry) =>
            item(entry.view!, entry.label!, iconFor[entry.icon!], entry.dataUi),
          ),
        },
        item("feedback", "帮助与反馈", <MessageOutlined />),
        {
          key: "settings",
          icon: <SettingOutlined />,
          label: "系统设置",
          children: settingsGroups.map((group) => ({
            key: group.key,
            label: group.label,
            children: group.items.map(({ view, label, icon }) => item(view, label, iconFor[icon])),
          })),
        },
      ].filter((entry) => {
        if (!entry || !("key" in entry)) return true;
        const key = String(entry.key);
        const groups: Record<string, WorkspaceView> = {
          intake: "intake-entry",
          reception: "reception-list",
          quarantine: "quarantine-batches",
          cages: "cages",
          animal: "animal-inspection-entry",
          billing: "billing-quantity-entry",
          "technical-services": "technical-service-entry",
          settlement: "billing-settlement",
        };
        return !groups[key] || visible(groups[key]);
      }),
    [visible, role, billingLockAllowed, settingsGroups],
  );

  function choosePage(key: string) {
    if (key === "project-home") openProjectHome();
    else if (isWorkspaceView(key)) navigate(key);
  }

  return (
    <Layout className={`ant-shell ${ui.sidebarCollapsed ? "ant-shell-collapsed" : ""}`} data-ui="app-shell" hasSider>
      <Layout.Sider
        aria-label="主导航"
        breakpoint="lg"
        className="ant-sidebar"
        data-ui="sidebar"
        collapsed={ui.sidebarCollapsed}
        collapsedWidth={64}
        theme="dark"
        trigger={null}
        width={248}
      >
        <div className="ant-brand">
          <img alt="" src="/cageledger-icon.svg" />
          <div className="ant-brand-copy">
            <strong>CageLedger</strong>
            <span>实验动物笼位管理与计费系统</span>
          </div>
          <Tooltip title={ui.sidebarCollapsed ? "展开导航栏" : "隐藏导航栏"}>
            <Button
              aria-label={ui.sidebarCollapsed ? "展开导航栏" : "隐藏导航栏"}
              className="ant-sidebar-collapse"
              icon={ui.sidebarCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              type="text"
              onClick={() => dispatch({ type: "toggle-sidebar" })}
            />
          </Tooltip>
        </div>
        <Menu
          className="ant-main-menu"
          inlineCollapsed={ui.sidebarCollapsed}
          items={items}
          onOpenChange={(keys) => {
            // Fetch only code for an explicitly opened, permitted group. Keep
            // data reads behind the navigation guard and the actual view.
            const added = keys.find((key) => !openMenuKeys.current.includes(key));
            openMenuKeys.current = keys;
            if (added === "billing" && visible("billing-quantity-saved")) void QuantitySheetView.preload();
            if (added === "settlement" && visible("billing-settlement")) void SettlementCandidateList.preload();
          }}
          mode="inline"
          selectedKeys={[ui.activeView]}
          theme="dark"
          onClick={({ key }) => choosePage(key)}
        />
        <div className="ant-sidebar-account">
          <Typography.Text type="secondary">当前账号</Typography.Text>
          <Typography.Text strong>{user.displayName}</Typography.Text>
          <Typography.Text type="secondary">
            {user.role === "admin" ? "管理员 · 全部饲养间" : `房间管理员 · ${user.roomIds.length} 个饲养间`}
          </Typography.Text>
          <div className="ant-sidebar-account-actions">
            <Button
              aria-label="刷新页面"
              title="刷新页面"
              block
              icon={<ReloadOutlined aria-hidden="true" />}
              onClick={clearLocalCache}
            >
              {ui.sidebarCollapsed ? null : "刷新"}
            </Button>
            <Button
              aria-label="退出登录"
              title="退出登录"
              block
              danger
              icon={<LogoutOutlined aria-hidden="true" />}
              loading={logout.isPending}
              onClick={() => void signOut()}
            >
              {ui.sidebarCollapsed ? null : "退出"}
            </Button>
          </div>
        </div>
      </Layout.Sider>
      <Layout className="ant-workspace-layout">
        <Layout.Content className="workspace ant-workspace" data-ui="workspace">
          {!isMobileLayout && <DesktopNavigation items={items} visible={visible} onNavigate={choosePage} />}
          <ActiveWorkspaceView
            view={ui.activeView}
            user={user}
            navigate={navigate}
            feedbackPage={lastWorkView}
            assistantTarget={assistantTarget}
            onRoomChange={setAssistantRoom}
          />
          {isMobileLayout ? null : (
            <footer className="workspace-footer ant-workspace-footer">
              <span>
                CageLedger {APP_VERSION}
                {systemInfo.data?.build ? `（Build ${systemInfo.data.build}）` : ""}
              </span>
              <span>中山大学中山眼科中心 · 实验动物中心</span>
            </footer>
          )}
        </Layout.Content>
      </Layout>
      {isMobileLayout ? (
        <Suspense fallback={<div className="ant-mobile-tabbar ant-mobile-tabbar-pending" aria-hidden="true" />}>
          <MobileNavigation
            activeView={ui.activeView}
            open={mobileNavigationOpen}
            settingsGroups={settingsGroups}
            user={user}
            onClose={() => setMobileNavigationOpen(false)}
            onNavigate={navigate}
            onOpen={() => setMobileNavigationOpen(true)}
            onOpenProjectHome={openProjectHome}
            onRefresh={clearLocalCache}
            onSignOut={() => void signOut()}
          />
        </Suspense>
      ) : null}
      {canUseAssistant ? (
        <Suspense fallback={null}>
          <AssistantDrawer
            key={`${user.id}:${assistantAccess.data?.dataScope}`}
            mobile={isMobileLayout}
            canLocate={canLocate}
            room={ui.activeView === "cages" ? assistantRoom : undefined}
            locate={locate}
          />
        </Suspense>
      ) : null}
      <ReleaseAnnouncementGate key={user.id} actorId={user.id} />
    </Layout>
  );
}

// Keep navigation chrome updates outside the live business tree without remounting its drafts.
const ActiveWorkspaceView = memo(function ActiveWorkspaceView({
  view,
  user,
  navigate,
  feedbackPage,
  assistantTarget,
  onRoomChange,
}: {
  view: WorkspaceView;
  user: SessionUser;
  navigate: (view: WorkspaceView) => void;
  feedbackPage: WorkspaceView;
  assistantTarget?: AssistantTarget;
  onRoomChange: (room?: AssistantRoom) => void;
}) {
  // A suspended destination hides the previous page without unmounting it.
  // End the settlement selection lifetime on navigation, even for a quick return.
  // List preferences live above this boundary in WorkspaceMemoryProvider.
  const settlementKey = view === "billing-settlement" || view === "technical-service-settlement" ? view : undefined;
  return (
    <WorkspaceErrorBoundary resetKey={view}>
      <Suspense key={settlementKey} fallback={<WorkspaceLoading view={view} />}>
        {renderActiveView(view, user, navigate, feedbackPage, onRoomChange, assistantTarget)}
      </Suspense>
    </WorkspaceErrorBoundary>
  );
});

function item(key: string, label: string, icon: ReactNode, dataUi?: string): NonNullable<MenuProps["items"]>[number] {
  return { key, label: dataUi ? <span data-ui={dataUi}>{label}</span> : label, icon };
}

function renderActiveView(
  view: WorkspaceView,
  user: SessionUser,
  navigate: (view: WorkspaceView) => void,
  feedbackPage: WorkspaceView,
  onRoomChange: (room?: AssistantRoom) => void,
  assistantTarget?: AssistantTarget,
) {
  if (
    view === "quarantine-batches" ||
    view === "quarantine-parasite" ||
    view === "quarantine-elisa" ||
    view === "quarantine-pcr" ||
    view === "quarantine-reports"
  )
    return <QuarantineView key={view} mode={view} />;
  if (view === "intake-entry") return <IntakeView mode="entry" user={user} navigate={navigate} />;
  if (view === "intake-batches") return <IntakeView mode="batches" user={user} navigate={navigate} />;
  if (view === "reception-list") return <ReceptionView />;
  if (view === "cage-card-scanner") return <ScannerView navigate={navigate} />;
  if (view === "cages") return <CagesView target={assistantTarget} onRoomChange={onRoomChange} />;
  if (view === "animal-inspection-entry") return <AnimalManagementView mode="entry" user={user} navigate={navigate} />;
  if (view === "animal-inspection-findings")
    return <AnimalManagementView mode="findings" user={user} navigate={navigate} />;
  if (view === "animal-inspection-records")
    return <AnimalManagementView mode="records" user={user} navigate={navigate} />;
  if (view === "animal-inspection-standards")
    return <AnimalManagementView mode="standards" user={user} navigate={navigate} />;
  if (view === "technical-service-entry")
    return (
      <TechnicalServiceView
        mode="entry"
        navigate={navigate}
        canExport={user.role === "admin" || Boolean(user.billingLockAllowed)}
      />
    );
  if (view === "technical-service-saved")
    return (
      <TechnicalServiceView
        mode="saved"
        navigate={navigate}
        canExport={user.role === "admin" || Boolean(user.billingLockAllowed)}
      />
    );
  if (view === "technical-service-settlement") return <BillingView mode="settlement" user={user} navigate={navigate} />;
  if (view === "billing-cage-map") return <BillingView mode="cage-map" user={user} navigate={navigate} />;
  if (view === "billing-quantity-entry") return <BillingView mode="quantity-entry" user={user} navigate={navigate} />;
  if (view === "billing-husbandry") return <BillingView mode="husbandry" user={user} navigate={navigate} />;
  if (view === "billing-quantity-saved")
    return <BillingView mode="quantity-saved" user={user} navigate={navigate} target={assistantTarget} />;
  if (view === "billing-settlement") return <BillingView mode="settlement" user={user} navigate={navigate} />;
  if (view === "billing-monthly-summary" && (user.role === "admin" || user.billingLockAllowed))
    return <BillingView mode="monthly-summary" user={user} navigate={navigate} />;
  if (view === "workflow-center") return <WorkflowCenterView user={user} target={assistantTarget} />;
  if (view === "feedback") return <FeedbackView user={user} page={feedbackPage} />;
  if (view === "researchers") return <ResearchersView user={user} />;
  if (view === "principal-identities") return <PrincipalIdentitiesView user={user} />;
  if (view === "rooms") return <RoomsView user={user} />;
  if (view === "users") return <UsersView currentUser={user} />;
  if (view === "data") return <DataView user={user} />;
  if (view === "historical-ledger-import") return <HistoricalLedgerImportView />;
  if (view === "data-quality" && user.role === "admin") return <DataQualityView />;
  if (view === "system-features" && user.role === "admin") return <SystemFeaturesView />;
  if (view === "assistant-settings") return <AssistantSettingsView />;
  if (view === "logs") return <LogsView />;
  if (view === "system") return <SystemView user={user} navigate={navigate} />;
  return <DashboardView navigate={navigate} />;
}
