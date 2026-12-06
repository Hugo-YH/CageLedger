import { XMarkdown, type ComponentProps, type XMarkdownProps } from "@ant-design/x-markdown";
import { memo, useMemo } from "react";

function safeLink(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (["http:", "https:", "mailto:"].includes(url.protocol) && !url.username && !url.password) return value;
  } catch {
    // Relative and unsupported URLs leave the label as ordinary text.
  }
  return undefined;
}

function MarkdownLink({ href, children }: ComponentProps<{ href?: string }>) {
  const address = safeLink(href);
  return address ? (
    <a href={address} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ) : (
    <span>{children}</span>
  );
}

function MarkdownTable({ children, label }: ComponentProps<{ label?: string }>) {
  return (
    <div data-ui="markdown-table" role="region" aria-label={label} tabIndex={0}>
      <table>{children}</table>
    </div>
  );
}

function MarkdownCell({ children, domNode, align }: ComponentProps<{ align?: "left" | "center" | "right" }>) {
  const Tag = "name" in domNode && domNode.name === "th" ? "th" : "td";
  return <Tag style={align ? { textAlign: align } : undefined}>{children}</Tag>;
}

function MarkdownCodeBlock({ children }: ComponentProps) {
  return (
    <pre role="region" tabIndex={0} aria-label="代码块">
      {children}
    </pre>
  );
}

function MarkdownLeadParagraph({ children, domNode }: ComponentProps) {
  const Tag = !domNode.prev && (!domNode.parent || !("name" in domNode.parent)) ? "h4" : "p";
  return <Tag>{children}</Tag>;
}

function MarkdownStrike({ children }: ComponentProps) {
  return <s>{children}</s>;
}

const markdownComponents = {
  a: MarkdownLink,
  table: MarkdownTable,
  th: MarkdownCell,
  td: MarkdownCell,
  pre: MarkdownCodeBlock,
  del: MarkdownStrike,
};
const markdownHeadingComponents = { ...markdownComponents, p: MarkdownLeadParagraph };
const sanitizerConfig = { FORBID_TAGS: ["img"] };

function escapeText(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export const MarkdownContent = memo(function MarkdownContent({
  children,
  tableLabel,
  imageHint,
  leadHeading,
  plainText,
}: {
  children: string;
  tableLabel: string;
  imageHint?: string;
  leadHeading?: boolean;
  plainText?: boolean;
}) {
  const config = useMemo<XMarkdownProps["config"]>(
    () => ({
      breaks: true,
      tokenizer: { url: () => undefined },
      renderer: {
        image({ text }) {
          // Replace Markdown images before sanitization so no remote resource enters the DOM pipeline.
          const label = `图片${text ? `：${text}` : ""}${imageHint ? `，${imageHint}` : ""}`;
          return `<span data-ui="markdown-image">[${escapeText(label)}]</span>`;
        },
      },
    }),
    [imageHint],
  );
  const componentsProps = useMemo(() => ({ table: { label: tableLabel } }), [tableLabel]);
  const PlainText = leadHeading ? "h4" : "p";

  return (
    <div data-ui="markdown-content" data-format={plainText ? "text" : undefined}>
      {plainText ? (
        <PlainText>{children}</PlainText>
      ) : (
        <XMarkdown
          content={children}
          className="markdown-rendered"
          config={config}
          components={leadHeading ? markdownHeadingComponents : markdownComponents}
          componentsProps={componentsProps}
          dompurifyConfig={sanitizerConfig}
          escapeRawHtml
          disableDefaultStyles
        />
      )}
    </div>
  );
});
