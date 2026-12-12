import { memo, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Card, Collapse, Space, Tag, type CollapseProps } from "antd";
import { RightOutlined } from "@ant-design/icons";

import type { InspectionAnswer, InspectionCatalogNode, InspectionModuleCode } from "../../api/contracts";
import { HelpTooltip } from "../../components/Tooltip";
import type { ReferencePreview } from "./InspectionDialogs";
import {
  abnormalAnimalBodyRegions,
  groupedItems,
  inspectionAnswerKey,
  inspectionOutcome,
  MODULE_LABELS,
} from "./model";

const MODULE_ANNOTATIONS: Partial<Record<InspectionModuleCode, string>> = {
  basicAssessment: "设施与福利",
  advancedAssessment: "操作与伦理",
  abnormalAnimalAssessment: "体况与外观",
};

const inspectionCollapseStyles = { title: { flex: 1, minWidth: 0 } };

// Keep one named disclosure per heading, separate from the bulk action.
function InspectionCollapse({ items, ...props }: CollapseProps) {
  const panels = items?.map((item) => ({
    ...item,
    showArrow: false,
    label: (
      <>
        {item.label}
        <RightOutlined aria-hidden className="inspection-disclosure-chevron" />
      </>
    ),
  }));
  return (
    <Collapse
      {...props}
      items={panels}
      classNames={{ title: "inspection-section-toggle" }}
      collapsible="header"
      expandIconPlacement="end"
      size="small"
      styles={inspectionCollapseStyles}
    />
  );
}

export function InspectionModuleForm({
  moduleCode,
  nodes,
  pending,
  answerMap,
  onAnswer,
  onMarkNormal,
  onFinding,
  onReference,
}: {
  moduleCode: InspectionModuleCode;
  nodes: InspectionCatalogNode[];
  pending?: { node: InspectionCatalogNode; reveal: Ref<() => void> };
  answerMap: Record<string, InspectionAnswer>;
  onAnswer: (node: InspectionCatalogNode, patch: Partial<InspectionAnswer>) => void;
  onMarkNormal: (nodes: InspectionCatalogNode[]) => void;
  onFinding: (node: InspectionCatalogNode) => void;
  onReference: (preview: ReferencePreview) => void;
}) {
  const regions = useMemo(
    () => (moduleCode === "abnormalAnimalAssessment" ? abnormalAnimalBodyRegions(nodes) : []),
    [moduleCode, nodes],
  );
  const sections = useMemo(
    () => (moduleCode === "abnormalAnimalAssessment" ? [] : groupedItems(nodes, moduleCode)),
    [moduleCode, nodes],
  );
  return (
    <Card
      className="animal-ant-card inspection-module-card"
      data-module={moduleCode}
      aria-labelledby={`inspection-module-${moduleCode}`}
      size="small"
      styles={{ body: { padding: 0 } }}
      title={
        <span className="inspection-module-card-title">
          <span id={`inspection-module-${moduleCode}`}>{MODULE_LABELS[moduleCode]}</span>
          {MODULE_ANNOTATIONS[moduleCode] ? (
            <Tag color="blue" variant="filled">
              {MODULE_ANNOTATIONS[moduleCode]}
            </Tag>
          ) : null}
          <HelpTooltip label={`${MODULE_LABELS[moduleCode]}巡检说明`}>
            每个条目选择正常或异常；确认异常后补充定位、图例对照和现场照片。
          </HelpTooltip>
        </span>
      }
    >
      {moduleCode === "abnormalAnimalAssessment"
        ? regions.map((region) => (
            <InspectionRegionSection
              answerMap={answerMap}
              key={region.key}
              moduleCode={moduleCode}
              onAnswer={onAnswer}
              onMarkNormal={onMarkNormal}
              onFinding={onFinding}
              onReference={onReference}
              region={region}
            />
          ))
        : sections.map(([category, items]) => (
            <InspectionSection
              answerMap={answerMap}
              category={category}
              items={items}
              revealPending={pending && items.includes(pending.node) ? pending.reveal : undefined}
              key={category}
              moduleCode={moduleCode}
              onAnswer={onAnswer}
              onMarkNormal={onMarkNormal}
              onFinding={onFinding}
              onReference={onReference}
            />
          ))}
    </Card>
  );
}

function InspectionRegionSection({
  region,
  moduleCode,
  answerMap,
  onAnswer,
  onMarkNormal,
  onFinding,
  onReference,
}: {
  region: ReturnType<typeof abnormalAnimalBodyRegions>[number];
  moduleCode: InspectionModuleCode;
  answerMap: Record<string, InspectionAnswer>;
  onAnswer: (node: InspectionCatalogNode, patch: Partial<InspectionAnswer>) => void;
  onMarkNormal: (nodes: InspectionCatalogNode[]) => void;
  onFinding: (node: InspectionCatalogNode) => void;
  onReference: (preview: ReferencePreview) => void;
}) {
  const items = region.groups.flatMap((group) => group.items);
  const { findings, stateLabel, stateTone } = sectionState(items, moduleCode, answerMap);

  return (
    <section
      className={`inspection-section ${findings ? "has-findings" : ""}`}
      aria-label={`${region.name}异常动物评估`}
    >
      <InspectionCollapse
        className="inspection-section-collapse"
        bordered
        items={[
          {
            key: region.key,
            label: (
              <span className="inspection-section-label">
                <span className="inspection-section-label-main">
                  <strong>{region.name}</strong>
                  <Tag variant="filled">{region.description}</Tag>
                </span>
                <Tag className="inspection-section-state" color={stateTone}>
                  {stateLabel}
                </Tag>
                <span className="inspection-section-count">{region.itemCount} 项</span>
              </span>
            ),
            extra: (
              <Button className="inspection-all-normal" size="small" type="link" onClick={() => onMarkNormal(items)}>
                全部正常
              </Button>
            ),
            children: region.groups.map((group) => (
              <InspectionSubsection
                answerMap={answerMap}
                items={group.items}
                key={group.key}
                moduleCode={moduleCode}
                name={group.name}
                onAnswer={onAnswer}
                onMarkNormal={onMarkNormal}
                onFinding={onFinding}
                onReference={onReference}
              />
            )),
          },
        ]}
      />
    </section>
  );
}

function InspectionSection({
  category,
  items,
  moduleCode,
  answerMap,
  revealPending,
  onAnswer,
  onMarkNormal,
  onFinding,
  onReference,
}: {
  category: string;
  items: InspectionCatalogNode[];
  revealPending?: Ref<() => void>;
  moduleCode: InspectionModuleCode;
  answerMap: Record<string, InspectionAnswer>;
  onAnswer: (node: InspectionCatalogNode, patch: Partial<InspectionAnswer>) => void;
  onMarkNormal: (nodes: InspectionCatalogNode[]) => void;
  onFinding: (node: InspectionCatalogNode) => void;
  onReference: (preview: ReferencePreview) => void;
}) {
  const { findings, stateLabel, stateTone } = sectionState(items, moduleCode, answerMap);
  const section = useRef<HTMLElement>(null);
  const [active, setActive] = useState<string[]>([]);
  useImperativeHandle(
    revealPending,
    () => () => {
      setActive(["items"]);
      requestAnimationFrame(() => {
        const target = section.current?.querySelector<HTMLElement>("[data-needs-answer]") ?? section.current;
        target?.focus({ preventScroll: true });
        target?.scrollIntoView?.({ block: "center" });
      });
    },
    [],
  );
  return (
    <section
      ref={section}
      tabIndex={-1}
      className={`inspection-section ${findings ? "has-findings" : ""}`}
      aria-label={category}
    >
      <InspectionCollapse
        className="inspection-section-collapse"
        activeKey={active}
        onChange={setActive}
        items={[
          {
            key: "items",
            label: (
              <span className="inspection-section-label">
                <span className="inspection-section-label-main">
                  <strong>{category}</strong>
                </span>
                <Tag className="inspection-section-state" color={stateTone}>
                  {stateLabel}
                </Tag>
                <span className="inspection-section-count">{items.length} 项</span>
              </span>
            ),
            extra: (
              <Button className="inspection-all-normal" size="small" type="link" onClick={() => onMarkNormal(items)}>
                全部正常
              </Button>
            ),
            children: (
              <InspectionItems
                answerMap={answerMap}
                items={items}
                moduleCode={moduleCode}
                onAnswer={onAnswer}
                onFinding={onFinding}
                onReference={onReference}
              />
            ),
          },
        ]}
      />
    </section>
  );
}

function InspectionSubsection({
  name,
  items,
  moduleCode,
  answerMap,
  onAnswer,
  onMarkNormal,
  onFinding,
  onReference,
}: {
  name: string;
  items: InspectionCatalogNode[];
  moduleCode: InspectionModuleCode;
  answerMap: Record<string, InspectionAnswer>;
  onAnswer: (node: InspectionCatalogNode, patch: Partial<InspectionAnswer>) => void;
  onMarkNormal: (nodes: InspectionCatalogNode[]) => void;
  onFinding: (node: InspectionCatalogNode) => void;
  onReference: (preview: ReferencePreview) => void;
}) {
  const { findings, stateLabel, stateTone } = sectionState(items, moduleCode, answerMap);
  return (
    <section className={`inspection-subsection ${findings ? "has-findings" : ""}`} aria-label={name}>
      <InspectionCollapse
        className="inspection-subsection-collapse"
        ghost
        items={[
          {
            key: "items",
            label: (
              <span className="inspection-subsection-label">
                <h4>{name}</h4>
                <Tag className="inspection-subsection-state" color={stateTone}>
                  {stateLabel}
                </Tag>
              </span>
            ),
            extra: (
              <Button className="inspection-all-normal" size="small" type="link" onClick={() => onMarkNormal(items)}>
                全部正常
              </Button>
            ),
            children: (
              <InspectionItems
                answerMap={answerMap}
                items={items}
                moduleCode={moduleCode}
                onAnswer={onAnswer}
                onFinding={onFinding}
                onReference={onReference}
              />
            ),
          },
        ]}
      />
    </section>
  );
}

function InspectionItems({
  items,
  moduleCode,
  answerMap,
  onAnswer,
  onFinding,
  onReference,
}: {
  items: InspectionCatalogNode[];
  moduleCode: InspectionModuleCode;
  answerMap: Record<string, InspectionAnswer>;
  onAnswer: (node: InspectionCatalogNode, patch: Partial<InspectionAnswer>) => void;
  onFinding: (node: InspectionCatalogNode) => void;
  onReference: (preview: ReferencePreview) => void;
}) {
  return (
    <div className="inspection-category-items">
      {items.map((node) => {
        const key = inspectionAnswerKey(moduleCode, node.code);
        const answer = answerMap[key];
        return (
          <InspectionItem
            answer={answer}
            key={node.code}
            node={node}
            onAnswer={onAnswer}
            onFinding={onFinding}
            onReference={onReference}
          />
        );
      })}
    </div>
  );
}

const InspectionItem = memo(function InspectionItem({
  node,
  answer,
  onAnswer,
  onFinding,
  onReference,
}: {
  node: InspectionCatalogNode;
  answer?: InspectionAnswer;
  onAnswer: (node: InspectionCatalogNode, patch: Partial<InspectionAnswer>) => void;
  onFinding: (node: InspectionCatalogNode) => void;
  onReference: (preview: ReferencePreview) => void;
}) {
  // A missing answer remains pending until the inspector confirms this item.
  const outcome = answer ? inspectionOutcome(answer) : undefined;
  const images = node.config?.referenceImages || [];
  return (
    <article
      className={`inspection-node ${outcome === "abnormal" ? "has-finding" : ""}`}
      data-needs-answer={!answer || undefined}
      tabIndex={-1}
      aria-label={node.name}
    >
      <div className="inspection-node-main">
        <div className="inspection-node-title">
          <strong>{node.name}</strong>
          {images.length ? (
            <Button
              className="inspection-reference-trigger"
              size="small"
              type="link"
              onClick={() => onReference({ images, initialIndex: 0, title: node.name })}
            >
              图例 {images.length}
            </Button>
          ) : null}
        </div>
        <Space.Compact className="inspection-outcome-options" role="group" aria-label={`${node.name}巡检结论`}>
          <Button
            aria-pressed={outcome === "normal"}
            className="normal"
            size="small"
            type={outcome === "normal" ? "primary" : "default"}
            onClick={() => onAnswer(node, { outcome: "normal" })}
          >
            正常
          </Button>
          <Button
            aria-pressed={outcome === "abnormal"}
            className="abnormal"
            danger
            size="small"
            type={outcome === "abnormal" ? "primary" : "default"}
            onClick={() => onFinding(node)}
          >
            异常
          </Button>
        </Space.Compact>
        {node.description ? <p>{node.description}</p> : null}
      </div>
      {outcome === "abnormal" ? (
        <div className="inspection-finding-summary">
          <strong>已登记异常</strong>
          <span>{answer?.locationHint || answer?.animalIdentifier || answer?.note || "已登记，可点击异常修改。"}</span>
        </div>
      ) : null}
    </article>
  );
});

function sectionState(
  items: InspectionCatalogNode[],
  moduleCode: InspectionModuleCode,
  answerMap: Record<string, InspectionAnswer>,
) {
  const answered = items.filter((node) => Boolean(answerMap[inspectionAnswerKey(moduleCode, node.code)])).length;
  const findings = items.filter(
    (node) => inspectionOutcome(answerMap[inspectionAnswerKey(moduleCode, node.code)]) === "abnormal",
  ).length;
  const stateLabel = findings
    ? `${findings} 项异常`
    : answered === items.length
      ? `已确认 ${answered}/${items.length}`
      : `待确认 ${answered}/${items.length}`;
  const stateTone = findings ? "error" : answered === items.length ? "success" : "default";
  return { answered, findings, stateLabel, stateTone };
}
