import { useListPageSize } from "../../hooks/useListPageSize";
import { Pagination, type PaginationProps } from "antd";
import { useMobileFieldPopup } from "../../hooks/useMobileFieldPopup";
import { MobileFieldPopup } from "./MobileFieldTrigger";
import { Button, Picker } from "antd-mobile";
import { useState } from "react";
import { LeftOutlined, RightOutlined, DownOutlined } from "@ant-design/icons";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

export function ResponsivePagination(props: PaginationProps) {
  const mobile = useIsMobileLayout();
  const [initialSize] = useListPageSize();
  if (!mobile || props.current == null || !props.onChange)
    return <Pagination defaultPageSize={initialSize} {...props} />;
  return <MobilePager {...props} pageSize={props.pageSize ?? props.defaultPageSize ?? initialSize} />;
}

function MobilePager({
  current = 1,
  total = 0,
  pageSize,
  pageSizeOptions,
  showSizeChanger,
  showTotal,
  disabled,
  onChange,
}: PaginationProps & { pageSize: number }) {
  const [pick, setPick] = useState<"page" | "size">("page");
  const { visible, panelId, openFrom, close } = useMobileFieldPopup();
  function showPicker(event: React.MouseEvent<HTMLButtonElement>, type: "page" | "size") {
    setPick(type);
    openFrom(event.currentTarget);
  }
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const sizes = (pageSizeOptions ?? [10, 20, 50, 100]).map(Number);
  const sizeMode = pick === "size";
  return (
    <div className="mobile-pager" role="group" aria-label="列表分页">
      {showTotal?.(total, [Math.min(total, (current - 1) * pageSize + 1), Math.min(total, current * pageSize)])}
      <Button aria-label="上一页" disabled={disabled || current <= 1} onClick={() => onChange?.(current - 1, pageSize)}>
        <LeftOutlined />
      </Button>
      <Button
        aria-label={`第 ${current} 页，共 ${pages} 页`}
        disabled={disabled || pages < 2}
        fill="none"
        onClick={(event) => showPicker(event, "page")}
      >
        {current} / {pages}
      </Button>
      <Button
        aria-label="下一页"
        disabled={disabled || current >= pages}
        onClick={() => onChange?.(current + 1, pageSize)}
      >
        <RightOutlined />
      </Button>
      {showSizeChanger && (
        <Button
          aria-label="每页显示条数"
          disabled={disabled}
          fill="none"
          onClick={(event) => showPicker(event, "size")}
        >
          {pageSize} 条 <DownOutlined />
        </Button>
      )}
      {visible && (
        <MobileFieldPopup id={panelId} label={sizeMode ? "每页显示条数" : "跳转页码"}>
          {(getContainer) => (
            <Picker
              visible
              getContainer={getContainer}
              title={sizeMode ? "每页显示条数" : "跳转页码"}
              columns={[
                (sizeMode ? sizes : Array.from({ length: pages }, (_, i) => i + 1)).map((n) => ({
                  label: String(n),
                  value: n,
                })),
              ]}
              value={[sizeMode ? pageSize : current]}
              onClose={close}
              onConfirm={([value]) => {
                if (typeof value === "number") onChange?.(sizeMode ? 1 : value, sizeMode ? value : pageSize);
              }}
            />
          )}
        </MobileFieldPopup>
      )}
    </div>
  );
}
