import { useOperationFeedback } from "../../../hooks/useOperationFeedback";
import { formatPersonNames } from "../../../../domain/personNames";
import { BarChartOutlined, CalendarOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { Alert, Card, Collapse, Flex, Skeleton, Space, Statistic, Tag, Typography } from "antd";
import { useMemo, useRef, useState } from "react";

import type { IntakeBatchListItem } from "../../../api/contracts";
import { ApiError } from "../../../api/client";
import { useIntakeStatistics } from "../../../api/intakeStatistics";
import {
  buildIntakeStatistics,
  intakeStatisticsAnimals,
  intakeStatisticsCages,
  intakeStatisticsDate,
  intakeStatisticsPersonName,
  intakeStatisticsText,
  type IntakeStatisticsPerson,
} from "../../../../domain/intakeStatistics";
import { IntakeRoomComparison } from "./IntakeRoomComparison";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { HelpPopover, Modal, ModalPresence } from "../../../components/ui";
import { useLatestRequest } from "../../../hooks/useLatestRequest";
import { copyTextToClipboard } from "../../../utils/clipboard";

export function IntakeStatistics({
  snapshot,
  onClose,
}: {
  snapshot: IntakeBatchListItem[] | null;
  onClose: () => void;
}) {
  return (
    <ModalPresence>{snapshot ? <IntakeStatisticsModal items={snapshot} onClose={onClose} /> : null}</ModalPresence>
  );
}

function IntakeStatisticsModal({ items, onClose }: { items: IntakeBatchListItem[]; onClose: () => void }) {
  const query = useIntakeStatistics(items);
  const report = useMemo(() => buildIntakeStatistics(query.data || []), [query.data]);
  const unavailable = !query.isSuccess || query.fetchStatus !== "idle";
  const selectionChanged = query.error instanceof ApiError && [404, 409].includes(query.error.status);
  const unresolved = query.data?.some(({ reporting }) => reporting.issue);
  const { message } = useOperationFeedback();
  const latest = useLatestRequest();
  const copying = useRef(false);
  const [copyPending, setCopyPending] = useState(false);

  async function copyReport() {
    if (copying.current || unavailable) return;
    copying.current = true;
    setCopyPending(true);
    const isCurrent = latest.begin();
    try {
      const copied = await copyTextToClipboard(intakeStatisticsText(report));
      if (!isCurrent()) return;
      if (copied) void message.success("接收简报已复制");
      else void message.error("复制失败，请允许浏览器访问剪贴板后重试。");
    } finally {
      copying.current = false;
      if (isCurrent()) setCopyPending(false);
    }
  }

  return (
    <Modal
      open
      centered
      width={760}
      title={
        <Space role="group" aria-label="接收批次统计">
          <BarChartOutlined aria-hidden />
          <span>接收批次统计</span>
          <HelpPopover label="接收批次统计说明">
            <Space orientation="vertical">
              <Typography.Text>
                按预约接收日期、饲养间和项目负责人汇总，直接取材单独统计。笼数以最终笼卡张数为准。项目负责人以项目汇总表为准。
              </Typography.Text>
              <Typography.Text>
                接收简报以预约接收日期的下一周周一为预计转入日，列出伦理、品系、只数和笼数，略去批次数量。直接取材按原预约日期单列，注明不转入饲养间。
              </Typography.Text>
            </Space>
          </HelpPopover>
        </Space>
      }
      onCancel={onClose}
      footer={
        <Flex className="intake-statistics-footer" align="center" justify="space-between" gap={12} wrap>
          <Typography.Text type="secondary">仅统计本次勾选的 {items.length} 批</Typography.Text>
          <Space>
            <Button onClick={onClose}>关闭</Button>
            <Button
              type="primary"
              icon={<ActionIcon name="copy" />}
              disabled={unavailable}
              loading={copyPending}
              onClick={() => void copyReport()}
            >
              复制接收简报
            </Button>
          </Space>
        </Flex>
      }
    >
      <div data-feature="intake" className="intake-statistics">
        {query.isPending ? (
          <div role="status" aria-label="正在读取接收统计数据">
            <Typography.Paragraph>正在读取接收统计数据…</Typography.Paragraph>
            <Skeleton active paragraph={{ rows: 5 }} />
          </div>
        ) : query.isError ? (
          <Alert
            type="error"
            showIcon
            title="无法读取接收统计数据"
            description={query.error.message}
            action={selectionChanged ? undefined : <Button onClick={() => void query.refetch()}>重试</Button>}
          />
        ) : (
          <>
            <div className="intake-statistics-overview">
              <Card size="small" className="intake-statistics-metric intake-statistics-metric-primary">
                <Statistic
                  title={report.unknownCages ? "已确定饲养笼数" : "饲养笼数"}
                  value={report.cages}
                  suffix="笼"
                />
                <Typography.Text type="secondary">
                  {report.unknownCages ? `另有 ${report.unknownCages} 批笼数待确认` : "按最终笼卡张数统计"}
                </Typography.Text>
              </Card>
              <Card size="small" className="intake-statistics-metric">
                <Statistic title="已选批次" value={report.batches} suffix="批" />
                <Typography.Text type="secondary">共 {report.days.length} 个接收日期分组</Typography.Text>
              </Card>
              <Card size="small" className="intake-statistics-metric">
                <Statistic title="直接取材" value={report.animals} suffix="只" />
                <Typography.Text type="secondary">
                  {report.samplingBatches} 批 · 不计笼数{report.unknownAnimals ? " · 数量待确认" : ""}
                </Typography.Text>
              </Card>
            </div>
            {report.issues.length ? (
              <Alert
                type="warning"
                showIcon
                title={`有 ${report.issues.length} 批信息待确认`}
                description="这些批次仍在下方列出；未确定的笼数或只数不计入已知合计。"
                action={
                  unresolved ? (
                    <Button
                      size="small"
                      icon={<ActionIcon name="refresh" />}
                      loading={query.isFetching}
                      onClick={() => void query.refetch()}
                    >
                      重新查询
                    </Button>
                  ) : undefined
                }
              />
            ) : null}
            {query.isFetching ? <Typography.Text role="status">正在重新读取接收统计数据…</Typography.Text> : null}
            <IntakeRoomComparison days={report.days} />
            {report.days.map((day) => (
              <Card
                key={day.date}
                size="small"
                className="intake-statistics-day"
                title={
                  <Flex align="center" justify="space-between" gap={8} wrap>
                    <Space>
                      <CalendarOutlined aria-hidden />
                      <span>{intakeStatisticsDate(day.date)}</span>
                    </Space>
                    <Typography.Text className="intake-statistics-count">{intakeStatisticsCages(day)}</Typography.Text>
                  </Flex>
                }
              >
                {day.rooms.map((room) => (
                  <section
                    key={room.name}
                    className="intake-statistics-room"
                    aria-label={`${intakeStatisticsDate(day.date)} ${room.name}`}
                  >
                    <Flex
                      className="intake-statistics-room-heading"
                      align="center"
                      justify="space-between"
                      gap={8}
                      wrap
                    >
                      <Typography.Text strong>{room.name}</Typography.Text>
                      <Typography.Text strong className="intake-statistics-count">
                        {intakeStatisticsCages(room)}
                      </Typography.Text>
                    </Flex>
                    <PeopleRows people={room.people} />
                  </section>
                ))}
                {day.samplingBatches ? (
                  <section className="intake-statistics-room" aria-label={`${intakeStatisticsDate(day.date)} 直接取材`}>
                    <Flex
                      className="intake-statistics-room-heading"
                      align="center"
                      justify="space-between"
                      gap={8}
                      wrap
                    >
                      <Space>
                        <Tag color="blue">直接取材</Tag>
                        <Typography.Text type="secondary">无需笼卡</Typography.Text>
                      </Space>
                      <Typography.Text strong className="intake-statistics-count">
                        {day.samplingBatches} 批 · {intakeStatisticsAnimals(day)}
                      </Typography.Text>
                    </Flex>
                    <PeopleRows people={day.sampling} sampling />
                  </section>
                ) : null}
              </Card>
            ))}
            {report.issues.length ? (
              <Collapse
                size="small"
                items={[
                  {
                    key: "issues",
                    label: `查看待确认明细（${report.issues.length} 批）`,
                    children: (
                      <ul className="intake-statistics-issues">
                        {report.issues.map((issue) => (
                          <li key={issue.id}>
                            <Typography.Text strong>{issue.batchNo}</Typography.Text>
                            <Typography.Text type="secondary"> · {issue.iacuc || "IACUC 未填写"}</Typography.Text>
                            <div>{issue.reasons.join("；")}</div>
                          </li>
                        ))}
                      </ul>
                    ),
                  },
                ]}
              />
            ) : null}
          </>
        )}
      </div>
    </Modal>
  );
}

function PeopleRows({ people, sampling = false }: { people: IntakeStatisticsPerson[]; sampling?: boolean }) {
  return (
    <ul className="intake-statistics-people">
      {people.map((person) => (
        <li key={person.key}>
          <Typography.Text type={person.pi ? undefined : "warning"} className="intake-statistics-person-name">
            {person.pi ? formatPersonNames(person.pi) : intakeStatisticsPersonName(person)}
          </Typography.Text>
          <span className="intake-statistics-person-total">
            <Typography.Text type="secondary">{person.batches} 批</Typography.Text>
            <Typography.Text strong className="intake-statistics-count">
              {sampling ? intakeStatisticsAnimals(person) : intakeStatisticsCages(person)}
            </Typography.Text>
          </span>
        </li>
      ))}
    </ul>
  );
}
