import { RightOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Collapse, Flex, Typography } from "antd";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import type { AssistantEvidence, AssistantQueryResult, AssistantSummary } from "../../../contracts/assistant";
import { AssistantResultTable, RecordButton, type AssistantResultNavigation } from "./AssistantResultTable";

import { isExactRecordTarget } from "./assistantResultFormatting";

const animalSummaryColumns = new Set(["pi", "recordedAnimals", "activeCages", "missingCages"]);

function showWithAnswer(result: AssistantQueryResult, summary?: AssistantSummary) {
  if (summary?.kind === "feeding_fee") return result.dataset !== "feeding_fee_monthly";
  if (summary?.kind !== "current_animals") return true;
  if (summary.source === "quantity_sheets") {
    const ledger = result.dataset === "quantity_sheets" || result.dataset === "quantity_rows";
    return !ledger || result.rows.length > 0 || summary.groups.length > 0;
  }
  return (
    result.dataset !== "occupancies" ||
    ((result.rows.length > 0 || summary.groups.length > 0) &&
      !result.columns.every(({ key }) => animalSummaryColumns.has(key)))
  );
}

export function AssistantEvidenceDetails({
  results,
  summary,
  evidence,
  hasMessage,
  ...navigation
}: AssistantResultNavigation & {
  results: AssistantQueryResult[];
  summary?: AssistantSummary;
  evidence?: AssistantEvidence;
  hasMessage: boolean;
}) {
  const instance = useId();
  const [expanded, setExpanded] = useState(false);
  const disclosure = useRef<HTMLDivElement>(null);
  const focusOnExpand = useRef<string | null>(null);
  const id = (index: number) => `${instance}-source-${index}`;
  const items = (evidence?.items ?? []).map((item) => ({
    ...item,
    indexes: [...new Set(item.resultIndexes)].filter((i) => Number.isInteger(i) && i >= 0 && i < results.length),
  }));
  const linked = new Set(items.flatMap(({ indexes }) => indexes));
  const inline: ReactNode[] = [];
  const inside: ReactNode[] = [];
  const collapsedResults = new Set<number>();
  for (const [index, initial] of results.entries()) {
    const visible = showWithAnswer(initial, summary) && !(evidence && !initial.rows.length && hasMessage);
    if (!visible && !linked.has(index)) continue;
    const route = visible && evidence?.detailMode !== "collapsed" ? inline : inside;
    const table = <AssistantResultTable key={initial.page?.token ?? index} initial={initial} {...navigation} />;
    if (!linked.has(index)) {
      route.push(table);
      continue;
    }
    if (route === inside) collapsedResults.add(index);
    route.push(
      <section
        key={initial.page?.token ?? index}
        id={id(index)}
        tabIndex={-1}
        aria-label={initial.label + "查询依据"}
        className="assistant-result-source"
      >
        {table}
      </section>,
    );
  }

  useEffect(() => {
    const panel = disclosure.current;
    if (!expanded || !focusOnExpand.current || !panel) return;

    function focusResult() {
      const target = focusOnExpand.current && document.getElementById(focusOnExpand.current);
      if (!target || target.closest('[aria-hidden="true"]')) return false;
      target.focus();
      if (document.activeElement !== target) return false;
      focusOnExpand.current = null;
      return true;
    }

    if (focusResult()) return;
    // The disclosure may mount its result tables after the opening animation starts.
    const observer = new MutationObserver(() => {
      if (focusResult()) observer.disconnect();
    });
    observer.observe(panel, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-hidden", "class", "style"],
    });
    return () => observer.disconnect();
  }, [expanded]);

  function focusSource(index: number) {
    const target = id(index);
    if (!expanded && collapsedResults.has(index)) {
      focusOnExpand.current = target;
      setExpanded(true);
    } else {
      document.getElementById(target)?.focus();
    }
  }

  return (
    <>
      {linked.size ? (
        <Flex gap="small" wrap role="group" aria-label="查看结论依据">
          {items.flatMap((item, itemIndex) =>
            item.indexes.map((index) => (
              <Button
                key={`${itemIndex}-${index}`}
                type="link"
                size="small"
                aria-controls={id(index)}
                style={{
                  minHeight: navigation.mobile ? 44 : undefined,
                  height: "auto",
                  maxWidth: "100%",
                  whiteSpace: "normal",
                  overflowWrap: "anywhere",
                  textAlign: "start",
                }}
                onClick={() => focusSource(index)}
              >
                {item.label}依据{item.indexes.length > 1 ? ` · ${results[index].label}` : ""}
              </Button>
            )),
          )}
        </Flex>
      ) : null}
      {inline}
      {evidence?.basis || items.length || inside.length ? (
        <Collapse
          ref={disclosure}
          ghost
          size="small"
          className="assistant-evidence"
          activeKey={expanded ? ["evidence"] : []}
          onChange={(keys) => {
            const open = keys.includes("evidence");
            if (!open) focusOnExpand.current = null;
            setExpanded(open);
          }}
          expandIcon={({ isActive }) => <RightOutlined aria-hidden rotate={isActive ? 90 : undefined} />}
          styles={{ header: { minHeight: navigation.mobile ? 44 : undefined } }}
          items={[
            {
              key: "evidence",
              label: "查看依据",
              children: (
                <Flex vertical gap="small">
                  {evidence?.basis ? <Typography.Text type="secondary">{evidence.basis}</Typography.Text> : null}
                  {items.length ? (
                    <ul className="assistant-source-notes" aria-label="分项依据">
                      {items.map((item, index) => (
                        <li key={index}>
                          <strong>{item.label}</strong>
                          <div className="assistant-source-meta">
                            {item.period ? item.period + " · " : ""}单位 {item.unit}
                          </div>
                          <div>{item.basis}</div>
                          {item.indexes.map((i) => {
                            const result = results[i];
                            const target =
                              result.rows.length === 1 && result.nextOffset == null && !result.page?.offset
                                ? result.targets?.[0]
                                : null;
                            return (
                              <Flex key={i} wrap align="center">
                                <Button
                                  type="link"
                                  size="small"
                                  aria-controls={id(i)}
                                  style={{ minHeight: navigation.mobile ? 44 : undefined }}
                                  onClick={() => focusSource(i)}
                                >
                                  查看{result.label}
                                </Button>
                                {target && isExactRecordTarget(target) && navigation.canLocate(target) ? (
                                  <RecordButton {...navigation} target={target} label="打开原记录" />
                                ) : null}
                              </Flex>
                            );
                          })}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {inside}
                </Flex>
              ),
            },
          ]}
        />
      ) : null}
    </>
  );
}
