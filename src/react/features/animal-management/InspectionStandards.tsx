import { ActionIcon } from "../../components/ui/ActionIcon";
import { Card as MobileCard, List, Collapse } from "antd-mobile";
import { useState } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Col, Descriptions, Row, Tag, Typography } from "antd";

import type { SessionUser } from "../../api/contracts";
import {
  useAnimalInspectionCatalogSummary,
  useAnimalInspectionCatalogDraft,
  useAnimalInspectionCatalogDraftStatus,
} from "../../api/animalManagement";
import { PageSkeleton, PageState } from "../../components/WorkspaceUi";
import { CommandBar } from "../../components/ui";
import { ModalPresence } from "../../components/ui/ModalPresence";
import { MobilePage } from "../../components/ui/MobilePage";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import type { WorkspaceView } from "../../state/ui";
import { InspectionCatalogEditor } from "./InspectionCatalogEditor";
import { InspectionPublishedItems, type PublishedModule } from "./InspectionPublishedItems";
import { InspectionVersionHistoryModal } from "./InspectionVersionHistoryModal";
import { inspectionCatalogSummary } from "./model";

export function InspectionStandards({
  user,
  navigate,
}: {
  user: SessionUser;
  navigate: (view: WorkspaceView) => void;
}) {
  const isMobile = useIsMobileLayout();
  const desktop = isMobile
    ? undefined
    : {
        className: "workspace-view animal-management-workspace",
        bodyClassName: "workspace-body animal-management-body",
        feature: "animal-management",
      };
  const isAdmin = user.role === "admin";
  const [editing, setEditing] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [published, setPublished] = useState<PublishedModule | null>(null);
  const catalog = useAnimalInspectionCatalogSummary(inspectionCatalogSummary);
  const draftStatus = useAnimalInspectionCatalogDraftStatus(isAdmin);
  const draft = useAnimalInspectionCatalogDraft(isAdmin && editing);
  if (catalog.isLoading) return <PageSkeleton label="巡检标准" variant="detail" />;
  if (catalog.isError || !catalog.data)
    return <PageState title="巡检标准加载失败" retry={() => void catalog.refetch()} />;
  if (editing) {
    return (
      <MobilePage titleInToolbar desktop={desktop} onBack={() => navigate("animal-inspection-entry")} title="巡检标准">
        {draft.isError ? (
          <>
            <Button onClick={() => setEditing(false)}>返回标准目录</Button>
            <PageState title="巡检编辑草稿加载失败" retry={() => void draft.refetch()} />
          </>
        ) : draft.data ? (
          <InspectionCatalogEditor draft={draft.data} onExit={() => setEditing(false)} />
        ) : (
          <>
            <Button onClick={() => setEditing(false)}>返回标准目录</Button>
            <PageSkeleton label="巡检编辑草稿" variant="form" />
          </>
        )}
      </MobilePage>
    );
  }
  const Panel = isMobile ? MobileCard : Card;
  const content = (
    <>
      {draftStatus.isError ? (
        <Alert
          type="error"
          showIcon
          title="草稿状态读取失败"
          action={<Button onClick={() => void draftStatus.refetch()}>重试</Button>}
        />
      ) : null}
      {isAdmin && draftStatus.data?.hasDraft ? (
        <Alert
          className="inspection-draft-banner"
          type="info"
          showIcon
          title="存在未发布的草稿"
          description="当前目录已有保存但未发布的修改，发布后录入表单与标准页将同步更新。"
          action={
            <Button
              icon={<ActionIcon name="edit" />}
              size="small"
              type={isMobile ? "primary" : "default"}
              onClick={() => setEditing(true)}
            >
              继续编辑
            </Button>
          }
        />
      ) : null}
      <CommandBar
        ariaLabel="巡检标准操作"
        title="巡检标准目录"
        responsiveActions={isAdmin ? [] : undefined}
        actions={
          <Button icon={<ActionIcon name="back" />} onClick={() => navigate("animal-inspection-entry")}>
            返回巡检录入
          </Button>
        }
        context={
          <Tag color={catalog.data.version.status === "active" ? "green" : "default"}>
            {catalog.data.version.status === "active" ? "当前生效" : catalog.data.version.status}
          </Tag>
        }
        lowFrequencyActions={
          isAdmin
            ? [
                {
                  icon: <ActionIcon name="history" />,
                  key: "versions",
                  label: "版本历史",
                  onClick: () => setVersionsOpen(true),
                },
              ]
            : undefined
        }
        primaryAction={
          isAdmin ? (
            <Button icon={<ActionIcon name="edit" />} type="primary" onClick={() => setEditing(true)}>
              编辑目录
            </Button>
          ) : undefined
        }
      />
      <Panel className="animal-ant-card inspection-standards-panel">
        {isMobile ? (
          <List>
            <List.Item title="当前目录版本">{catalog.data.version.version}</List.Item>
            <List.Item title="导入时间">{catalog.data.version.imported_at.replace("T", " ").slice(0, 16)}</List.Item>
            <List.Item title="来源">{catalog.data.version.source}</List.Item>
          </List>
        ) : (
          <Descriptions bordered className="inspection-catalog-summary" column={{ xs: 1, sm: 2 }} size="small">
            <Descriptions.Item label="当前目录版本">{catalog.data.version.version}</Descriptions.Item>
            <Descriptions.Item label="导入时间">
              {catalog.data.version.imported_at.replace("T", " ").slice(0, 16)}
            </Descriptions.Item>
            <Descriptions.Item label="来源" span={2}>
              {catalog.data.version.source}
            </Descriptions.Item>
          </Descriptions>
        )}
        <Alert
          className="inspection-review-notice"
          description={`${catalog.data.reviewNotice} ${user.role === "admin" ? "巡检标准目录由系统管理员维护，内容更新随新版本发布生效。" : "当前目录由系统管理员维护。"}`}
          title="审核提示"
          showIcon
          type="warning"
        />
        {isMobile ? (
          <Collapse>
            {catalog.data.modules.map((module) => (
              <Collapse.Panel
                key={module.code}
                title={
                  <>
                    {module.name} · {catalog.data.moduleItemCounts[module.code]} 个巡检条目
                  </>
                }
              >
                {module.description}
              </Collapse.Panel>
            ))}
          </Collapse>
        ) : (
          <Row className="inspection-standard-list" gutter={[16, 16]}>
            {catalog.data.modules.map((module) => (
              <Col key={module.code} lg={8} md={12} xs={24}>
                <Card size="small" classNames={{ body: "inspection-standard-body" }}>
                  <Typography.Title level={4} style={{ margin: 0 }}>
                    {module.name}
                  </Typography.Title>
                  <Typography.Paragraph type="secondary">{module.description}</Typography.Paragraph>
                  <div className="inspection-standard-actions">
                    <Tag color="blue">{catalog.data.moduleItemCounts[module.code]} 个巡检条目</Tag>
                    <Button
                      icon={<ActionIcon name="document" />}
                      aria-label={`查看${module.name}条目`}
                      onClick={() =>
                        setPublished({ code: module.code, name: module.name, version: catalog.data.version.version })
                      }
                    >
                      查看条目
                    </Button>
                  </div>
                </Card>
              </Col>
            ))}
          </Row>
        )}
      </Panel>
      <ModalPresence>
        {published ? <InspectionPublishedItems module={published} onClose={() => setPublished(null)} /> : null}
      </ModalPresence>
      {isAdmin ? <InspectionVersionHistoryModal open={versionsOpen} onClose={() => setVersionsOpen(false)} /> : null}
    </>
  );
  return (
    <MobilePage titleInToolbar desktop={desktop} onBack={() => navigate("animal-inspection-entry")} title="巡检标准">
      {content}
    </MobilePage>
  );
}
