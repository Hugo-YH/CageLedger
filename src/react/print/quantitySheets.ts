import type { QuantitySheet, QuantitySheetRow } from "../api/contracts";

const LEFT_COLUMN_DAYS = 15;
const PRINT_ROWS = 16;

type QuantityCalendarDay = {
  date: string;
  additions: string;
  removals: string;
  animalCount: number | null;
  cageCount: number | null;
  inferredCageCount?: number;
};

export function quantitySheetPreviewMarkup(sheet: QuantitySheet, inferredCages?: Record<string, number>) {
  const days = fillCalendar(sheet);
  let hasInferredCages = false;
  if (inferredCages) {
    for (const day of days) {
      const count = inferredCages[day.date];
      if (!Number.isSafeInteger(count) || count < 0) continue;
      day.inferredCageCount = count;
      hasInferredCages = true;
    }
  }
  return { markup: renderPage(sheet, days), hasInferredCages };
}

export function quantitySheetPagesMarkup(sheets: QuantitySheet[]) {
  return sheets.map((sheet) => renderPage(sheet, fillCalendar(sheet))).join("");
}

export function quantitySheetsPrintHtml(sheets: QuantitySheet[]) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><title>实验动物数量统计表</title><style>${printStyles()}</style></head><body>${quantitySheetPagesMarkup(sheets)}<script>window.onload=()=>window.print()</script></body></html>`;
}

export function openQuantitySheetsPrint(sheets: QuantitySheet[]) {
  if (!sheets.length) return false;
  const popup = window.open("", "_blank");
  if (!popup) return false;
  popup.document.write(quantitySheetsPrintHtml(sheets));
  popup.document.close();
  return true;
}

function renderPage(sheet: QuantitySheet, rows: QuantityCalendarDay[]) {
  const left = rows.slice(0, LEFT_COLUMN_DAYS);
  const right = rows.slice(LEFT_COLUMN_DAYS);
  const customSegments = customBillingSegmentsForPrint(sheet);
  return `<section class="sheet-page"><div class="sheet-topline">中山大学中山眼科中心 实验动物中心</div><table class="sheet-table"><colgroup><col style="width:8%"><col style="width:11%"><col style="width:11%"><col style="width:6%"><col style="width:6%"><col style="width:10%"><col style="width:8%"><col style="width:11%"><col style="width:11%"><col style="width:6%"><col style="width:6%"><col style="width:10%"></colgroup>
<tr><th class="title" colspan="12">实验动物数量统计表</th></tr>
<tr><td class="note" colspan="8">备注：饲养费计算以此表动物数量为准，请如实填写。填写说明：购：购入　转：转移　分：分笼　取：取材或处理　死：死亡</td><td class="meta" colspan="2">房间号：${escapeHtml(sheet.roomName)}</td><td class="meta" colspan="2">房间管理员：${escapeHtml(sheet.roomManager || sheet.manager)}</td></tr>
<tr><td class="label" colspan="2">IACUC编号</td><td colspan="2">${escapeHtml(sheet.iacuc)}</td><td class="label" colspan="2">项目负责人</td><td colspan="2">${escapeHtml(sheet.pi)}</td><td class="label" colspan="2">实验负责人及电话</td><td colspan="2">${escapeHtml(sheet.owner)}</td></tr>
<tr>${headers()}${headers()}</tr>${Array.from({ length: PRINT_ROWS }, (_, index) => `<tr>${dayCells(left[index] || null)}${dayCells(right[index] || null)}</tr>`).join("")}
<tr><td class="footer-row" colspan="12">项目名称：${escapeHtml(sheet.project)}${sheet.fullExemption ? "　减免方式：全额减免" : ""}${customSegments.length ? `　自定义收费 ${customSegments.length} 条，详见附页` : ""}</td></tr></table></section>${customBillingDetailsPage(sheet)}`;
}

function customBillingDetailsPage(sheet: QuantitySheet) {
  const segments = customBillingSegmentsForPrint(sheet);
  if (!segments.length) return "";
  const unit = sheet.billingUnit === "animal_day" ? "只/天" : "笼/天";
  const rows = segments
    .map(
      (segment, index) =>
        `<tr><td>${index + 1}</td><td>${escapeHtml(formatDate(segment.startDate))}</td><td>${escapeHtml(formatDate(segment.endDate))}</td><td class="num">${segment.quantity ?? "全部"}</td><td class="money">¥${Number(segment.unitPrice || 0).toFixed(2)} / ${unit}</td><td>${escapeHtml(segment.note || "-")}</td></tr>`,
    )
    .join("");
  return `<section class="sheet-page custom-billing-details"><div class="sheet-topline">中山大学中山眼科中心 实验动物中心</div><h2>自定义收费明细</h2><p>IACUC：${escapeHtml(sheet.iacuc)}　项目负责人：${escapeHtml(sheet.pi)}</p><table class="custom-billing-table"><thead><tr><th>序号</th><th>开始日期</th><th>结束日期</th><th>每日数量</th><th>收费标准</th><th>收费说明</th></tr></thead><tbody>${rows}</tbody></table><p class="custom-billing-note">自定义收费数量按每日实际结余核算，独立于减免和梯度收费。</p></section>`;
}

function customBillingSegmentsForPrint(sheet: QuantitySheet) {
  if (Array.isArray(sheet.customBillingSegments)) return sheet.customBillingSegments;
  if (!sheet.customBillingEnabled || !sheet.customUnitPrice) return [];
  return [
    {
      id: `legacy-custom-${sheet.id}`,
      startDate: `${sheet.month}-01`,
      endDate: `${sheet.month}-${String(daysInMonth(sheet.month)).padStart(2, "0")}`,
      quantity: null,
      unitPrice: sheet.customUnitPrice,
      note: "历史整月自定义收费",
    },
  ];
}

function fillCalendar(sheet: QuantitySheet): QuantityCalendarDay[] {
  const rowsByDate = new Map<string, QuantitySheetRow[]>();
  for (const row of sheet.rows) {
    const dayRows = rowsByDate.get(row.date);
    if (dayRows) dayRows.push(row);
    else rowsByDate.set(row.date, [row]);
  }
  const showAnimalBalances = sheet.billingUnit === "animal_day" || sheet.animalDetailEnabled;
  let animalCount = Number(sheet.initialAnimalCount || 0);
  let cageCount = Number(sheet.initialCageCount || 0);
  // 按只计费房间只录只数时笼数为空，打印不补 0：只有显式录入笼数才输出笼数列。
  let cageCountEntered = Number(sheet.initialCageCount || 0) > 0;
  let balanceStarted = animalCount > 0 || cageCount > 0;
  return Array.from({ length: daysInMonth(sheet.month) }, (_, dayIndex) => {
    const date = `${sheet.month}-${String(dayIndex + 1).padStart(2, "0")}`;
    const additions = [];
    const removals = [];
    for (const row of rowsByDate.get(date) ?? []) {
      const added = Number(row.addedCount || 0);
      const removed = Number(row.removedCount || 0);
      if (row.animalCount != null) {
        animalCount = Number(row.animalCount);
      } else if (showAnimalBalances) {
        animalCount = Math.max(animalCount + added - removed, 0);
      }
      if (row.cageCount != null) {
        cageCount = Number(row.cageCount);
        cageCountEntered = true;
      } else if (!showAnimalBalances) {
        cageCount = Math.max(cageCount + added - removed, 0);
      }
      balanceStarted =
        balanceStarted ||
        Boolean(row.addedCount || row.removedCount || row.animalCount != null || row.cageCount != null);
      if (row.addedCount) additions.push(formatChange(row.addedCount, row.addedType, row.transferInFromIacuc, "转入"));
      if (row.removedCount)
        removals.push(formatChange(row.removedCount, row.removedType, row.transferOutToIacuc, "转出"));
    }
    return {
      date,
      additions: additions.join("、"),
      removals: removals.join("、"),
      // Printouts are a complete monthly ledger, so blank dates carry forward the latest balance.
      animalCount: showAnimalBalances && balanceStarted ? animalCount : null,
      cageCount: balanceStarted && (!showAnimalBalances || cageCountEntered) ? cageCount : null,
    };
  });
}

function daysInMonth(month: string) {
  const [year, value] = month.split("-").map(Number);
  return year && value ? new Date(year, value, 0).getDate() : 31;
}

function headers() {
  return "<td>日期</td><td>新增（购/转/分）</td><td>减少（取/死/转）</td><td>结余总数</td><td>结余笼数</td><td>经手人</td>";
}
function dayCells(row: QuantityCalendarDay | null) {
  if (!row) return "<td></td><td></td><td></td><td></td><td></td><td></td>";
  const cages = row.inferredCageCount == null ? (row.cageCount ?? "") : `${row.inferredCageCount}*`;
  return `<td>${escapeHtml(formatDate(row.date))}</td><td>${escapeHtml(row.additions)}</td><td>${escapeHtml(row.removals)}</td><td class="num">${row.animalCount ?? ""}</td><td class="num">${cages}</td><td></td>`;
}
function formatChange(count: number, type: string, transfer: string, transferType: string) {
  const short =
    ({ 购入: "购", 转入: "转", 分笼: "分", 取材: "取", 死亡: "死", 转出: "转" } as Record<string, string>)[type] ||
    type;
  return `${count}${short ? `（${short}${type === transferType && transfer ? ` ${transfer}` : ""}）` : ""}`;
}
function formatDate(value: string) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}` : value;
}
function escapeHtml(value: unknown) {
  return String(value || "").replace(
    /[&<>"']/g,
    (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] || character,
  );
}
function printStyles() {
  return `@page{size:A4 portrait;margin:10mm}*{box-sizing:border-box}body{margin:0;color:#000;background:#fff;font-family:"Arial","Helvetica Neue","Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif;font-size:9px}.sheet-page{min-height:276mm;page-break-after:always}.sheet-page:last-child{page-break-after:auto}.sheet-topline{font-size:8px;margin-bottom:4px}.sheet-table,.custom-billing-table{border-collapse:collapse;width:100%;table-layout:fixed}.sheet-table th,.sheet-table td,.custom-billing-table th,.custom-billing-table td{border:1px solid #000;padding:3px 4px;text-align:center;vertical-align:middle;word-break:break-all}.sheet-table .title{font-size:18px;padding:8px 0;font-weight:700}.sheet-table .note{color:#c80000;font-weight:700;text-align:left;line-height:1.35}.sheet-table .meta,.sheet-table .label,.sheet-table .footer-row{font-weight:700}.sheet-table .footer-row{text-align:left;height:26px}.sheet-table .num,.custom-billing-table .num{font-variant-numeric:tabular-nums}.custom-billing-details h2{font-size:18px;margin:8px 0}.custom-billing-details p{margin:5px 0}.custom-billing-table th{font-weight:700;background:#f1f5f4}.custom-billing-table td{height:9mm}.custom-billing-note{margin-top:8px!important;line-height:1.5}@media print{body{print-color-adjust:exact;-webkit-print-color-adjust:exact}}`;
}
