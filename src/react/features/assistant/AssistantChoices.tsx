import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Card, Flex, theme } from "antd";
import { useId } from "react";

import type { AssistantAnswer, AssistantClarification, AssistantFollowUp } from "../../../contracts/assistant";
import { MarkdownContent } from "../../components/MarkdownContent";

type Choice = AssistantFollowUp | { label: string; clarificationChoice: string };

export function AssistantChoices({
  clarification,
  textFormat,
  followUps,
  mobile,
  pending,
  onChoose,
}: {
  clarification?: AssistantClarification;
  textFormat?: AssistantAnswer["textFormat"];
  followUps?: AssistantFollowUp[];
  mobile: boolean;
  pending: boolean;
  onChoose: (choice: Choice) => void;
}) {
  const { token } = theme.useToken();
  const titleId = useId();
  const typedChoices = (clarification?.options ?? []).map(({ id, label }) => ({ label, clarificationChoice: id }));
  const choices = clarification
    ? [
        ...typedChoices,
        ...(followUps ?? []).filter((choice) => !typedChoices.some(({ label }) => label === choice.label)),
      ]
    : (followUps?.slice(0, 2) ?? []);
  const options = choices.length ? (
    <Flex
      role="group"
      aria-labelledby={clarification ? titleId : undefined}
      aria-label={clarification ? undefined : "继续查询"}
      wrap
      gap={token.marginXS}
    >
      {choices.map((choice, index) => (
        <Button
          key={"clarificationChoice" in choice ? choice.clarificationChoice : index}
          disabled={pending}
          style={{
            minHeight: mobile ? 44 : undefined,
            height: "auto",
            whiteSpace: "normal",
            overflowWrap: "anywhere",
            maxWidth: "100%",
          }}
          onClick={() => onChoose(choice)}
        >
          {choice.label}
        </Button>
      ))}
    </Flex>
  ) : null;

  if (!clarification) return options;

  return (
    <Card size="small" className="assistant-clarification">
      <Flex vertical gap={token.marginXS}>
        <div id={titleId}>
          <MarkdownContent tableLabel="回答表格" leadHeading plainText={textFormat !== "markdown"}>
            {clarification.title}
          </MarkdownContent>
        </div>
        {clarification.description ? (
          <MarkdownContent tableLabel="回答表格" plainText={textFormat !== "markdown"}>
            {clarification.description}
          </MarkdownContent>
        ) : null}
        {options}
      </Flex>
    </Card>
  );
}
