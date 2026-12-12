import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Result } from "antd";
import { lazy, Suspense } from "react";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { PageSkeleton } from "../../components/PageSkeleton";

import type { SessionUser } from "../../api/contracts";
import type { AssistantTarget } from "../../../contracts/assistant";
import type { WorkspaceView } from "../../state/ui";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useViewVisibility } from "../../state/systemFeatureVisibility";

const QuantitySheetView = lazy(() =>
  import("./QuantitySheetView").then((module) => ({ default: module.QuantitySheetView })),
);
const SettlementCandidateList = lazy(() =>
  import("./components/SettlementCandidateList").then((module) => ({ default: module.SettlementCandidateList })),
);
const MonthlyBillingSummary = lazy(() =>
  import("./components/MonthlyBillingSummary").then((module) => ({ default: module.MonthlyBillingSummary })),
);

type BillingMode = "cage-map" | "quantity-entry" | "quantity-saved" | "settlement" | "monthly-summary";

export function BillingView({
  user,
  mode,
  navigate,
  target,
}: {
  user: SessionUser;
  mode: BillingMode;
  target?: AssistantTarget;
  navigate: (view: WorkspaceView) => void;
}) {
  const visible = useViewVisibility();
  const isMobile = useIsMobileLayout();
  const title = billingTitle(mode);
  const navigationAction =
    isMobile && mode !== "quantity-entry" && visible("billing-quantity-entry") ? (
      <Button icon={<ActionIcon name="back" />} onClick={() => navigate("billing-quantity-entry")}>
        返回数量录入
      </Button>
    ) : undefined;
  const body = (
    <div data-feature="billing">
      {mode === "quantity-entry" ? (
        <QuantitySheetView user={user} mode="entry" navigationAction={navigationAction} />
      ) : null}
      {mode === "quantity-saved" ? (
        <QuantitySheetView user={user} mode="saved" navigationAction={navigationAction} target={target} />
      ) : null}
      {mode === "cage-map" ? (
        <section className="panel" aria-label="动态笼位图核算">
          <Result
            status="info"
            title={
              <h1 className="billing-legacy-title">
                <span role="status">动态笼位图核算暂未启用</span>
              </h1>
            }
            subTitle="当前请根据已保存的数量统计表核对饲养费，在结算列表预览或发起结算。"
            extra={[
              visible("billing-quantity-saved") && (
                <Button key="saved" type="primary" onClick={() => navigate("billing-quantity-saved")}>
                  查看已保存数量统计表
                </Button>
              ),
              visible("billing-settlement") && (
                <Button key="settlement" onClick={() => navigate("billing-settlement")}>
                  前往结算列表
                </Button>
              ),
            ]}
          />
        </section>
      ) : null}
      {mode === "settlement" ? (
        <section className="ledger-section" aria-label="结算管理工作区">
          <SettlementCandidateList source="quantity_sheet" user={user} navigationAction={navigationAction} />
        </section>
      ) : null}
      {mode === "monthly-summary" && (user.role === "admin" || user.billingLockAllowed) ? (
        <MonthlyBillingSummary navigationAction={navigationAction} />
      ) : null}
    </div>
  );
  return (
    <section className="workspace-view billing-workspace react-billing-view" data-feature="billing" aria-label={title}>
      <div className="workspace-body billing-workspace-body">
        <Suspense fallback={<PageSkeleton label={title} variant={mode === "quantity-entry" ? "form" : "table"} />}>
          {body}
        </Suspense>
      </div>
    </section>
  );
}

function billingTitle(mode: BillingMode) {
  if (mode === "cage-map") return "动态笼位图结算";
  if (mode === "quantity-entry") return "录入数量统计表";
  if (mode === "quantity-saved") return "已保存数量统计表";
  if (mode === "monthly-summary") return "汇总导出";
  return "结算列表";
}
