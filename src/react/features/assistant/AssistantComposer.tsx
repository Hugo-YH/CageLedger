import { ArrowUpOutlined, StopOutlined } from "@ant-design/icons";
import Sender from "@ant-design/x/es/sender";
import { Input, theme, type GetProps, type GetRef } from "antd";
import { forwardRef, type Ref } from "react";
import { QUESTION_LIMIT } from "./assistantConversationState";

const QuestionInput = forwardRef<GetRef<typeof Input.TextArea>, GetProps<typeof Input.TextArea>>((props, ref) => (
  <Input.TextArea {...props} ref={ref} aria-label="业务查询问题" maxLength={QUESTION_LIMIT} />
));
const senderComponents = { input: QuestionInput };

export function AssistantComposer({
  inputRef,
  value,
  pending,
  compact,
  newTopic,
  recover,
  onChange,
  onSubmit,
  onCancel,
}: {
  inputRef: Ref<GetRef<typeof Sender>>;
  value: string;
  pending: boolean;
  compact: boolean;
  newTopic: boolean;
  recover: boolean;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const { token } = theme.useToken();
  const buttonStyle = compact ? { minHeight: 44, minWidth: 44 } : undefined;
  return (
    <Sender
      ref={inputRef}
      className="assistant-composer"
      components={senderComponents}
      autoSize={{ minRows: compact ? 1 : 2, maxRows: compact ? 3 : 5 }}
      disabled={pending}
      loading={pending}
      value={value}
      placeholder={newTopic ? "输入新话题" : "输入业务查询问题"}
      styles={{ input: { fontSize: compact ? token.fontSizeLG : undefined } }}
      submitType="enter"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
      }}
      onChange={onChange}
      onSubmit={(text) => onSubmit(text.trim())}
      onCancel={onCancel}
      footer={
        !compact && (
          <div className="assistant-composer-help">
            <span>
              <kbd>Enter</kbd> 查询 · <kbd>Shift + Enter</kbd> 换行
            </span>
            <span data-limit={value.length >= QUESTION_LIMIT}>
              {value.length} / {QUESTION_LIMIT}
            </span>
          </div>
        )
      }
      suffix={(_, { components: { LoadingButton, SendButton } }) =>
        pending ? (
          <LoadingButton
            aria-label="停止查询"
            disabled={false}
            icon={<StopOutlined aria-hidden />}
            shape="default"
            style={buttonStyle}
          >
            停止
          </LoadingButton>
        ) : (
          <SendButton
            disabled={!value.trim()}
            icon={<ArrowUpOutlined aria-hidden />}
            shape="default"
            style={buttonStyle}
          >
            {recover ? "恢复查询" : "查询"}
          </SendButton>
        )
      }
    />
  );
}
