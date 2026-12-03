import { MessageOutlined } from "@ant-design/icons";
import { Button, type GetRef } from "antd";
import { useRef, useState } from "react";

import { useSystemInfo } from "../../api/administration";
import { ModalPresence } from "../../components/ui/ModalPresence";
import { FeedbackCreateDrawer } from "../feedback/FeedbackCreateDrawer";

export function AssistantFeedback({ requestId }: { requestId?: string }) {
  const [draft, setDraft] = useState<number | null>(null);
  const nextDraft = useRef(0);
  const trigger = useRef<GetRef<typeof Button>>(null);
  const close = () => setDraft(null);
  return (
    <>
      <Button
        ref={trigger}
        type="text"
        icon={<MessageOutlined aria-hidden />}
        className="assistant-feedback"
        onClick={() => setDraft(++nextDraft.current)}
      >
        反馈此回答
      </Button>
      <ModalPresence>
        {draft === null ? null : (
          <AssistantFeedbackDraft
            key={draft}
            close={close}
            requestId={requestId}
            onDismissed={() => trigger.current?.focus({ preventScroll: true })}
          />
        )}
      </ModalPresence>
    </>
  );
}

function AssistantFeedbackDraft({
  close,
  requestId,
  onDismissed,
}: {
  close: () => void;
  requestId?: string;
  onDismissed: () => void;
}) {
  const system = useSystemInfo();
  return (
    <FeedbackCreateDrawer
      build={system.data?.build || ""}
      open
      page="assistant"
      assistantRequestId={requestId}
      initialModule="CageLedger 助手"
      defaultIncludeDiagnostics={false}
      submissionNotice="反馈将在「帮助与反馈」留档，配置 Gitea 后会同步至项目工单。请填写可共享的问题描述。"
      onClose={close}
      onDismissed={onDismissed}
      onCreated={close}
    />
  );
}
