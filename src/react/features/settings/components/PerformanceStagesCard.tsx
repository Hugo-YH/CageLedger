import { MobileScrollRegion } from "../../../components/ui/MobileScrollRegion";
import { Card, Space, Table, Typography } from "antd";

import type { SystemPerformance } from "../../../api/contracts";
import { HelpPopover } from "../../../components/ui/HelpPopover";
import { formatCount, formatMilliseconds } from "../systemStatus";

const labels: Record<string, string> = {
  "database.fetch": "结果取数",
  "payload.decode": "JSON 解码",
  "response.encode": "响应编码",
  "response.compress": "响应压缩",
  "cache.size": "缓存体积估算",
  "cache.wait": "缓存构建等待",
  "heavy.wait": "文档资源等待",
  "pdf.maintenance": "PDF 缓存维护",
};

export function PerformanceStagesCard({ performance }: { performance: SystemPerformance }) {
  const data = Object.entries(performance.stages ?? {})
    .filter(([key]) => key in labels)
    .map(([key, stage]) => ({ key, label: labels[key], ...stage }));
  const work = performance.documentWork;
  return (
    <Card
      title={
        <Space size={4}>
          处理阶段
          <HelpPopover label="处理阶段说明">取数与解码单独计时，各阶段包含不同数量的操作，其 P95 不相加。</HelpPopover>
        </Space>
      }
    >
      <MobileScrollRegion className="mobile-stages-table" label="处理阶段对照" hint="左右滑动查看完整表格">
        <Table
          size="small"
          pagination={false}
          rowKey="key"
          dataSource={data}
          locale={{ emptyText: "暂无处理阶段样本" }}
          columns={[
            { title: "阶段", dataIndex: "label" },
            { title: "累计次数", dataIndex: "operations", render: formatCount, align: "right" },
            { title: "P95", dataIndex: "p95Ms", render: formatMilliseconds, align: "right" },
          ]}
        />
      </MobileScrollRegion>
      {work && (
        <Typography.Paragraph type="secondary">
          文档处理：运行 {work.active}/{work.capacity}，等待 {work.waiting}，繁忙拒绝累计 {work.rejected} 次。
        </Typography.Paragraph>
      )}
    </Card>
  );
}
