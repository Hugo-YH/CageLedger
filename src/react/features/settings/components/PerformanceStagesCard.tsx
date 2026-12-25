import { useState } from "react";
import { MobileScrollRegion } from "../../../components/ui/MobileScrollRegion";
import { ResponsivePagination } from "../../../components/ui/ResponsivePagination";
import { Card, Space, Table, Typography } from "antd";

import type { SystemPerformance } from "../../../api/contracts";
import { HelpPopover } from "../../../components/ui/HelpPopover";
import stageLabels from "../performanceStageLabels.json";
import { formatCount, formatMilliseconds } from "../systemStatus";

const pageSize = 10;
const labels: Readonly<Record<string, string>> = stageLabels;

export function PerformanceStagesCard({ performance }: { performance: SystemPerformance }) {
  const [page, setPage] = useState(1);
  const data = Object.entries(performance.stages ?? {})
    .filter(([key]) => Object.hasOwn(labels, key))
    .map(([key, stage]) => ({ key, label: labels[key], ...stage }))
    .sort((a, b) => (b.p95Ms ?? -1) - (a.p95Ms ?? -1));
  const current = Math.max(1, Math.min(page, Math.ceil(data.length / pageSize)));
  const work = performance.documentWork;
  return (
    <Card
      title={
        <Space size={4}>
          处理阶段
          <HelpPopover label="处理阶段说明">
            按 P95 从高到低排列。阶段可能重叠，取数与解码单独计时，各阶段的 P95 不相加。
          </HelpPopover>
        </Space>
      }
    >
      <MobileScrollRegion className="mobile-stages-table" label="处理阶段对照" hint="左右滑动查看完整表格">
        <Table
          size="small"
          pagination={false}
          rowKey="key"
          dataSource={data.slice((current - 1) * pageSize, current * pageSize)}
          locale={{ emptyText: "暂无处理阶段样本" }}
          columns={[
            { title: "阶段", dataIndex: "label" },
            { title: "累计次数", dataIndex: "operations", render: formatCount, align: "right" },
            { title: "P95", dataIndex: "p95Ms", render: formatMilliseconds, align: "right" },
          ]}
        />
      </MobileScrollRegion>
      {data.length > pageSize && (
        <ResponsivePagination
          current={current}
          pageSize={pageSize}
          total={data.length}
          showLessItems
          showSizeChanger={false}
          size="small"
          onChange={setPage}
        />
      )}
      {work && (
        <Typography.Paragraph type="secondary">
          文档处理：运行 {work.active}/{work.capacity}，等待 {work.waiting}，繁忙拒绝累计 {work.rejected} 次。
        </Typography.Paragraph>
      )}
    </Card>
  );
}
