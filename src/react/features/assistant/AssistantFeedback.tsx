import { MessageOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { useRef, useState } from "react";

import { useSystemInfo } from "../../api/administration";
import { ModalPresence } from "../../components/ui/ModalPresence";
import { FeedbackCreateDrawer } from "../feedback/FeedbackCreateDrawer";

export function AssistantFeedback() {
  const [draft, setDraft] = useState<number | null>(null);
  const nextDraft = useRef(0);
  const close = () => setDraft(null);
  return (
    <>
      <Button
        type="text"
        icon={<MessageOutlined aria-hidden />}
        style={{ alignSelf: "start" }}
        onClick={() => setDraft(++nextDraft.current)}
      >
        反馈此回答
      </Button>
      <ModalPresence>{draft === null ? null : <AssistantFeedbackDraft key={draft} close={close} />}</ModalPresence>
    </>
  );
}

function AssistantFeedbackDraft({ close }: { close: () => void }) {
  const system = useSystemInfo();
  return (
    <FeedbackCreateDrawer
      build={system.data?.build || ""}
      open
      page="assistant"
      initialModule="CageLedger 助手"
      defaultIncludeDiagnostics={false}
      submissionNotice="反馈将在「帮助与反馈」留档，配置 Gitea 后会同步至项目工单。请填写可共享的问题描述。"
      onClose={close}
      onCreated={close}
    />
  );
}
