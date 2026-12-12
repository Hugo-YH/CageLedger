import { Alert, Collapse, Empty, Flex, Typography } from "antd";
import { useMemo, useState } from "react";
import type { InspectionModuleCode } from "../../api/contracts";
import { useAnimalInspectionCatalog } from "../../api/animalManagement";
import { PageSkeleton, PageState } from "../../components/WorkspaceUi";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { Drawer } from "../../components/ui/Drawer";
import { ResponsiveInput } from "../../components/ui/ResponsiveInput";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { abnormalAnimalBodyRegions, groupedItems } from "./model";

export type PublishedModule = { code: InspectionModuleCode; name: string; version: string };

/** Fetch only on demand and keep the version selected by the reader throughout the drawer session. */
export function InspectionPublishedItems({ module, onClose }: { module: PublishedModule; onClose: () => void }) {
  const catalog = useAnimalInspectionCatalog(module.version);
  const [query, setQuery] = useState("");
  const groups = useMemo(() => {
    const nodes = catalog.data?.nodes ?? [];
    if (module.code === "abnormalAnimalAssessment") {
      return abnormalAnimalBodyRegions(nodes).flatMap((region) =>
        region.groups.map((group) => ({ title: `${region.name} / ${group.name}`, items: group.items })),
      );
    }
    return groupedItems(nodes, module.code).map(([title, items]) => ({ title, items }));
  }, [catalog.data, module.code]);
  const search = query.trim().toLowerCase();
  const matches = groups
    .map(({ title, items }) => ({
      title,
      items: items.filter((node) => `${title} ${node.name} ${node.code}`.toLowerCase().includes(search)),
    }))
    .filter((group) => group.items.length);
  const count = matches.reduce((sum, group) => sum + group.items.length, 0);

  return (
    <Drawer
      open
      onClose={onClose}
      title={`${module.name} · 巡检条目`}
      size={640}
      classNames={{ body: "inspection-published-body" }}
    >
      <Typography.Text type="secondary">目录版本 {module.version}</Typography.Text>
      {catalog.isPending ? (
        <PageSkeleton label="巡检条目" variant="detail" compact />
      ) : !catalog.data || catalog.data.version.version !== module.version ? (
        <PageState title="巡检条目加载失败" retry={() => void catalog.refetch()} />
      ) : (
        <>
          {catalog.isError && (
            <Alert
              type="error"
              showIcon
              title="巡检条目更新失败，暂显示上次结果"
              action={
                <Button loading={catalog.isFetching} onClick={() => void catalog.refetch()}>
                  重试
                </Button>
              }
            />
          )}
          <ResponsiveInput
            aria-label="查找巡检条目"
            placeholder="输入分类、条目名称或编号"
            prefix={<ActionIcon name="search" />}
            allowClear
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Typography.Text aria-live="polite">共 {count} 个巡检条目</Typography.Text>
          <div className="inspection-published-list" key={search}>
            {matches.length ? (
              <Collapse
                size="small"
                defaultActiveKey={search ? matches.map(({ title }) => title) : [matches[0].title]}
                items={matches.map(({ title, items }) => ({
                  key: title,
                  label: `${title} · ${items.length} 项`,
                  children: items.map((node) => (
                    <Flex key={node.code} vertical gap={4} className="inspection-published-item">
                      <Flex align="center" wrap gap={8}>
                        <Typography.Text strong>{node.name}</Typography.Text>
                        <Typography.Text type="secondary" code>
                          {node.code}
                        </Typography.Text>
                      </Flex>
                      {node.description && <Typography.Text type="secondary">{node.description}</Typography.Text>}
                    </Flex>
                  )),
                }))}
              />
            ) : (
              <Empty description={search ? "没有匹配的巡检条目" : "暂无巡检条目"} />
            )}
          </div>
        </>
      )}
    </Drawer>
  );
}
