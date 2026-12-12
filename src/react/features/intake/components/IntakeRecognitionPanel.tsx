import { useRef } from "react";
import { RobotOutlined } from "@ant-design/icons";
import { Card, Col, Row, Space, Tag, Typography } from "antd";
import { ActionIcon } from "../../../components/ui/ActionIcon";
import { ResponsiveInput as Input } from "../../../components/ui/ResponsiveInput";
import { ResponsiveButton as Button } from "../../../components/ui/ResponsiveButton";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { IntakeRecognitionHelp, IntakeRecognitionImages } from "./IntakeRecognitionImages";
import { isDirectSampling, missingIntakeRequiredFields } from "../../../../domain/intake";
import type { IntakeBatch, IntakeRecognitionImageInput } from "../../../api/contracts";

export interface IntakeRecognitionPanelProps {
  draft: IntakeBatch;
  saving: boolean;
  roomsReady?: boolean;
  recognitionImages: Array<IntakeRecognitionImageInput & { key: string }>;
  recognitionError: string;
  onAddImages: (files: File[]) => void;
  onRemoveImage: (key: string) => void;
  onParse: () => void;
  onAiParse: () => void;
  aiPending: boolean;
  onPrint: () => void;
  onUpdate: <K extends keyof IntakeBatch>(key: K, value: IntakeBatch[K]) => void;
}

export function IntakeRecognitionPanel({
  draft,
  saving,
  roomsReady = true,
  recognitionImages,
  recognitionError,
  onAddImages,
  onRemoveImage,
  onParse,
  onAiParse,
  aiPending,
  onPrint,
  onUpdate,
}: IntakeRecognitionPanelProps) {
  const imagePickerRef = useRef<HTMLInputElement>(null);
  const mobile = useIsMobileLayout();
  const directSampling = isDirectSampling(draft);
  const missing = missingIntakeRequiredFields(draft);
  return (
    <Row className="intake-recognition-row" gutter={[16, 16]}>
      <Col lg={18} md={16} xs={24}>
        <Card
          className="intake-recognition-card"
          classNames={{
            body: "intake-recognition-body",
            header: "intake-recognition-header",
            title: "intake-recognition-title",
            extra: "intake-recognition-extra",
          }}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          onDrop={(event) => {
            const files = Array.from(event.dataTransfer.files);
            if (files.length) {
              event.preventDefault();
              onAddImages(files);
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files);
            if (files.length) {
              event.preventDefault();
              onAddImages(files);
            }
          }}
          extra={
            <Space wrap className="intake-recognition-actions" role="group" aria-label="预约识别操作">
              <Button
                htmlType="button"
                icon={<ActionIcon name="upload" />}
                onClick={() => imagePickerRef.current?.click()}
                size="small"
              >
                选择预约图片
              </Button>
              <Button
                icon={<ActionIcon name="scan" />}
                htmlType="button"
                disabled={!roomsReady || !draft.rawMessage.trim()}
                onClick={onParse}
                size="small"
              >
                本地识别
              </Button>
              <Button
                htmlType="button"
                icon={<RobotOutlined aria-hidden />}
                disabled={!roomsReady || (!draft.rawMessage.trim() && !recognitionImages.length)}
                loading={aiPending}
                onClick={onAiParse}
                size="small"
                color="primary"
                variant={mobile ? "solid" : "filled"}
              >
                AI识别
              </Button>
            </Space>
          }
          size="small"
          title={
            <Space size={8}>
              <span>预约消息识别</span>
              <IntakeRecognitionHelp />
            </Space>
          }
          type="inner"
        >
          <div>
            <Input.TextArea
              aria-label="预约消息"
              autoSize={{ minRows: mobile ? 5 : 4, maxRows: 8 }}
              value={draft.rawMessage}
              onChange={(event) => onUpdate("rawMessage", event.target.value)}
              placeholder={
                mobile
                  ? "粘贴预约接收文本，自动提取批次号、供应商、品系、数量、房间和接收日期。"
                  : "粘贴预约文本后选择本地识别或 AI 识别。"
              }
            />
            {!mobile && (
              <Typography.Text type="secondary" className="intake-image-hint" role="status">
                可粘贴或拖入图片供 AI 识别，已添加 {recognitionImages.length}/4 张
              </Typography.Text>
            )}
            <IntakeRecognitionImages
              images={recognitionImages}
              error={recognitionError}
              evidence={draft.recognition}
              onAdd={onAddImages}
              onRemove={onRemoveImage}
              pickerRef={imagePickerRef}
            />
          </div>
        </Card>
      </Col>
      <Col lg={6} md={8} xs={24}>
        <Card
          className="intake-print-card"
          classNames={{ body: "intake-print-body" }}
          size="small"
          type="inner"
          title={mobile ? undefined : "预约核对"}
          extra={
            !mobile && (
              <Tag role="status" color={missing.length ? "default" : "success"}>
                {missing.length ? `待填 ${missing.length} 项` : "必填项已填"}
              </Tag>
            )
          }
        >
          <div className="intake-print-summary">
            <Typography.Text strong>
              {directSampling ? "直接取材" : `${draft.finalCardCount || 0} 张笼卡`}
            </Typography.Text>
            <Typography.Text ellipsis={{ tooltip: draft.batchNo || false }} type="secondary">
              {draft.batchNo || "尚未识别批次"}
            </Typography.Text>
            {!mobile &&
              (missing.length ? (
                <Button
                  icon={<ActionIcon name="edit" />}
                  className="intake-fill-missing"
                  htmlType="button"
                  size="small"
                  type="link"
                  disabled={!roomsReady && missing[0] === "房间"}
                  onClick={(event) => {
                    const form = event.currentTarget.closest("form");
                    const target = Array.from(form?.elements ?? []).find(
                      (field) => field.getAttribute("aria-label") === missing[0],
                    );
                    if (target instanceof HTMLElement) {
                      target.focus({ preventScroll: true });
                      target.scrollIntoView?.({ block: "center" });
                    }
                  }}
                >
                  {`补填${missing[0]}`}
                </Button>
              ) : !directSampling && !draft.intakeDate ? (
                <Typography.Text type="secondary">接收日期可待定，打印前需补填。</Typography.Text>
              ) : null)}
          </div>
          {directSampling ? (
            <Typography.Text type="secondary">无需打印笼卡，到货后可直接确认接收。</Typography.Text>
          ) : (
            <Button
              icon={<ActionIcon name="print" />}
              block
              disabled={!draft.finalCardCount || saving || !roomsReady}
              htmlType="button"
              onClick={onPrint}
            >
              打印当前笼卡
            </Button>
          )}
        </Card>
      </Col>
    </Row>
  );
}
