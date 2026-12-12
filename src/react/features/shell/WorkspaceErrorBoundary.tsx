import { ActionIcon } from "../../components/ui/ActionIcon";
import { Component, type ReactNode } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";

import { clearUiStorage } from "../../state/uiStorage";
import { claimChunkRecovery, clearChunkRecovery } from "../../state/chunkRecovery";
import type { WorkspaceView } from "../../state/ui";
import { PageSkeleton } from "../../components/PageSkeleton";
import { recordDiagnosticError } from "../../diagnostics/collector";

const loadingVariants: Partial<Record<WorkspaceView, "table" | "form">> = {
  "intake-entry": "form",
  "intake-batches": "table",
  "reception-list": "table",
  "quarantine-batches": "table",
  "quarantine-parasite": "table",
  "quarantine-elisa": "table",
  "quarantine-pcr": "table",
  "quarantine-reports": "table",
  "animal-inspection-entry": "form",
  "animal-inspection-findings": "table",
  "animal-inspection-records": "table",
  "technical-service-entry": "form",
  "technical-service-saved": "table",
  "workflow-center": "table",
};

export function WorkspaceLoading({ view }: { view: WorkspaceView }) {
  return (
    <section className="workspace-view">
      <PageSkeleton label="业务工作区" variant={loadingVariants[view]} />
    </section>
  );
}

export class WorkspaceErrorBoundary extends Component<
  { children: ReactNode; resetKey: WorkspaceView },
  { error: Error | null }
> {
  state = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    recordDiagnosticError(error, "react");
    if (claimChunkRecovery(error)) window.location.reload();
  }

  componentDidUpdate(previousProps: Readonly<{ children: ReactNode; resetKey: WorkspaceView }>) {
    if (previousProps.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <section className="workspace-view">
        <div className="empty-state" role="alert">
          <strong>当前工作区未能加载</strong>
          <span>页面资源可能刚完成更新，请重新加载后继续操作。</span>
          <div className="action-row">
            <Button icon={<ActionIcon name="refresh" />} onClick={() => window.location.reload()}>
              重新加载
            </Button>
            <Button
              icon={<ActionIcon name="back" />}
              type="primary"
              onClick={() => {
                clearUiStorage();
                clearChunkRecovery();
                window.location.assign("/");
              }}
            >
              返回首页
            </Button>
          </div>
        </div>
      </section>
    );
  }
}
