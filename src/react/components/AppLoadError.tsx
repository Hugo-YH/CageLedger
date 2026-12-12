import { Result } from "antd";
import { createErrorBlock } from "antd-mobile";

import { useIsMobileLayout } from "../hooks/useIsMobileLayout";
import { ActionIcon } from "./ui/ActionIcon";
import { ResponsiveButton as Button } from "./ui/ResponsiveButton";

// Recovery must work even if the next page chunk cannot be downloaded.
const MobileLoadError = createErrorBlock({ disconnected: <img src="/cageledger-icon.svg" alt="" /> });

export function AppLoadError({ title, detail }: { title: string; detail: string }) {
  const mobile = useIsMobileLayout();
  const retry = (
    <Button icon={<ActionIcon name="refresh" />} type="primary" onClick={() => window.location.reload()}>
      重新加载
    </Button>
  );
  return (
    <main className={mobile ? "react-load-error is-mobile" : "react-load-error"} role="alert">
      {mobile ? (
        <MobileLoadError status="disconnected" title={title} description={detail}>
          {retry}
        </MobileLoadError>
      ) : (
        <Result status="error" title={title} subTitle={detail} extra={retry} />
      )}
    </main>
  );
}
