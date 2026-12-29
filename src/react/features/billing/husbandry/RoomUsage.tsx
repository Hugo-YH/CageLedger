import { Progress, Tag } from "antd";
import { tagColors } from "../../../../theme/visual-system.mjs";
import { shareLabel } from "./model";

const areaColors = new Map([
  ["保种区", tagColors.husbandryArea.breeding],
  ["实验区", tagColors.husbandryArea.experiment],
  ["生物岛", tagColors.husbandryArea.bioisland],
]);

export function AreaTag({ area }: { area: string }) {
  return (
    <Tag className="husbandry-area-tag" variant="outlined" color={areaColors.get(area) ?? tagColors.status.default}>
      {area}
    </Tag>
  );
}

export function CageShare({ share }: { share: number | null }) {
  return (
    <div className="husbandry-share">
      {share != null && <Progress aria-hidden percent={share * 100} showInfo={false} size="small" />}
      <span>{shareLabel(share)}</span>
    </div>
  );
}
