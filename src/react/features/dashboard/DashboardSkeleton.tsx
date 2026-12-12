import { Card, Skeleton } from "antd";
import { Card as MobileCard, Skeleton as MobileSkeleton } from "antd-mobile";

import { CommandBar } from "../../components/ui";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useMediaQuery } from "../../hooks/useMediaQuery";

export function DashboardSkeleton() {
  const mobile = useIsMobileLayout();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  return (
    <section
      aria-busy="true"
      aria-label="运营总览正在加载"
      className="workspace-view dashboard-view ant-dashboard-view"
      data-feature="dashboard"
      data-ui="page-skeleton"
      role="status"
    >
      <span className="app-visually-hidden">运营总览正在加载</span>
      <div aria-hidden="true">
        <CommandBar
          title={<Skeleton.Input active size="large" style={{ width: "min(360px, 100%)" }} />}
          context={<Skeleton.Button active size="small" />}
          actions={mobile ? undefined : <Skeleton.Input active size="medium" style={{ width: 176 }} />}
        />
      </div>
      <div aria-hidden="true" className="workspace-body dashboard-workspace-body ant-dashboard-body">
        {mobile ? (
          <>
            <MobileSkeleton
              animated={!reducedMotion}
              style={{ "--width": "100%", "--height": "var(--cl-action-height-mobile)" }}
            />
            {[3, 5, 3].map((lines, index) => (
              <MobileCard key={index}>
                <MobileSkeleton.Title animated={!reducedMotion} />
                <MobileSkeleton.Paragraph animated={!reducedMotion} lineCount={lines} />
              </MobileCard>
            ))}
          </>
        ) : (
          <>
            <Card
              className="ant-dashboard-section"
              classNames={{ body: "dashboard-shortcuts" }}
              size="small"
              title={<Skeleton.Input active size="small" style={{ width: 72 }} />}
              extra={<Skeleton.Input active size="small" style={{ width: 132 }} />}
            >
              {Array.from({ length: 3 }, (_, index) => (
                <div key={index} className="ant-dashboard-task dashboard-skeleton-task">
                  <Skeleton active paragraph={{ rows: 2, width: ["72%", "48%"] }} title={false} />
                </div>
              ))}
            </Card>
            <div className="dashboard-intake-grid">
              <DashboardSkeletonCard />
              <DashboardSkeletonCard />
            </div>
            <DashboardSkeletonCard />
            <DashboardSkeletonCard />
          </>
        )}
      </div>
    </section>
  );
}

function DashboardSkeletonCard() {
  return (
    <Card
      className="ant-dashboard-section"
      classNames={{ body: "dashboard-skeleton-card" }}
      size="small"
      title={<Skeleton.Input active size="small" style={{ width: 96 }} />}
    >
      <Skeleton active paragraph={{ rows: 6, width: "100%" }} title={false} />
    </Card>
  );
}
