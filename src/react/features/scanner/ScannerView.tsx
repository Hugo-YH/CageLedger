import { Card as MobileCard, Tag as MobileTag } from "antd-mobile";
import { MobileCardDetails, ScanIssue, ScanLoading } from "./ScanPresentation";
import { formatPersonNames } from "../../../domain/personNames";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { FormFieldLabel } from "../../components/ui/FormFieldLabel";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeftOutlined, CameraOutlined, SearchOutlined, StopOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Descriptions, Empty, Flex, Form, Input, Tag, type InputRef } from "antd";

import { usePublicCageCard, type CageCardDetails } from "../../api/cageCard";
import type { WorkspaceView } from "../../state/ui";
import { WorkspaceToolbar } from "../../components/WorkspaceUi";
import { MobilePage } from "../../components/ui/MobilePage";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { useCameraScanner } from "./useCameraScanner";
import { ScannerCapture } from "./ScannerCapture";
import { ScannerCandidates } from "./ScannerCandidates";
import { normalizeCode } from "./scannerCode";

export function ScannerView({ navigate }: { navigate: (view: WorkspaceView) => void }) {
  const isMobile = useIsMobileLayout();
  const [input, setInput] = useState("");
  const [qrId, setQrId] = useState("");
  const inputId = useId();
  const inputRef = useRef<InputRef>(null);
  const cameraButtonRef = useRef<HTMLButtonElement>(null);
  const result = usePublicCageCard(qrId);
  function lookup(value: string) {
    const code = normalizeCode(value);
    if (!code) return;
    if (code === qrId) void result.refetch({ cancelRefetch: false });
    else setQrId(code);
  }
  const {
    videoRef,
    active: cameraActive,
    pending: cameraPending,
    error: cameraError,
    snapshot: cameraSnapshot,
    choices: cameraChoices,
    choosing,
    selectionId,
    selectCandidate,
    reopenChoices,
    toggle: toggleCamera,
  } = useCameraScanner((value) => {
    const code = normalizeCode(value);
    setInput(code);
    lookup(code);
  });
  const cameraButtonLabel = cameraActive ? "停止扫码" : cameraSnapshot || cameraChoices ? "继续扫码" : "启动摄像头";

  useEffect(() => {
    if (!window.matchMedia?.("(pointer: coarse)").matches) inputRef.current?.focus();
  }, []);

  const content = (
    <>
      <WorkspaceToolbar
        title="识别笼卡"
        ariaLabel="笼卡识别操作"
        actions={
          <Button icon={<ArrowLeftOutlined aria-hidden />} onClick={() => navigate("intake-entry")}>
            返回笼卡管理
          </Button>
        }
        primaryAction={
          <Button
            ref={cameraButtonRef}
            aria-label={cameraButtonLabel}
            danger={cameraActive}
            icon={cameraActive ? <StopOutlined aria-hidden /> : <CameraOutlined aria-hidden />}
            type={cameraActive ? "default" : "primary"}
            loading={cameraPending}
            disabled={cameraPending}
            onClick={() => void toggleCamera()}
          >
            {cameraButtonLabel}
          </Button>
        }
      />
      <Card className="scanner-card">
        <div hidden={!cameraActive && !cameraPending && !cameraSnapshot && !cameraChoices}>
          <Card className="scanner-camera-card" size="small" title="扫码取景框" type="inner">
            <div className="scanner-camera" hidden={!cameraActive && !cameraPending}>
              <video ref={videoRef} muted playsInline aria-label="笼卡扫码画面" />
            </div>
            {choosing && cameraChoices ? (
              <ScannerCandidates
                choices={cameraChoices}
                onSelect={(index) => {
                  selectCandidate(index);
                  cameraButtonRef.current?.focus({ preventScroll: true });
                }}
              />
            ) : null}
            {cameraSnapshot ? <ScannerCapture key={selectionId} snapshot={cameraSnapshot} /> : null}
            {cameraChoices && !choosing ? (
              <Button icon={<ActionIcon name="select" />} onClick={reopenChoices}>
                重新选择二维码
              </Button>
            ) : null}
            {cameraActive || cameraPending ? (
              <div className="scanner-camera-status" role="status">
                将笼卡二维码置于取景框内
              </div>
            ) : null}
          </Card>
        </div>
        {cameraError ? (
          <Alert role="alert" className="scanner-alert" title={`扫码失败：${cameraError}`} showIcon type="error" />
        ) : null}
        <div className="scanner-query-section" hidden={choosing}>
          <form
            className="scanner-query-form"
            onSubmit={(event) => {
              event.preventDefault();
              lookup(input);
            }}
          >
            <Form component={false} layout="vertical">
              <Flex align="flex-end" className="scanner-query-controls" gap={12} wrap>
                <Form.Item
                  className="scanner-code-field"
                  label={<FormFieldLabel label="笼卡识别码" help="支持新笼卡识别码和旧版笼卡链接。" />}
                  htmlFor={inputId}
                >
                  {/* A scanner can type across a viewport change. Keep this input and the camera mounted. */}
                  <Input
                    id={inputId}
                    enterKeyHint="search"
                    autoComplete="off"
                    spellCheck={false}
                    aria-label="笼卡识别码"
                    ref={inputRef}
                    allowClear
                    placeholder={isMobile ? "4 位识别码或笼卡链接" : "输入 4 位识别码或粘贴笼卡链接"}
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                  />
                </Form.Item>
                <Button
                  htmlType="submit"
                  icon={<SearchOutlined aria-hidden />}
                  type="primary"
                  loading={result.isFetching}
                >
                  查询
                </Button>
              </Flex>
            </Form>
          </form>
          {result.isFetching && !result.data ? (
            <ScanLoading rows={3} className="scanner-loading" />
          ) : result.error ? (
            <ScanIssue
              retry={
                <Button icon={<ActionIcon name="refresh" />} onClick={() => void result.refetch()}>
                  重新查询
                </Button>
              }
              description={result.error.message}
              title="查询失败"
            />
          ) : result.data ? (
            <div aria-busy={result.isFetching}>
              <CageCardResult item={result.data} />
              {result.isFetching && <div role="status">正在更新笼卡信息…</div>}
            </div>
          ) : !isMobile ? (
            <Empty
              className="scanner-empty"
              description="输入识别码或启动摄像头开始查询"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
            />
          ) : null}
        </div>
      </Card>
    </>
  );
  return (
    <MobilePage
      onBack={() => navigate("intake-entry")}
      title="识别笼卡"
      titleInToolbar
      feature="intake"
      desktop={
        isMobile
          ? undefined
          : {
              className: "workspace-view scanner-workspace",
              bodyClassName: "workspace-body",
            }
      }
    >
      {content}
    </MobilePage>
  );
}

function CageCardResult({ item }: { item: CageCardDetails }) {
  const mobile = useIsMobileLayout();
  const rows = [
    ["当前状态", item.statusLabel || "状态未知"],
    ["批次号", item.batchNo],
    ["笼号", item.cageCode || item.slotCode],
    ["房间", item.roomName],
    ["IACUC", item.iacuc],
    ["项目负责人", formatPersonNames(item.pi)],
    ["实验负责人", formatPersonNames(item.owner)],
    ["品系", item.strainStandard || item.speciesLabel],
    ["数量", item.animalCount],
  ] as const;
  const title = String(item.batchNo || item.qrId || "笼卡详情");
  if (mobile)
    return (
      <MobileCard
        title={title}
        className="scanner-result-card"
        extra={<MobileTag color="primary">{item.statusLabel || "状态未知"}</MobileTag>}
      >
        <MobileCardDetails rows={rows.slice(1)} />
      </MobileCard>
    );
  return (
    <Card
      className="scanner-result-card"
      extra={<Tag color="blue">{item.statusLabel || "状态未知"}</Tag>}
      size="small"
      title={title}
      type="inner"
    >
      <Descriptions
        column={{ lg: 3, md: 2, sm: 2, xs: 1 }}
        items={rows.map(([label, value]) => ({
          key: label,
          label,
          children: value === "" || value == null ? "-" : String(value),
        }))}
        size="small"
      />
    </Card>
  );
}
