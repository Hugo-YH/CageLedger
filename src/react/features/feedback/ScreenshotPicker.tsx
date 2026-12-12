import { UploadOutlined } from "@ant-design/icons";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Form, Upload } from "antd";

import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";
import { MobileScreenshots } from "./MobileScreenshots";
import {
  type ScreenshotProps,
  screenshotTypes,
  screenshotLimit,
  validScreenshot,
  screenshotMessage,
} from "./feedbackScreenshots";

export function ScreenshotPicker({ canAdd, canRemove, files, formItem = true, onError, onFiles }: ScreenshotProps) {
  const mobile = useIsMobileLayout();
  const upload = mobile ? (
    <MobileScreenshots canAdd={canAdd} canRemove={canRemove} files={files} onFiles={onFiles} onError={onError} />
  ) : (
    <Upload
      accept={screenshotTypes.join(",")}
      beforeUpload={(file) => {
        if (!canAdd) return Upload.LIST_IGNORE;
        if (!validScreenshot(file)) {
          onError(screenshotMessage);
          return Upload.LIST_IGNORE;
        }
        return false;
      }}
      fileList={files}
      maxCount={screenshotLimit}
      multiple
      showUploadList={{ showRemoveIcon: canRemove }}
      onChange={({ fileList }) => onFiles(fileList.slice(0, screenshotLimit))}
    >
      <Button aria-label="选择截图" disabled={!canAdd} icon={<UploadOutlined aria-hidden="true" />}>
        选择截图
      </Button>
    </Upload>
  );
  return formItem ? (
    <Form.Item label="截图（可选，最多 5 张）">{upload}</Form.Item>
  ) : (
    <div className="feedback-supplement-files">{upload}</div>
  );
}
