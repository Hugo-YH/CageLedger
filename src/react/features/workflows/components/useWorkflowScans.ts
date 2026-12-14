import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useContext } from "react";

import { queryKeys } from "../../../api/queryKeys";
import {
  deleteWorkflowAttachment,
  uploadWorkflowAttachment,
  useWorkflowRegistrationAttachments,
  type BillingWorkflow,
  type BillingWorkflowAttachment,
  type WorkflowScanList,
  type WorkflowScanSource,
} from "../../../api/workflows";
import { useAsyncFormAction } from "../../../hooks/useAsyncFormAction";
import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { DialogActivityContext } from "../../../state/dialogActivity";
import { scanFileName, type WorkflowScanUploadProps } from "./workflowScan";

type Kind = BillingWorkflowAttachment["kind"];
type Change = { remove: BillingWorkflowAttachment } | { kind: Kind; source: WorkflowScanSource };
type Options = {
  runOperation?: (action: () => Promise<void>) => Promise<void>;
  onUploaded?: (kind: Kind) => void;
  forms?: () => { amount?: number }[] | undefined;
  keepFileName?: boolean;
};

export function useWorkflowScans(target: BillingWorkflow, options: Options = {}) {
  const client = useQueryClient();
  const feedback = useOperationFeedback();
  const active = useContext(DialogActivityContext);
  const query = useWorkflowRegistrationAttachments(target.id, active);
  const items = query.data?.items ?? target.attachments ?? [];
  const status = query.data?.workflowStatus ?? target.workflowStatus;
  const readOnly = target.workflowStatus === "statement_locked" || status === "statement_locked";
  const operation = useAsyncFormAction("扫描件操作失败，请重试");
  const key = queryKeys.workflowRegistrationAttachments(target.id);
  const write = useMutation({
    mutationFn: async (change: Change) => {
      if ("remove" in change) {
        await deleteWorkflowAttachment(target.id, change.remove.id);
        return;
      }
      const { kind, source } = change;
      const saved = options.keepFileName
        ? await uploadWorkflowAttachment(target.id, kind, source)
        : await uploadWorkflowAttachment(
            target.id,
            kind,
            source,
            scanFileName(target, kind, source, options.forms?.()),
          );
      if (!saved) throw new Error("未收到上传结果，请刷新核对附件。");
      return saved;
    },
    onSuccess: async (saved, change) => {
      // A list request started before the write must not reintroduce a deleted file.
      await client.cancelQueries({ queryKey: key });
      client.setQueryData<WorkflowScanList>(key, (current) => {
        const id = "remove" in change ? change.remove.id : saved?.id;
        const next = (current?.items ?? items).filter((item) => item.id !== id);
        if (saved) next.push(saved);
        return { workflowStatus: current?.workflowStatus ?? status, items: next };
      });
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: queryKeys.workflowDetail(target.id) });
      void client.invalidateQueries({
        queryKey: queryKeys.workflowsRoot,
        predicate: (q) => typeof q.queryKey[1] === "object",
      });
    },
  });
  const run = options.runOperation ?? ((action: () => Promise<void>) => action());

  function field(kind: Kind, label: string, disabled = false): WorkflowScanUploadProps {
    const attachments = items.filter((item) => item.kind === kind);
    return {
      attachments,
      label,
      readOnly,
      requireReplacement:
        status === "statement_archived" &&
        target.sourceType === "pi_merged_technical_service" &&
        kind === "settlement" &&
        attachments.length === 1,
      disabled: disabled || operation.pending || query.isLoading,
      pending:
        operation.pending &&
        write.variables !== undefined &&
        "kind" in write.variables &&
        write.variables.kind === kind,
      uploadError: operation.error,
      onUpload: async (source) => {
        let result: BillingWorkflowAttachment | undefined;
        if (readOnly) return;
        await run(() =>
          operation.run(
            () => write.mutateAsync({ kind, source }),
            (saved) => {
              if (!saved) return;
              result = saved;
              options.onUploaded?.(kind);
              feedback.success(kind === "settlement" ? "结算单扫描件已上传" : "报销单扫描件已上传", saved.originalName);
            },
          ),
        );
        return result;
      },
      onDelete: async (attachment) => {
        if (readOnly) return;
        await run(() =>
          operation.run(
            () => write.mutateAsync({ remove: attachment }),
            () => {
              feedback.success("扫描件已删除", attachment.originalName);
            },
          ),
        );
      },
    };
  }
  return { field, query, pending: operation.pending, error: operation.error, readOnly };
}
