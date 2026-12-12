import { Button, Typography } from "antd";
import { ActionIcon } from "./ActionIcon";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

/** This action affects only eligible rows on this page. The header remains the server-wide select-all. */
export function PageSelection({
  total,
  selected,
  all,
  disabled,
  onChange,
}: {
  total: number;
  selected: number;
  all: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const complete = total > 0 && total === selected;
  const mobile = useIsMobileLayout();
  if (mobile || !total) return null;
  return (
    <>
      {all && (
        <Typography.Text type="secondary" role="status">
          已选全部可选结果
        </Typography.Text>
      )}
      <Button
        type="link"
        icon={<ActionIcon name={complete ? "clear" : "select"} />}
        size="small"
        title="表头复选框可跨页选择全部符合条件的记录"
        disabled={disabled}
        onClick={() => onChange(!complete)}
      >
        {complete ? "取消本页选择" : "选择本页"}
      </Button>
    </>
  );
}
