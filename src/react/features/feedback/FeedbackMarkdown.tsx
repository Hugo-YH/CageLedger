import { MarkdownContent } from "../../components/MarkdownContent";

export function FeedbackMarkdown({ children }: { children: string }) {
  return (
    <MarkdownContent tableLabel="反馈表格" imageHint="请查看附件区">
      {children}
    </MarkdownContent>
  );
}
