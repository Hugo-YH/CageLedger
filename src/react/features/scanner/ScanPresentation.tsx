import type { ReactNode } from "react";
import { Result, Skeleton } from "antd";
import { ErrorBlock, List, Skeleton as MobileSkeleton } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useMediaQuery } from "../../hooks/useMediaQuery";

export function ScanLoading({ rows, className }: { rows: number; className: string }) {
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const mobile = useIsMobileLayout();
  return (
    <div aria-busy="true" aria-label="笼卡信息正在加载" className={className} role="status">
      <span className="app-visually-hidden">笼卡信息正在加载</span>
      {mobile ? (
        <>
          <MobileSkeleton.Title animated={!reducedMotion} />
          <MobileSkeleton.Paragraph animated={!reducedMotion} lineCount={rows} />
        </>
      ) : (
        <Skeleton active={!reducedMotion} paragraph={{ rows }} title={{ width: rows === 3 ? "36%" : "42%" }} />
      )}
    </div>
  );
}

export function ScanIssue({
  title,
  description,
  missing = false,
  retry,
}: {
  title: ReactNode;
  description: ReactNode;
  missing?: boolean;
  retry: ReactNode;
}) {
  const mobile = useIsMobileLayout();
  if (mobile)
    return (
      <ErrorBlock status={missing ? "empty" : "default"} title={title} description={description}>
        {retry}
      </ErrorBlock>
    );
  return <Result status={missing ? "warning" : "error"} title={title} subTitle={description} extra={retry} />;
}

export function MobileCardDetails({ rows }: { rows: ReadonlyArray<readonly [string, unknown]> }) {
  return (
    <List className="scanner-mobile-details" aria-label="笼卡详情">
      {rows.map(([label, value]) => (
        <List.Item key={label} title={label}>
          {value === "" || value == null ? "-" : String(value)}
        </List.Item>
      ))}
    </List>
  );
}
