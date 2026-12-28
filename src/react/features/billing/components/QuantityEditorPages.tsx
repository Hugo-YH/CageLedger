import { memo, useId, type KeyboardEvent } from "react";

import type { QuantitySheetOpeningBalance, QuantitySheetRow } from "../../../api/contracts";
import { useIsMobileLayout } from "../../../hooks/useIsMobileLayout";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { QuantityEntryCells } from "./QuantityEntryCells";
import { QUANTITY_ROWS_PER_PAGE, type QuantityRowHandle } from "./quantityEntry";

export type { QuantityRowHandle } from "./quantityEntry";

const QUANTITY_LEFT_ROWS = 15;
const QUANTITY_VISIBLE_ROWS = 16;

// Keyboard order follows the stacked paper halves, including picker and clear buttons.
// Ignore portals, since their own focus trap handles Tab and Escape.
function tabThroughDailyRows(event: KeyboardEvent<HTMLTableElement>) {
  const { target, currentTarget: table } = event;
  if (event.key !== "Tab" || event.defaultPrevented || !(target instanceof HTMLElement) || !table.contains(target))
    return;
  const controls = (half: string) =>
    table.querySelectorAll<HTMLElement>(`tbody td:nth-child(${half}) :is(input,button):enabled`);
  const ordered = [...controls("-n+5"), ...controls("n+6")];
  const index = ordered.indexOf(target);
  if (index < 0) return;
  const next = ordered[index + (event.shiftKey ? -1 : 1)];
  if (!next) return;
  event.preventDefault();
  next.focus({ preventScroll: true });
  next.scrollIntoView({ behavior: "instant", block: "nearest", inline: "nearest" });
}

export const QuantityEditorPages = memo(function QuantityEditorPages({
  rows,
  month,
  defaultFirstDate,
  openingBalance,
  openingAnimalDetails,
  singleHousing,
  onOpeningApplied,
  animalDetails,
  showCalculatedPlaceholders,
  rowRefs,
  onChanged,
  onEdited,
}: {
  rows: QuantitySheetRow[];
  month: string;
  defaultFirstDate?: string;
  openingBalance?: QuantitySheetOpeningBalance;
  openingAnimalDetails?: boolean;
  singleHousing?: boolean;
  onOpeningApplied?: (opening?: QuantitySheetOpeningBalance) => void;
  animalDetails: boolean;
  showCalculatedPlaceholders: boolean;
  rowRefs: React.MutableRefObject<Array<QuantityRowHandle | null>>;
  onChanged: () => void;
  onEdited?: () => void;
}) {
  const mobile = useIsMobileLayout();
  const scrollHint = useId();
  const shortViewport = useMediaQuery("(max-height: 500px)");
  const pageCount = Math.max(Math.ceil(rows.length / QUANTITY_ROWS_PER_PAGE), 1);
  return (
    <div className="quantity-entry-wrap">
      {mobile && animalDetails && (
        <span className="app-visually-hidden" id={scrollHint}>
          左右滑动查看完整明细
        </span>
      )}
      {Array.from({ length: pageCount }, (_, pageIndex) => {
        const pageStart = pageIndex * QUANTITY_ROWS_PER_PAGE;
        return (
          <div className="quantity-template-page" data-quantity-section={`page-${pageIndex + 1}`} key={pageIndex}>
            <div className="quantity-template-page-title">第 {pageIndex + 1} 页</div>
            <div
              className="table-wrap"
              data-ui="data-table"
              role="region"
              aria-describedby={mobile && animalDetails ? scrollHint : undefined}
              tabIndex={0}
              aria-label={`数量统计表第 ${pageIndex + 1} 页录入区`}
            >
              <table
                onKeyDownCapture={mobile ? tabThroughDailyRows : undefined}
                className={`quantity-entry-table quantity-template-table ${animalDetails ? "animal-details-enabled" : "animal-details-hidden"}`}
              >
                <thead>
                  <tr>
                    <QuantityTableHeaders />
                    <QuantityTableHeaders />
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: QUANTITY_VISIBLE_ROWS }, (_, rowIndex) => {
                    const leftIndex = rowIndex < QUANTITY_LEFT_ROWS ? pageStart + rowIndex : null;
                    const rightIndex = pageStart + QUANTITY_LEFT_ROWS + rowIndex;
                    return (
                      <tr key={rowIndex}>
                        {leftIndex == null ? (
                          <QuantityEmptyCells />
                        ) : (
                          <QuantityEntryCells
                            mobile={mobile}
                            onEdited={onEdited}
                            key={rows[leftIndex].id + "-" + (rows[leftIndex].purchase?.sourceId ?? "")}
                            ref={(handle) => {
                              rowRefs.current[leftIndex] = handle;
                            }}
                            row={rows[leftIndex]}
                            index={leftIndex}
                            defaultDate={leftIndex === 0 ? defaultFirstDate : undefined}
                            openingBalance={leftIndex === 0 ? openingBalance : undefined}
                            openingAnimalDetails={openingAnimalDetails}
                            singleHousing={singleHousing}
                            onOpeningApplied={leftIndex === 0 ? onOpeningApplied : undefined}
                            animalDetails={animalDetails}
                            month={month}
                            shortViewport={shortViewport}
                            showCalculatedPlaceholders={showCalculatedPlaceholders}
                            onChanged={onChanged}
                          />
                        )}
                        <QuantityEntryCells
                          mobile={mobile}
                          onEdited={onEdited}
                          key={rows[rightIndex].id + "-" + (rows[rightIndex].purchase?.sourceId ?? "")}
                          ref={(handle) => {
                            rowRefs.current[rightIndex] = handle;
                          }}
                          row={rows[rightIndex]}
                          index={rightIndex}
                          singleHousing={singleHousing}
                          animalDetails={animalDetails}
                          month={month}
                          shortViewport={shortViewport}
                          showCalculatedPlaceholders={showCalculatedPlaceholders}
                          onChanged={onChanged}
                        />
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
    </div>
  );
});

function QuantityTableHeaders() {
  return (
    <>
      <th>日期</th>
      <th className="animal-detail-col">
        新增
        <br />
        （购/转/分）
      </th>
      <th className="animal-detail-col">
        减少
        <br />
        （取/死/转）
      </th>
      <th className="animal-detail-col">
        结余
        <br />
        总数
      </th>
      <th>
        结余
        <br />
        笼数
      </th>
    </>
  );
}

function QuantityEmptyCells() {
  return (
    <>
      <td className="quantity-date-cell quantity-empty-calendar-cell" />
      <td className="quantity-change-cell animal-detail-col" />
      <td className="quantity-change-cell animal-detail-col" />
      <td className="animal-detail-col" />
      <td />
    </>
  );
}
