import { formatPersonNames } from "../../../domain/personNames";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Collapse, Descriptions, Empty, Space, Tag, Typography } from "antd";
import { Modal } from "../../components/ui/Modal";
import { useAnimalInspectionDisplay } from "../../api/animalManagement";
import { useInspectionPdfDownload } from "./useInspectionPdfDownload";
import { PageSkeleton } from "../../components/WorkspaceUi";
import { formatDate } from "./inspectionListFormatting";
import { FINDING_STATUS_LABELS } from "./model";

export function InspectionDetailDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const query = useAnimalInspectionDisplay(id);
  const pdf = useInspectionPdfDownload();
  const conclusion = query.data?.conclusion;
  const outcomeSummary = conclusion?.modules ?? [];
  const abnormalities = outcomeSummary.flatMap((module) =>
    module.items.filter((item) => item.outcome === "abnormal").map((item) => ({ ...item, moduleName: module.name })),
  );
  const findingNames = new Map(query.data?.catalog.nodes.map(({ code, name }) => [code, name]));
  return (
    <Modal
      className="inspection-detail-modal"
      destroyOnHidden
      footer={
        <Button
          icon={<ActionIcon name="download" />}
          loading={Boolean(pdf.pendingId)}
          disabled={!query.isSuccess || !query.data}
          onClick={() => void pdf.download(id)}
        >
          导出 PDF
        </Button>
      }
      onCancel={onClose}
      open
      title="巡检记录详情"
      width={860}
    >
      {query.isPending ? <PageSkeleton compact label="巡检结论与处置记录" rows={4} variant="detail" /> : null}
      {pdf.failure && (
        <Alert
          type="error"
          title={pdf.failure.message}
          action={
            <Button disabled={!query.isSuccess || !query.data} onClick={() => void pdf.download(id)}>
              重试导出
            </Button>
          }
        />
      )}
      {query.isError || (query.isSuccess && !query.data) ? (
        <Alert
          action={
            <Button icon={<ActionIcon name="refresh" />} size="small" onClick={() => void query.refetch()}>
              重试
            </Button>
          }
          title="巡检记录详情加载失败"
          showIcon
          type="error"
        />
      ) : null}
      {query.data ? (
        <Space className="inspection-detail-content" orientation="vertical" size={16} style={{ width: "100%" }}>
          <Descriptions bordered column={{ xs: 1, sm: 2 }} size="small" title={query.data.item.roomName}>
            <Descriptions.Item label="巡检人">{query.data.item.createdByName}</Descriptions.Item>
            <Descriptions.Item label={query.data.item.submittedAt ? "提交时间" : "更新时间"}>
              {formatDate(query.data.item.submittedAt || query.data.item.updatedAt)}
            </Descriptions.Item>
            <Descriptions.Item label="巡检状态">
              {query.data.item.status === "draft" ? "草稿" : "已提交"}
            </Descriptions.Item>
            <Descriptions.Item label="标准版本">{query.data.item.catalogVersion}</Descriptions.Item>
            <Descriptions.Item label="IACUC">{query.data.item.snapshot.iacucs.join("、") || "-"}</Descriptions.Item>
            <Descriptions.Item label="项目负责人">
              {formatPersonNames(query.data.item.snapshot.pis.join("、")) || "-"}
            </Descriptions.Item>
            <Descriptions.Item label="品系">{query.data.item.snapshot.species.join("、") || "-"}</Descriptions.Item>
            <Descriptions.Item label="动物数量">{query.data.item.snapshot.animalCount}</Descriptions.Item>
          </Descriptions>
          <Card size="small" title="巡检结论概览">
            <Space orientation="vertical" size={8} style={{ width: "100%" }}>
              {conclusion ? (
                <Alert
                  title={conclusion.text}
                  showIcon
                  type={
                    conclusion.state === "normal" ? "success" : conclusion.state === "abnormal" ? "warning" : "info"
                  }
                />
              ) : null}
              {outcomeSummary.map((module) => {
                const normal = module.items.filter((item) => item.outcome === "normal").length;
                return (
                  <Space key={module.code} wrap>
                    <Typography.Text strong>{module.name}</Typography.Text>
                    <Tag>{module.items.length} 项已记录</Tag>
                    <Tag color="green">正常 {normal}</Tag>
                    <Tag color="red">异常 {module.items.length - normal}</Tag>
                  </Space>
                );
              })}
            </Space>
            {abnormalities.length ? (
              <Collapse
                items={[
                  {
                    key: "abnormalities",
                    label: `查看 ${abnormalities.length} 项异常登记`,
                    children: (
                      <Space orientation="vertical" size={8} style={{ width: "100%" }}>
                        {abnormalities.map((item) => (
                          <Space key={item.nodeCode} wrap>
                            <Tag>{item.moduleName}</Tag>
                            <Typography.Text>{item.name}</Typography.Text>
                            <Tag color="red">异常</Tag>
                            {item.subOption ? (
                              <Typography.Text type="secondary">{item.subOption}</Typography.Text>
                            ) : null}
                            {item.note ? <Typography.Text type="secondary">{item.note}</Typography.Text> : null}
                          </Space>
                        ))}
                      </Space>
                    ),
                  },
                ]}
              />
            ) : null}
          </Card>
          <Card size="small" title="异常与处置">
            {query.data.findings.length ? (
              <Space orientation="vertical" size={8} style={{ width: "100%" }}>
                {query.data.findings.map((finding) => (
                  <div key={finding.id} className="inspection-finding-row">
                    <div>
                      <Typography.Text strong>{findingNames.get(finding.nodeCode) || finding.nodeCode}</Typography.Text>
                      <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
                        {finding.statusLabel || FINDING_STATUS_LABELS[finding.status]} ·{" "}
                        {finding.actionNote || "待补充处置措施"}
                      </Typography.Paragraph>
                      {finding.locationHint ? <div>定位 {finding.locationHint}</div> : null}
                      {finding.recheckDueAt ? <div>复查日期 {formatDate(finding.recheckDueAt)}</div> : null}
                    </div>
                    {finding.attachmentCount ? <Tag>{finding.attachmentCount} 张照片</Tag> : null}
                  </div>
                ))}
              </Space>
            ) : (
              <Empty
                description={
                  query.data.item.status === "draft" ? "巡检草稿尚未生成异常处置项" : "本次巡检未生成异常处置项"
                }
                image={Empty.PRESENTED_IMAGE_SIMPLE}
              />
            )}
          </Card>
        </Space>
      ) : null}
    </Modal>
  );
}
