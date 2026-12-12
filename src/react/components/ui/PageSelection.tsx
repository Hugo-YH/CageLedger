import { Button, Typography } from "antd";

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
  return (
    <>
      <Typography.Text type="secondary" role="status">
        {all ? "已选全部可选结果" : `本页已选 ${selected}/${total}`}
      </Typography.Text>
      <Button
        title="表头复选框可跨页选择全部符合条件的记录"
        disabled={disabled || !total}
        onClick={() => onChange(!complete)}
      >
        {complete ? "取消本页选择" : "选择本页"}
      </Button>
    </>
  );
}
