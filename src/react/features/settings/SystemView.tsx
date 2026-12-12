import { MobileScrollRegion } from "../../components/ui/MobileScrollRegion";
import { SettingsPanel } from "./components/SettingsPanel";
import { ResponsiveSelector as Selector } from "../../components/ui/ResponsiveSelector";
import { List } from "antd-mobile";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { PerformanceStagesCard } from "./components/PerformanceStagesCard";
import {
  ApiOutlined,
  BgColorsOutlined,
  BookOutlined,
  CodeOutlined,
  DatabaseOutlined,
  DownloadOutlined,
  FilePdfOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { useState, type ReactNode } from "react";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Flex, Progress, Segmented, Skeleton, Space, Statistic, Tag, Typography } from "antd";

import {
  useSystemEnvironment,
  useSystemInfo,
  useSystemPerformanceHistory,
  useSystemUpdate,
} from "../../api/administration";
import type { SessionUser, SystemEnvironment, SystemPerformance, SystemRequestBreakdown } from "../../api/contracts";
import { CommandBar, HelpPopover } from "../../components/ui";
import { MobilePage } from "../../components/ui/MobilePage";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useUiDispatch, useUiState, type WorkspaceView } from "../../state/ui";
import {
  cacheCapacityPercent,
  cacheHealth,
  cacheLookups,
  databaseHealth,
  formatCount,
  formatDuration,
  formatMilliseconds,
  formatPercent,
  pdfCacheCapacityPercent,
  pdfHealth,
  requestHealth,
  runtimeHealth,
  type RuntimeHealth,
} from "./systemStatus";

const CERTIFICATE_DOWNLOAD_URL = "/docs/cageledger.crt";
const REFRESH_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

export function SystemView({ user, navigate }: { user: SessionUser; navigate: (view: WorkspaceView) => void }) {
  const isMobile = useIsMobileLayout();
  const ui = useUiState();
  const dispatch = useUiDispatch();
  const info = useSystemInfo();
  const environment = useSystemEnvironment(user.role === "admin");
  const performanceHistory = useSystemPerformanceHistory(24, user.role === "admin");
  const [checkEnabled, setCheckEnabled] = useState(false);
  const update = useSystemUpdate(checkEnabled && user.role === "admin");

  const content = (
    <div className="system-status-page" data-feature="administration" data-ui="system-status-page">
      <SystemStatusToolbar
        environment={environment.isError ? undefined : environment.data}
        info={info}
        isAdmin={user.role === "admin"}
        onCheckUpdate={() => {
          if (checkEnabled) void update.refetch();
          else setCheckEnabled(true);
        }}
        updateLoading={update.isFetching}
        onBack={isMobile ? () => navigate("rooms") : undefined}
      />
      {checkEnabled ? <UpdateCard update={update} /> : null}
      {user.role === "admin" ? (
        <RuntimeDashboard environment={environment} performanceHistory={performanceHistory} />
      ) : (
        <Alert
          description="当前账号可以查看版本、文档、客户端证书和本机界面设置。请求、缓存与 SQLite 运行指标仅向系统管理员开放。"
          showIcon
          title="运行指标由管理员维护"
          type="info"
        />
      )}
      <div className="system-tools-grid">
        <ClientToolsCard />
        <AppearanceCard onThemeChange={(theme) => dispatch({ type: "set-theme", theme })} theme={ui.theme} />
      </div>
    </div>
  );

  return (
    <MobilePage
      titleInToolbar
      onBack={() => navigate("rooms")}
      title="关于系统"
      titleAsHeading={false}
      feature="administration"
      desktop={
        isMobile
          ? undefined
          : { className: "workspace-view system-workspace", bodyClassName: "workspace-body system-workspace-body" }
      }
    >
      {content}
    </MobilePage>
  );
}

function SystemStatusToolbar({
  environment,
  info,
  isAdmin,
  onCheckUpdate,
  updateLoading,
  onBack,
}: {
  environment?: SystemEnvironment;
  info: ReturnType<typeof useSystemInfo>;
  isAdmin: boolean;
  onCheckUpdate: () => void;
  updateLoading: boolean;
  onBack?: () => void;
}) {
  const health = environment ? runtimeHealth(environment) : null;
  return (
    <>
      <CommandBar
        ariaLabel="系统信息操作"
        context={
          <>
            <HelpPopover label="系统状态说明">
              {isAdmin
                ? "查看当前服务进程的请求、缓存与 SQLite 运行状态，并从异常信号直接定位需要处理的部分。"
                : "查看 CageLedger 版本、使用文档、客户端证书与本机界面设置。"}
            </HelpPopover>
            <Space size={8} wrap>
              {info.data ? (
                <Tag color="blue">
                  {info.data.version}
                  {info.data.build ? ` · Build ${info.data.build}` : ""}
                </Tag>
              ) : null}
              {isAdmin && health ? <HealthTag health={health} /> : null}
            </Space>
          </>
        }
        title="系统状态"
        actions={
          onBack ? (
            <Button icon={<ActionIcon name="back" />} onClick={onBack}>
              返回房间管理
            </Button>
          ) : null
        }
        responsiveActions={
          isAdmin
            ? [
                {
                  key: "check-update",
                  label: "检查更新",
                  icon: <ActionIcon name="refresh" />,
                  loading: updateLoading,
                  onClick: onCheckUpdate,
                },
              ]
            : []
        }
        lowFrequencyActions={[
          {
            key: "docs",
            label: "项目文档",
            icon: <BookOutlined aria-hidden />,
            onClick: () => window.location.assign("/docs/"),
          },
          {
            icon: <ActionIcon name="history" />,
            key: "releases",
            label: "更新记录",
            onClick: () => window.location.assign("/docs/releases/"),
          },
          ...(info.data?.repositoryUrl
            ? [
                {
                  key: "repository",
                  label: "Gitea 仓库",
                  icon: <CodeOutlined aria-hidden />,
                  onClick: () => window.open(info.data?.repositoryUrl, "_blank", "noopener,noreferrer"),
                },
              ]
            : []),
        ]}
      />
      {info.isPending ? (
        <Skeleton active className="system-info-skeleton" paragraph={{ rows: 1 }} title={false} />
      ) : null}
      {info.isError ? (
        <Alert
          action={
            <Button icon={<ActionIcon name="refresh" />} onClick={() => void info.refetch()} size="small">
              重试
            </Button>
          }
          description={info.error.message}
          showIcon
          title="版本信息暂时不可用"
          type="warning"
        />
      ) : null}
    </>
  );
}

function RetryRead({ loading, retry }: { loading: boolean; retry: () => void }) {
  return (
    <Button icon={<ActionIcon name="refresh" />} loading={loading} onClick={retry} size="small">
      重新读取
    </Button>
  );
}

function RuntimeDashboard({
  environment,
  performanceHistory,
}: {
  environment: ReturnType<typeof useSystemEnvironment>;
  performanceHistory: ReturnType<typeof useSystemPerformanceHistory>;
}) {
  if (environment.isPending) {
    return (
      <Card aria-busy="true" className="system-runtime-loading">
        <Skeleton active paragraph={{ rows: 8 }} title={{ width: "34%" }} />
      </Card>
    );
  }
  if (!environment.data) {
    return (
      <Alert
        action={<RetryRead loading={environment.isFetching} retry={() => void environment.refetch()} />}
        description={environment.error?.message || "未返回运行状态"}
        showIcon
        title="运行状态获取失败"
        type="error"
      />
    );
  }

  const data = environment.data;
  const performance = data.performance;
  const overall = runtimeHealth(data);
  const cache = cacheHealth(performance);
  const requests = requestHealth(performance);
  const database = databaseHealth(data);
  const pdf = pdfHealth(performance);

  return (
    <section aria-label="当前服务进程" className="system-runtime-section">
      <CommandBar
        ariaLabel="当前服务进程"
        context={
          <Typography.Text className="system-refresh-time" type="secondary">
            更新于 {formatRefreshTime(environment.dataUpdatedAt)}
          </Typography.Text>
        }
        description="自本次启动以来累计；延迟统计最多保留最近 512 个样本"
        title="当前服务进程"
        titleSize="section"
        actions={
          <Button
            icon={<ActionIcon name="refresh" />}
            loading={environment.isFetching}
            onClick={() => void environment.refetch()}
          >
            刷新状态
          </Button>
        }
      />

      {environment.isError && (
        <Alert
          type="warning"
          showIcon
          title="运行状态刷新失败，以下为上次读取的结果"
          description={environment.error.message}
        />
      )}
      <div aria-live="polite" className="system-pulse-strip">
        <PulseTile health={overall} icon={<ThunderboltOutlined aria-hidden />} label="服务状态" value={overall.label} />
        <PulseTile health={cache} label="缓存命中率" value={formatPercent(performance.cache.hitRate)} />
        <PulseTile health={requests} label="HTTP P95" value={formatMilliseconds(performance.requests.p95Ms)} />
        <PulseTile health={database} label="SQLite P95" value={formatMilliseconds(performance.database.p95Ms)} />
        <PulseTile health={pdf} label="PDF 队列" value={formatCount(performance.pdf.jobs.active)} />
        <PulseTile
          health={{ detail: "本次进程", label: "运行时长", tone: "default" }}
          label="运行时长"
          value={formatDuration(performance.uptimeSeconds)}
        />
      </div>

      <div className="system-diagnostics-grid">
        <CacheCard performance={performance} />
        <RequestCard performance={performance} />
        <DatabaseCard environment={data} />
        <PdfCard performance={performance} />
      </div>
      <RequestBreakdownCard performance={performance} />
      <PerformanceStagesCard performance={performance} />
      <PerformanceHistoryCard history={performanceHistory} />
    </section>
  );
}

function PerformanceHistoryCard({ history }: { history: ReturnType<typeof useSystemPerformanceHistory> }) {
  if (history.isPending) {
    return (
      <Card aria-busy="true" className="system-history-card">
        <Skeleton active paragraph={{ rows: 2 }} title={{ width: "28%" }} />
      </Card>
    );
  }
  if (!history.data) {
    return (
      <Alert
        action={<RetryRead loading={history.isFetching} retry={() => void history.refetch()} />}
        description={history.error?.message || "未返回历史性能记录"}
        showIcon
        title="性能历史读取失败"
        type="warning"
      />
    );
  }
  const { items, intervalSeconds, retentionDays } = history.data;
  const latest = items.at(-1);
  const peakRequestP95 = items.reduce<number | null>(
    (peak, item) =>
      item.requestP95Ms !== null && (peak === null || item.requestP95Ms > peak) ? item.requestP95Ms : peak,
    null,
  );
  const requestCount = items.reduce((total, item) => total + item.requestCount, 0);
  return (
    <Card className="system-history-card">
      <CommandBar
        ariaLabel="最近 24 小时性能记录"
        description={`每 ${Math.round(intervalSeconds / 60)} 分钟汇总一次，最长保留 ${retentionDays} 天`}
        title="最近 24 小时性能记录"
        titleSize="section"
        actions={
          <Button
            icon={<ActionIcon name="refresh" />}
            loading={history.isFetching}
            onClick={() => void history.refetch()}
          >
            刷新历史
          </Button>
        }
      />
      {history.isError && (
        <Alert
          type="warning"
          showIcon
          title="性能历史刷新失败，以下为上次读取的结果"
          description={history.error.message}
        />
      )}
      <div aria-live="polite" className="system-history-summary">
        <Statistic title="已记录周期" value={formatCount(items.length)} />
        <Statistic title="周期内请求" value={formatCount(requestCount)} />
        <Statistic title="HTTP P95 峰值" value={formatMilliseconds(peakRequestP95)} />
        <Statistic title="最新 SQLite P95" value={formatMilliseconds(latest?.databaseP95Ms ?? null)} />
      </div>
      <Typography.Text type="secondary">
        {latest
          ? `最近记录：${formatObservedTime(latest.observedAt)}；历史记录用于比较版本升级和优化前后的变化。`
          : "服务启动后会立即写入基线，后续记录按设定周期追加。"}
      </Typography.Text>
    </Card>
  );
}

function PulseTile({
  health,
  icon,
  label,
  value,
}: {
  health: RuntimeHealth;
  icon?: ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="system-pulse-tile" data-tone={health.tone}>
      <div className="system-pulse-label">
        <span aria-hidden className="system-status-dot" />
        {icon}
        <span>{label}</span>
      </div>
      <strong>{value}</strong>
      <span className="system-pulse-detail">{health.detail}</span>
    </div>
  );
}

function CacheCard({ performance }: { performance: SystemPerformance }) {
  const health = cacheHealth(performance);
  const capacity = cacheCapacityPercent(performance);
  return (
    <DiagnosticCard
      extra={<HealthTag health={health} />}
      icon={<ThunderboltOutlined aria-hidden />}
      subtitle="命中率包含命中、未命中和过期读取"
      title="数据缓存"
    >
      <Statistic title="命中率" value={formatPercent(performance.cache.hitRate)} />
      <div className="system-capacity-block">
        <Flex justify="space-between">
          <Typography.Text type="secondary">缓存容量</Typography.Text>
          <Typography.Text>{`${performance.cache.entries} / ${performance.cache.capacity}`}</Typography.Text>
        </Flex>
        <Progress aria-label="缓存容量占用" percent={capacity} showInfo={false} size="small" />
      </div>
      <MetricRows
        items={[
          ["缓存读取", formatCount(cacheLookups(performance))],
          ["命中", formatCount(performance.cache.hits)],
          ["未命中", formatCount(performance.cache.misses)],
          ["过期", formatCount(performance.cache.expirations)],
          ["容量淘汰", formatCount(performance.cache.evictions)],
        ]}
      />
    </DiagnosticCard>
  );
}

function RequestCard({ performance }: { performance: SystemPerformance }) {
  const health = requestHealth(performance);
  return (
    <DiagnosticCard
      extra={<HealthTag health={health} />}
      icon={<ApiOutlined aria-hidden />}
      subtitle="包含 API、页面和静态资源请求"
      title="HTTP 请求"
    >
      <Statistic title="P95 响应时间" value={formatMilliseconds(performance.requests.p95Ms)} />
      <MetricRows
        items={[
          ["请求总数", formatCount(performance.requests.total)],
          ["延迟样本", formatCount(performance.requests.sampleCount)],
          ["P50", formatMilliseconds(performance.requests.p50Ms)],
          ["最大耗时", formatMilliseconds(performance.requests.maxMs)],
          ["慢请求", formatCount(performance.requests.slow)],
        ]}
      />
    </DiagnosticCard>
  );
}

function RequestBreakdownCard({ performance }: { performance: SystemPerformance }) {
  const items = performance.requests.breakdown.slice(0, 8);
  return (
    <Card
      className="system-request-breakdown-card"
      title={
        <SectionTitle
          icon={<ApiOutlined aria-hidden />}
          subtitle="资源级聚合不记录查询参数、业务 ID、用户名、请求内容或 SQL；应用 P95 不含响应写入等待。"
          title="请求分布"
        />
      }
    >
      {items.length === 0 ? (
        <Typography.Text type="secondary">尚无可分析的 HTTP 请求样本。</Typography.Text>
      ) : (
        <MobileScrollRegion
          className="system-request-breakdown-scroll"
          label="请求分布对照"
          hint="左右滑动查看完整表格"
        >
          <table aria-label="HTTP 请求分布" className="system-request-breakdown-table">
            <thead>
              <tr>
                <th scope="col">类别与资源</th>
                <th scope="col">请求总数</th>
                <th scope="col">慢请求</th>
                <th scope="col">应用 P95</th>
                <th scope="col">端到端 P95</th>
                <th scope="col">响应体积</th>
                <th scope="col">错误</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <RequestBreakdownRow item={item} key={`${item.category}-${item.route}`} />
              ))}
            </tbody>
          </table>
        </MobileScrollRegion>
      )}
    </Card>
  );
}

function RequestBreakdownRow({ item }: { item: SystemRequestBreakdown }) {
  return (
    <tr>
      <th scope="row">
        <span className="system-request-route">
          <Tag className="system-request-category" color="blue">
            {requestCategoryLabel(item.category)}
          </Tag>
          <code>{item.route}</code>
        </span>
      </th>
      <td>{formatCount(item.total)}</td>
      <td>{formatCount(item.slow)}</td>
      <td>{formatMilliseconds(item.applicationP95Ms)}</td>
      <td>{formatMilliseconds(item.p95Ms)}</td>
      <td>{formatBytes(item.responseBytes)}</td>
      <td>{formatCount(item.errors)}</td>
    </tr>
  );
}

function requestCategoryLabel(category: SystemRequestBreakdown["category"]) {
  return { api: "API", download: "下载", page: "页面", static: "静态" }[category];
}

function DatabaseCard({ environment }: { environment: SystemEnvironment }) {
  const health = databaseHealth(environment);
  const { database, performance } = environment;
  return (
    <DiagnosticCard
      extra={<HealthTag health={health} />}
      icon={<DatabaseOutlined aria-hidden />}
      subtitle="SQLite 连接操作与锁状态"
      title="SQLite"
    >
      <Statistic title="P95 操作时间" value={formatMilliseconds(performance.database.p95Ms)} />
      <MetricRows
        items={[
          ["操作总数", formatCount(performance.database.operations)],
          ["P50", formatMilliseconds(performance.database.p50Ms)],
          ["最大耗时", formatMilliseconds(performance.database.maxMs)],
          ["慢操作", formatCount(performance.database.slowOperations)],
          ["锁错误", formatCount(performance.database.lockErrors)],
          ["数据库", `${database.journalMode || "未知模式"} · ${formatBytes(database.sizeBytes)}`],
        ]}
      />
    </DiagnosticCard>
  );
}

function PdfCard({ performance }: { performance: SystemPerformance }) {
  const health = pdfHealth(performance);
  const { cache, jobs, renderer } = performance.pdf;
  return (
    <DiagnosticCard
      extra={<HealthTag health={health} />}
      icon={<FilePdfOutlined aria-hidden />}
      subtitle="后台队列、Chromium 渲染与磁盘缓存"
      title="PDF 生成"
    >
      <Statistic title="P95 生成时间" value={formatMilliseconds(renderer.p95Ms)} />
      <div className="system-capacity-block">
        <Flex justify="space-between">
          <Typography.Text type="secondary">PDF 缓存容量</Typography.Text>
          <Typography.Text>{`${formatBytes(cache.sizeBytes)} / ${formatBytes(cache.capacityBytes)}`}</Typography.Text>
        </Flex>
        <Progress
          aria-label="PDF 缓存容量占用"
          percent={pdfCacheCapacityPercent(performance)}
          showInfo={false}
          size="small"
        />
      </div>
      <MetricRows
        items={[
          ["当前任务", `${jobs.active} 个（等待 ${jobs.queued} · 生成 ${jobs.rendering}）`],
          ["后台预热", `${jobs.backgroundQueued} 个等待`],
          ["渲染队列", `${renderer.queueDepth} 个等待${renderer.active ? " · 正在生成" : ""}`],
          ["缓存命中率", formatPercent(cache.hitRate)],
          ["缓存文件", `${formatCount(cache.entries)} 份`],
          ["平均生成时间", formatMilliseconds(renderer.averageMs)],
          ["生成完成", `${formatCount(renderer.completed)} 份`],
          ["失败 / 超时", `${formatCount(renderer.failures)} / ${formatCount(renderer.timeouts)}`],
        ]}
      />
    </DiagnosticCard>
  );
}

function DiagnosticCard({
  children,
  extra,
  icon,
  subtitle,
  title,
}: {
  children: ReactNode;
  extra: ReactNode;
  icon: ReactNode;
  subtitle: string;
  title: string;
}) {
  return (
    <SettingsPanel
      className="system-diagnostic-card"
      extra={extra}
      title={<SectionTitle icon={icon} subtitle={subtitle} title={title} />}
    >
      {children}
    </SettingsPanel>
  );
}

function MetricRows({ items }: { items: Array<[string, string]> }) {
  const mobile = useIsMobileLayout();
  if (mobile)
    return (
      <List className="mobile-settings-metrics">
        {items.map(([label, value]) => (
          <List.Item title={label} key={label}>
            {value}
          </List.Item>
        ))}
      </List>
    );
  return (
    <dl className="system-metric-rows">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ClientToolsCard() {
  return (
    <SettingsPanel className="system-tool-card">
      <CommandBar
        ariaLabel="客户端工具"
        description="启用内网 HTTPS 下的摄像头、剪贴板等安全能力。"
        title="客户端工具"
        titleSize="section"
        actions={
          <Button icon={<ActionIcon name="document" />} href="/docs/operations/https-and-certificate">
            查看安装说明
          </Button>
        }
        primaryAction={
          <Button
            download="cageledger.crt"
            href={CERTIFICATE_DOWNLOAD_URL}
            icon={<DownloadOutlined aria-hidden />}
            type="primary"
          >
            下载客户端证书
          </Button>
        }
      />
      <Typography.Paragraph type="secondary">
        仅在受控设备上安装 CageLedger 公开根证书。私钥保留在部署端证书管理中，不会包含在下载文件里。
      </Typography.Paragraph>
    </SettingsPanel>
  );
}

function AppearanceCard({
  onThemeChange,
  theme,
}: {
  onThemeChange: (theme: "system" | "light" | "dark") => void;
  theme: "system" | "light" | "dark";
}) {
  const mobile = useIsMobileLayout();
  const options: Array<{ label: string; value: typeof theme }> = [
    { label: "跟随系统", value: "system" },
    { label: "浅色", value: "light" },
    { label: "深色", value: "dark" },
  ];
  return (
    <SettingsPanel
      className="system-tool-card"
      title={
        <SectionTitle
          icon={<BgColorsOutlined aria-hidden />}
          subtitle="只影响当前设备，不改变业务数据"
          title="本机外观"
        />
      }
    >
      {mobile ? (
        <Selector
          aria-label="显示模式"
          value={[theme]}
          options={options}
          columns={3}
          showCheckMark={false}
          onChange={([value]) => {
            if (value) onThemeChange(value);
          }}
        />
      ) : (
        <Segmented aria-label="显示模式" block onChange={onThemeChange} options={options} value={theme} />
      )}
    </SettingsPanel>
  );
}

function SectionTitle({ icon, subtitle, title }: { icon: ReactNode; subtitle: string; title: string }) {
  return (
    <div className="system-card-title">
      <span aria-hidden className="system-card-icon">
        {icon}
      </span>
      <Flex align="center" gap={4}>
        <Typography.Title level={3}>{title}</Typography.Title>
        <HelpPopover label={`${title}说明`}>{subtitle}</HelpPopover>
      </Flex>
    </div>
  );
}

function HealthTag({ health }: { health: RuntimeHealth }) {
  return (
    <Tag className="system-health-tag" data-tone={health.tone} variant="filled">
      {health.label}
    </Tag>
  );
}

function UpdateCard({ update }: { update: ReturnType<typeof useSystemUpdate> }) {
  const status = update.isFetching
    ? "正在检查最新 Release"
    : update.isError
      ? "检查更新失败"
      : update.data?.updateAvailable
        ? "发现新版本"
        : update.data?.disabled
          ? "更新检查已关闭"
          : "当前已是最新版本";
  return (
    <Alert
      action={
        update.data?.latestUrl ? (
          <Button
            icon={<ActionIcon name="repository" />}
            href={update.data.latestUrl}
            rel="noreferrer"
            size="small"
            target="_blank"
          >
            查看发布页
          </Button>
        ) : undefined
      }
      description={
        <Space orientation="vertical" size={2}>
          <Typography.Text>
            {update.data?.latestVersion ? `最新发布版 ${update.data.latestVersion}` : "尚未获取远端版本"}
          </Typography.Text>
          {update.data?.latestMessage ? (
            <Typography.Text type="secondary">{update.data.latestMessage}</Typography.Text>
          ) : null}
          {update.isError ? <Typography.Text type="danger">{update.error.message}</Typography.Text> : null}
        </Space>
      }
      showIcon
      title={status}
      type={update.isError ? "error" : update.data?.updateAvailable ? "warning" : "info"}
    />
  );
}

function formatBytes(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "大小未知";
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GiB`;
  return `${(value / 1024 ** 2).toFixed(0)} MiB`;
}

function formatRefreshTime(timestamp: number): string {
  if (!timestamp) return "尚未更新";
  return REFRESH_TIME_FORMATTER.format(timestamp);
}

function formatObservedTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : REFRESH_TIME_FORMATTER.format(date);
}
