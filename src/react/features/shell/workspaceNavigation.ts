import type { WorkspaceView } from "../../state/ui";
import type { SessionUser } from "../../../contracts/session";
import { canOpenWorkspaceView } from "../../state/workspaceViews";
export { isWorkspaceView } from "../../state/workspaceViews";

export type SettingsIcon = "users" | "building" | "database" | "clipboard" | "grid" | "assistant" | "book" | "info";

type SettingsNavigationItem = {
  view: WorkspaceView;
  label: string;
  icon: SettingsIcon;
};

export type SettingsNavigationGroup = {
  key: string;
  label: string;
  items: SettingsNavigationItem[];
};

export const SETTINGS_NAVIGATION_GROUPS: SettingsNavigationGroup[] = [
  {
    key: "settings-basics",
    label: "基础资料",
    items: [
      { view: "data", label: "IACUC 项目信息", icon: "database" },
      { view: "rooms", label: "房间管理", icon: "building" },
    ],
  },
  {
    key: "settings-people",
    label: "人员与账号",
    items: [
      { view: "principal-identities", label: "项目负责人管理", icon: "users" },
      { view: "researchers", label: "实验人员目录", icon: "users" },
      { view: "users", label: "工作人员管理", icon: "users" },
    ],
  },
  {
    key: "settings-features",
    label: "功能配置",
    items: [
      { view: "system-features", label: "业务入口设置", icon: "grid" },
      { view: "assistant-settings", label: "AI 助手设置", icon: "assistant" },
    ],
  },
  {
    key: "settings-data",
    label: "数据维护",
    items: [
      { view: "historical-ledger-import", label: "历史台账导入", icon: "database" },
      { view: "data-quality", label: "数据核查", icon: "clipboard" },
    ],
  },
  {
    key: "settings-system",
    label: "系统与日志",
    items: [
      { view: "logs", label: "操作日志", icon: "book" },
      { view: "system", label: "关于系统", icon: "info" },
    ],
  },
];

export function settingsNavigationGroups(user: Pick<SessionUser, "role">): SettingsNavigationGroup[] {
  return SETTINGS_NAVIGATION_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter(({ view }) => canOpenWorkspaceView(view, user)),
  })).filter((group) => group.items.length > 0);
}

export type BillingSidebarItem = {
  section?: string;
  view?: WorkspaceView;
  label?: string;
  description?: string;
  icon?: "grid" | "calculator" | "book" | "refresh";
  dataUi?: string;
};

export function billingSidebarItems(): BillingSidebarItem[] {
  return [
    {
      view: "billing-quantity-entry",
      label: "录入数量统计表",
      description: "按伦理号和房间录入月度变化",
      icon: "calculator",
      dataUi: "nav-billing-quantity-entry",
    },
    {
      view: "billing-quantity-saved",
      label: "已保存数量统计表",
      description: "检索、预览和维护历史统计表",
      icon: "book",
      dataUi: "nav-billing-quantity-saved",
    },
    {
      view: "billing-husbandry",
      label: "饲养运行数据",
      description: "按设施和房间查看项目负责人及各伦理的用笼趋势和占比",
      icon: "grid",
      dataUi: "nav-billing-husbandry",
    },
  ];
}

export function settlementSidebarItems(canExportMonthlySummary: boolean): BillingSidebarItem[] {
  const items: BillingSidebarItem[] = [
    {
      view: "billing-settlement",
      label: "结算列表",
      description: "自动合并负责人名下伦理并出单",
      icon: "calculator",
      dataUi: "nav-billing-settlement",
    },
    {
      view: "workflow-center",
      label: "单据跟踪",
      description: "跟踪结算流程、报销和累计未缴",
      icon: "refresh",
      dataUi: "nav-workflow-center",
    },
  ];
  if (canExportMonthlySummary) {
    items.push({
      view: "billing-monthly-summary",
      label: "汇总导出",
      description: "导出 IACUC 和设施维度的月度 Excel",
      icon: "book",
      dataUi: "nav-billing-monthly-summary",
    });
  }
  return items;
}

export function technicalServiceSidebarItems(): BillingSidebarItem[] {
  return [
    {
      view: "technical-service-entry",
      label: "录入技术服务明细",
      icon: "calculator",
      dataUi: "nav-technical-service-entry",
    },
    {
      view: "technical-service-saved",
      label: "已保存技术服务明细",
      icon: "book",
      dataUi: "nav-technical-service-saved",
    },
  ];
}
