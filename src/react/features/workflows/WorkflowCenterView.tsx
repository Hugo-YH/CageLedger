import { useState } from "react";

import type { AssistantTarget } from "../../../contracts/assistant";
import type { SessionUser } from "../../api/contracts";
import { ModalPresence } from "../../components/ui/ModalPresence";
import { BillingWorkflowPanel } from "./components/BillingWorkflowPanel";
import { WorkflowDetailModal } from "./components/WorkflowDetailModal";

export function WorkflowCenterView({ user, target }: { user: SessionUser; target?: AssistantTarget }) {
  const [closedTarget, setClosedTarget] = useState<AssistantTarget>();
  const workflowId = target !== closedTarget ? target?.workflowId : undefined;
  return (
    <section className="workspace-view workflow-center-view reimbursement-ledger-view" data-feature="workflow">
      <div className="workspace-body workflow-workspace-body">
        <BillingWorkflowPanel user={user} />
      </div>
      <ModalPresence>
        {workflowId ? (
          <WorkflowDetailModal key={workflowId} workflowId={workflowId} onCancel={() => setClosedTarget(target)} />
        ) : null}
      </ModalPresence>
    </section>
  );
}
