import { Card as MobileCard, Tag as MobileTag } from "antd-mobile";
import { MobileCardDetails, ScanIssue, ScanLoading } from "./ScanPresentation";
import { formatPersonNames } from "../../../domain/personNames";
import { speciesLabel } from "../../../domain/intake";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { FormFieldLabel } from "../../components/ui/FormFieldLabel";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeftOutlined, CameraOutlined, SearchOutlined, StopOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Alert, Card, Descriptions, Flex, Form, Input, Tag, Typography, type InputRef } from "antd";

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
  const [capturedCode, setCapturedCode] = useState("");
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
    setCapturedCode(code);
    setInput(code);
    lookup(code);
  });
  const cameraButtonLabel = cameraActive ? "停止扫码" : cameraSnapshot || cameraChoices ? "继续扫码" : "启动摄像头";
  const showCamera = Boolean(cameraActive || cameraPending || cameraSnapshot || cameraChoices);
  const split = showCamera && !choosing;
  const manualInput = normalizeCode(input);
  const inputChanged = !isMobile && Boolean(qrId) && manualInput !== qrId;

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
            type={cameraActive || (!isMobile && manualInput) ? "default" : "primary"}
            loading={cameraPending}
            disabled={cameraPending}
            onClick={() => void toggleCamera()}
          >
            {cameraButtonLabel}
          </Button>
        }
      />
      <Card className="scanner-card" classNames={{ body: split ? "scanner-card-split" : undefined }}>
        <div hidden={!showCamera}>
          <Card
            className="scanner-camera-card"
            size="small"
            title={!isMobile && cameraSnapshot ? `上次扫码 · ${capturedCode}` : "扫码取景框"}
            type="inner"
          >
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
                {!isMobile && cameraPending ? "正在连接摄像头，请允许浏览器访问" : "将笼卡二维码置于取景框内"}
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
                  type={isMobile || manualInput ? "primary" : "default"}
                  disabled={!isMobile && !manualInput}
                  loading={!inputChanged && result.isFetching}
                >
                  查询
                </Button>
              </Flex>
            </Form>
          </form>
          {inputChanged ? (
            <Typography.Text role="status" type="secondary">
              {manualInput ? "识别码已更改，请按 Enter 查询。" : "请输入识别码，或启动摄像头扫码。"}
            </Typography.Text>
          ) : result.isFetching && !result.data ? (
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
              <CageCardResult item={result.data} split={split} />
              {result.isFetching && <div role="status">正在更新笼卡信息…</div>}
            </div>
          ) : !isMobile ? (
            <Flex className="scanner-query-hints" gap={16} wrap>
              <Flex align="flex-start" gap={12}>
                <ActionIcon name="search" />
                <Flex vertical gap={4}>
                  <Typography.Text strong>手动查询</Typography.Text>
                  <Typography.Text type="secondary">
                    输入识别码或粘贴旧版笼卡链接，按 <Typography.Text keyboard>Enter</Typography.Text> 查询。
                  </Typography.Text>
                </Flex>
              </Flex>
              {!cameraError && (
                <Flex align="flex-start" gap={12}>
                  <ActionIcon name="scan" />
                  <Flex vertical gap={4}>
                    <Typography.Text strong>摄像头扫码</Typography.Text>
                    <Typography.Text type="secondary">
                      {showCamera
                        ? "识别成功后自动查询，摄像头随即关闭。"
                        : "启动摄像头对准笼卡，画面中有多个二维码时可点选。"}
                    </Typography.Text>
                  </Flex>
                </Flex>
              )}
            </Flex>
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

function CageCardResult({ item, split }: { item: CageCardDetails; split: boolean }) {
  const mobile = useIsMobileLayout();
  const rows = [
    ["识别码", item.qrId],
    ["批次号", item.batchNo],
    ["笼号", item.cageCode || item.slotCode],
    ["房间", item.roomName],
    ["IACUC", item.iacuc],
    ["项目负责人", formatPersonNames(item.pi)],
    ["实验负责人", formatPersonNames(item.owner)],
    ["品系", item.strainStandard || item.speciesLabel || speciesLabel(item.species ?? "")],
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
      extra={
        <Tag role="status" color={item.statusLabel ? "processing" : undefined}>
          {item.statusLabel || "状态未知"}
        </Tag>
      }
      size="small"
      title={title}
      type="inner"
    >
      <Descriptions
        column={split ? 2 : { lg: 3, md: 2, sm: 2, xs: 1 }}
        styles={{ content: { overflowWrap: "anywhere" } }}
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
