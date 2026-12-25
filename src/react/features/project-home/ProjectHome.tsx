import { ActionIcon } from "../../components/ui/ActionIcon";
import {
  AppstoreOutlined,
  AuditOutlined,
  BookOutlined,
  CalculatorOutlined,
  CodeOutlined,
  DatabaseOutlined,
  DeploymentUnitOutlined,
  FileTextOutlined,
  RightOutlined,
  TagsOutlined,
} from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Anchor, Card, Col, Divider, Layout, Row, Space, Steps, Tag, Typography } from "antd";
import { Card as MobileCard, List, SafeArea, Steps as MobileSteps, Tag as MobileTag } from "antd-mobile";
import type { ReactNode } from "react";

import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

import { PROJECT_METADATA, PROJECT_RESOURCE_LINKS } from "./projectMetadata";

const capabilityItems: Array<{ icon: ReactNode; title: string; detail: string }> = [
  {
    icon: <TagsOutlined />,
    title: "笼卡接收",
    detail: "按预约创建接收批次和笼卡，扫码查询当前状态。",
  },
  {
    icon: <AppstoreOutlined />,
    title: "笼位管理",
    detail: "按设施、房间和笼架定位笼位，办理预留、入驻并查看历史记录。",
  },
  {
    icon: <AuditOutlined />,
    title: "动物管理",
    detail: "按饲养间巡检动物，记录异常、处置过程和复查结果。",
  },
  {
    icon: <CalculatorOutlined />,
    title: "饲养费结算",
    detail: "依据数量统计表按项目负责人逐月结算，导出 PDF 单据。",
  },
  {
    icon: <DatabaseOutlined />,
    title: "单据跟踪",
    detail: "登记或补录报销信息，分别跟踪单据进度和锁定归档状态。",
  },
  {
    icon: <DeploymentUnitOutlined />,
    title: "私有化部署",
    detail: "可在 Docker 或群晖 NAS 上部署，按需使用离线镜像。",
  },
];

const workflowItems = [
  { title: "接收录入", content: <span className="project-workflow-step-detail">识别预约信息，创建批次与笼卡。</span> },
  {
    title: "笼位与动物管理",
    content: <span className="project-workflow-step-detail">维护占用、巡检与异常处置。</span>,
  },
  { title: "数量统计", content: <span className="project-workflow-step-detail">按月记录数量与计费条件。</span> },
  {
    title: "项目负责人结算",
    content: <span className="project-workflow-step-detail">合并 IACUC 明细并生成核算汇总。</span>,
  },
  {
    title: "单据跟踪",
    content: <span className="project-workflow-step-detail">登记与补录报销信息，分别跟踪单据阶段和归档状态。</span>,
  },
];

const anchorItems = [
  { key: "capabilities", href: "#capabilities", title: "能力" },
  { key: "workflow", href: "#workflow", title: "流程" },
  { key: "resources", href: "#resources", title: "资源" },
];

export function ProjectHome() {
  const mobile = useIsMobileLayout();
  if (mobile) return <MobileProjectHome />;
  return (
    <Layout className="project-home" data-feature="project-home">
      <header className="project-home-header">
        <a className="project-home-brand" href="#overview">
          <img alt="" src="/cageledger-icon.svg" />
          <span>{PROJECT_METADATA.name}</span>
        </a>
        <nav aria-label="项目门户导航" className="project-home-nav">
          <Anchor affix={false} showInkInFixed direction="horizontal" items={anchorItems} targetOffset={64} />
        </nav>
        <Space className="project-home-header-actions" size={8} wrap>
          <Button
            href={PROJECT_METADATA.repositoryUrl}
            icon={<ActionIcon name="repository" />}
            target="_blank"
            rel="noreferrer"
            type="text"
          >
            Gitea
          </Button>
          <Button icon={<ActionIcon name="enter" />} href="/app">
            进入系统
          </Button>
        </Space>
      </header>

      <main>
        <section className="project-hero project-section" id="overview">
          <div className="project-hero-copy">
            <Tag color="blue">
              {PROJECT_METADATA.name} v{PROJECT_METADATA.version}
            </Tag>
            <Typography.Title level={1} className="project-title">
              {PROJECT_METADATA.productName}
            </Typography.Title>
            <Typography.Paragraph className="project-summary">{PROJECT_METADATA.summary}</Typography.Paragraph>
            <Space size={12} wrap>
              <Button icon={<ActionIcon name="enter" />} href="/app" size="large" type="primary">
                进入系统
              </Button>
              <Button icon={<ActionIcon name="document" />} href={PROJECT_METADATA.docsUrl} size="large">
                查看文档
              </Button>
            </Space>
          </div>
          <Card className="project-hero-panel">
            <ProductScene />
          </Card>
        </section>

        <section className="project-section" id="capabilities">
          <SectionHeading eyebrow="核心能力" title="围绕实验动物中心日常工作的统一系统" />
          <Row className="project-capability-grid" gutter={[16, 16]}>
            {capabilityItems.map((item) => (
              <Col key={item.title} lg={8} md={12} sm={24} xs={24}>
                <Card className="project-capability-card" classNames={{ body: "project-card-body" }}>
                  <div className="project-card-heading">
                    <span className="project-capability-icon" aria-hidden>
                      {item.icon}
                    </span>
                    <Typography.Title level={4}>{item.title}</Typography.Title>
                  </div>
                  <Typography.Paragraph className="project-card-detail">{item.detail}</Typography.Paragraph>
                </Card>
              </Col>
            ))}
          </Row>
        </section>

        <section className="project-section project-workflow-section" id="workflow">
          <SectionHeading
            eyebrow="工作流程"
            title="从笼卡接收到单据归档"
            detail="通过 IACUC 伦理号关联笼卡、数量统计表和结算明细。"
          />
          <Card className="project-workflow-card">
            <Steps
              current={-1}
              items={workflowItems}
              titlePlacement="vertical"
              responsive
              classNames={{ itemTitle: "project-step-title" }}
            />
          </Card>
        </section>

        <section className="project-section" id="resources">
          <SectionHeading eyebrow="项目资源" title="文档、版本与部署资源" />
          <Row className="project-resource-grid" gutter={[16, 16]}>
            {PROJECT_RESOURCE_LINKS.map((item, index) => (
              <Col key={item.title} md={8} sm={24} xs={24}>
                <Card className="project-resource-card" classNames={{ body: "project-card-body" }}>
                  <div className="project-card-heading">
                    <span className="project-capability-icon" aria-hidden>
                      {index === 0 ? <BookOutlined /> : index === 1 ? <FileTextOutlined /> : <CodeOutlined />}
                    </span>
                    <Typography.Title level={4}>{item.title}</Typography.Title>
                  </div>
                  <Typography.Paragraph className="project-card-detail">{item.description}</Typography.Paragraph>
                  <Button
                    className="project-resource-action"
                    href={item.href}
                    target="_blank"
                    rel="noreferrer"
                    type="link"
                    aria-label={`打开资源 · ${item.title}`}
                    icon={<RightOutlined aria-hidden />}
                    iconPlacement="end"
                  >
                    打开资源
                  </Button>
                </Card>
              </Col>
            ))}
          </Row>
        </section>
      </main>

      <footer className="project-home-footer">
        <Divider className="project-footer-rule" />
        <div className="project-footer-info">
          <span>
            {PROJECT_METADATA.name} v{PROJECT_METADATA.version}
          </span>
          <span>{PROJECT_METADATA.organization}</span>
        </div>
        <Space size={16} wrap>
          <a href={PROJECT_METADATA.repositoryUrl} target="_blank" rel="noreferrer">
            Gitea
          </a>
          <a href={PROJECT_METADATA.docsUrl}>文档</a>
          <a href={PROJECT_METADATA.releasesUrl} target="_blank" rel="noreferrer">
            Release
          </a>
        </Space>
      </footer>
    </Layout>
  );
}

function SectionHeading({ eyebrow, title, detail }: { eyebrow: string; title: string; detail?: string }) {
  return (
    <div className="project-section-heading">
      <span>{eyebrow}</span>
      <Typography.Title level={2}>{title}</Typography.Title>
      {detail && <Typography.Paragraph>{detail}</Typography.Paragraph>}
    </div>
  );
}

function MobileProjectHome() {
  return (
    <div data-feature="project-home" className="project-home project-mobile">
      <SafeArea position="top" />
      <header className="project-home-header">
        <a className="project-home-brand" href="#overview">
          <img alt="" src="/cageledger-icon.svg" />
          <span>{PROJECT_METADATA.name}</span>
        </a>
        <MobileTag fill="outline">v{PROJECT_METADATA.version}</MobileTag>
      </header>
      <main id="overview">
        <div className="project-hero-copy">
          <h1>{PROJECT_METADATA.productName}</h1>
          <p>{PROJECT_METADATA.summary}</p>
          <div className="project-mobile-links">
            <Button icon={<ActionIcon name="enter" />} href="/app" type="primary">
              进入系统
            </Button>
            <Button icon={<ActionIcon name="document" />} href={PROJECT_METADATA.docsUrl}>
              查看文档
            </Button>
          </div>
        </div>
        <MobileCard>
          <ProductScene mobile />
        </MobileCard>
        <section id="capabilities">
          <h2>核心能力</h2>
          <List>
            {capabilityItems.map((item) => (
              <List.Item
                key={item.title}
                prefix={
                  <span aria-hidden className="project-mobile-icon">
                    {item.icon}
                  </span>
                }
                description={item.detail}
              >
                {item.title}
              </List.Item>
            ))}
          </List>
        </section>
        <section id="workflow">
          <h2>工作流程</h2>
          <MobileCard>
            <MobileSteps direction="vertical" current={-1}>
              {workflowItems.map((item) => (
                <MobileSteps.Step key={item.title} title={item.title} description={item.content} />
              ))}
            </MobileSteps>
          </MobileCard>
        </section>
        <section id="resources">
          <h2>文档、版本与部署资源</h2>
          <List>
            {PROJECT_RESOURCE_LINKS.map((item) => (
              <List.Item key={item.title} description={item.description} arrowIcon={<RightOutlined aria-hidden />}>
                <a href={item.href} target="_blank" rel="noreferrer">
                  {item.title}
                </a>
              </List.Item>
            ))}
          </List>
        </section>
        <footer>
          <div>{PROJECT_METADATA.organization}</div>
          <div className="project-mobile-links">
            <a href={PROJECT_METADATA.repositoryUrl} target="_blank" rel="noreferrer">
              Gitea
            </a>
            <a href={PROJECT_METADATA.docsUrl}>文档</a>
            <a href={PROJECT_METADATA.releasesUrl} target="_blank" rel="noreferrer">
              Release
            </a>
          </div>
        </footer>
      </main>
      <SafeArea position="bottom" />
    </div>
  );
}

const cageStates = { active: "在用", reserved: "预留", empty: "空位" };
const sampleRack = [
  ["A1", "active"],
  ["A2", "active"],
  ["A3", "reserved"],
  ["A4", "empty"],
  ["B1", "empty"],
  ["B2", "active"],
  ["B3", "active"],
  ["B4", "active"],
  ["C1", "active"],
  ["C2", "empty"],
  ["C3", "reserved"],
  ["C4", "empty"],
] as const;

function ProductScene({ mobile = false }: { mobile?: boolean }) {
  return (
    <div className="project-demo" role="img" aria-label="笼架示意图，标明每个笼位的编号和在用、预留或空位状态">
      <div className="project-demo-head">
        <strong>
          <AppstoreOutlined aria-hidden /> 笼位状态
        </strong>
        {mobile ? <MobileTag fill="outline">示例笼架</MobileTag> : <Tag>示例笼架</Tag>}
      </div>
      <div className="project-demo-cages">
        {sampleRack.map(([code, status]) => (
          <div key={code} className={`project-demo-cage is-${status}`}>
            <strong>{code}</strong>
            <small>{cageStates[status]}</small>
          </div>
        ))}
      </div>
    </div>
  );
}
