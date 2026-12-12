import { lazy, Suspense, useEffect } from "react";
import { Skeleton } from "antd-mobile";
import { useQueryClient } from "@tanstack/react-query";

import { AppLoadError } from "./components/AppLoadError";
import { useIsMobileLayout } from "./hooks/useIsMobileLayout";
import { useMediaQuery } from "./hooks/useMediaQuery";
import { ApiError } from "./api/client";
import { sessionScope, useSession } from "./api/session";
import { watchSessionChanges } from "./api/sessionNotices";

const LoginView = lazy(() => import("./features/auth/LoginView").then((module) => ({ default: module.LoginView })));
const ProjectHome = lazy(() =>
  import("./features/project-home/ProjectHome").then((module) => ({ default: module.ProjectHome })),
);
const PublicScanView = lazy(() =>
  import("./features/scanner/PublicScanView").then((module) => ({ default: module.PublicScanView })),
);
const ReactWorkspace = lazy(() =>
  import("./features/shell/ReactWorkspace").then((module) => ({ default: module.ReactWorkspace })),
);

function LoadingScreen() {
  const mobile = useIsMobileLayout();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  return (
    <main className="react-boot-screen" aria-busy="true" aria-live="polite">
      <img src="/cageledger-icon.svg" width={54} height={54} alt="" />
      <div>
        <strong>CageLedger</strong>
        <span className="app-visually-hidden">正在加载实验室运营台</span>
        {mobile ? (
          <Skeleton className="react-boot-indicator" animated={!reducedMotion} aria-hidden="true" />
        ) : (
          <div className="react-boot-indicator" aria-hidden="true" />
        )}
      </div>
    </main>
  );
}

export function App() {
  return (
    <Suspense fallback={<LoadingScreen />}>
      {isPublicScanRoute() ? <PublicScanView /> : isProjectHomeRoute() ? <ProjectHome /> : <AuthenticatedApp />}
    </Suspense>
  );
}

function AuthenticatedApp() {
  const queryClient = useQueryClient();
  const session = useSession();

  useEffect(() => watchSessionChanges(queryClient), [queryClient]);

  if (session.isPending) return <LoadingScreen />;
  if (!session.data && session.error && (!(session.error instanceof ApiError) || session.error.status !== 401)) {
    return (
      <AppLoadError
        title="无法连接 CageLedger 服务"
        detail="请检查网络连接后重新加载。若仍无法访问，请联系系统管理员。"
      />
    );
  }
  if (!session.data?.user) return <LoginView />;
  return <ReactWorkspace key={sessionScope(session.data.user)} user={session.data.user} />;
}

function isPublicScanRoute() {
  return /^\/(?:c|scan\/cage-card)\/[^/]+$/.test(window.location.pathname);
}

function isProjectHomeRoute() {
  return window.location.pathname === "/" || window.location.pathname === "/index.html";
}
