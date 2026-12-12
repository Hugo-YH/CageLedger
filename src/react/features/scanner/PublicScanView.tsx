import { MobileCardDetails, ScanIssue, ScanLoading } from "./ScanPresentation";
import { formatPersonNames } from "../../../domain/personNames";
import { ActionIcon } from "../../components/ui/ActionIcon";
import { ResponsiveButton as Button } from "../../components/ui/ResponsiveButton";
import { Descriptions, Tag } from "antd";

import { usePublicCageCard } from "../../api/cageCard";
import { ApiError } from "../../api/client";
import { Tag as MobileTag } from "antd-mobile";
import { useIsMobileLayout } from "../../hooks/useIsMobileLayout";

export function PublicScanView({ qrId = routeQrId() }: { qrId?: string }) {
  const details = usePublicCageCard(qrId);
  const mobile = useIsMobileLayout();
  const notFound = details.error instanceof ApiError && details.error.status === 404;
  const item = details.data;
  const rows: Array<[string, unknown]> = [
    ["笼号", item?.cageCode || item?.slotCode],
    ["房间", item?.roomName],
    ["笼架/笼位", [item?.rackName, item?.slotCode].filter(Boolean).join(" · ")],
    ["IACUC 编号", item?.iacuc],
    ["项目名称", item?.project],
    ["项目负责人", formatPersonNames(item?.pi)],
    ["实验负责人", formatPersonNames(item?.owner)],
    ["动物品系", item?.strainStandard || item?.speciesLabel || item?.species],
    ["数量", item?.animalCount == null || item.animalCount === "" ? "" : `${item.animalCount} 只`],
    ["性别", item?.sex],
    ["出生日期/年龄", [item?.birthDate, item?.age].filter(Boolean).join(" · ")],
    ["入驻日期", item?.startDate || item?.actualMoveInDate],
    ["预计结束日期", item?.endDate],
  ];
  return (
    <main className="public-scan-page" data-feature="public-scan">
      <section className="public-scan-card">
        <div className="public-scan-brand">
          <img src="/cageledger-icon.svg" alt="" />
          <div>
            <strong>CageLedger</strong>
            <span>实验动物笼卡扫码查询</span>
          </div>
        </div>
        {details.isPending ? (
          <ScanLoading rows={5} className="public-scan-state" />
        ) : details.error ? (
          <ScanIssue
            missing={notFound}
            title={<h1>{notFound ? "未找到笼卡信息" : "笼卡信息加载失败"}</h1>}
            description={
              <>
                {details.error instanceof ApiError ? <p>{details.error.message}</p> : null}
                <p>
                  {notFound
                    ? "请核对二维码，或联系管理员确认笼卡记录。"
                    : "请检查网络连接后重试；若仍无法加载，请稍后再试或联系管理员。"}
                </p>
                <small>{qrId}</small>
              </>
            }
            retry={
              <Button
                icon={<ActionIcon name="refresh" />}
                loading={details.isFetching}
                onClick={() => void details.refetch()}
              >
                重试
              </Button>
            }
          />
        ) : (
          <>
            <div className="public-scan-header">
              <div>
                <span className="public-scan-eyebrow">当前状态</span>
                <h1>{item?.batchNo || item?.qrId || "笼卡详情"}</h1>
              </div>
              {mobile ? (
                <MobileTag color="primary">{item?.statusLabel || "状态未知"}</MobileTag>
              ) : (
                <Tag>{item?.statusLabel || "状态未知"}</Tag>
              )}
            </div>
            {mobile ? (
              <MobileCardDetails rows={rows} />
            ) : (
              <Descriptions
                bordered
                column={{ xs: 1, sm: 1, md: 2 }}
                items={rows.map(([label, value]) => ({
                  key: label,
                  label,
                  children: value === "" || value == null ? "-" : String(value),
                }))}
              />
            )}
          </>
        )}
      </section>
    </main>
  );
}

function routeQrId() {
  return decodeURIComponent(window.location.pathname.split("/").filter(Boolean).at(-1) || "")
    .trim()
    .toUpperCase();
}
