import { execFileSync } from "node:child_process";
import type { IntakePrintBatch } from "../../src/contracts/intake";
import type * as IntakeCards from "../../src/react/print/intakeCards";
import { expect, test } from "./fixtures";

for (const layout of [
  { kind: "standard", columns: 2, rows: 7, x: 4, y: 2.5, width: 100, height: 40 },
  { kind: "temporary", columns: 3, rows: 5, x: 5.5, y: 7, width: 65, height: 55 },
] as const) {
  test(`${layout.kind} cards keep their die cuts and 6 mm printer margins across A4 pages`, async ({ page }, info) => {
    const { kind, columns, rows, x, y, width, height } = layout;
    const size = columns * rows;
    const batch: IntakePrintBatch = {
      id: "sample",
      updatedAt: "v1",
      intakePurpose: "housing",
      status: "pending_print",
      batchNo: "（T0000001）2026111801",
      iacuc: "T0000001",
      supplier: "广东药康",
      strainStandard: "C57BL/6J",
      strainRaw: "C57BL/6J",
      specification: "6–8周龄，20–25g",
      pi: "试打样张",
      owner: "测试甲、测试乙",
      roomName: kind === "standard" ? "8101" : "8014",
      intakeDate: "2026-11-18",
      endDate: "2026-12-18",
      quantity: 5 * size,
      finalCardCount: size,
      cards: Array.from({ length: size }, (_, i) => ({ id: String(i), qrId: `TEST-${i + 1}`, suggestedQuantity: "5" })),
    };
    // Import through Vite so the real supplier and strain JSON modules are used.
    await page.goto("/api/health");
    const html = await page.evaluate(
      async ({ batch, kind }) => {
        const path = "/src/react/print/intakeCards.ts";
        const { intakeCardsPrintHtml }: typeof IntakeCards = await import(path);
        const extra = {
          ...batch,
          id: "extra",
          owner: "测试甲、测试乙、测试丙",
          strainStandard: "C57BL/6J-Tg(超长基因工程小鼠品系名称用于版式检查)",
          specification: "6–8周龄，20–25g，雌雄各半，分笼饲养",
          finalCardCount: 1,
        };
        return intakeCardsPrintHtml([batch, extra], {
          kind,
          contactPhones: { sample: "000-00000001 / 000-00000002", extra: "00000000001 / 00000000002 / 00000000003" },
        });
      },
      { batch, kind },
    );
    await page.emulateMedia({ media: "print" });
    await page.evaluate(() => {
      window.print = () => {};
    });
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const pdf = await page.pdf({
      path: info.outputPath(`${kind}.pdf`),
      preferCSSPageSize: true,
      printBackground: true,
    });
    execFileSync(
      process.execPath,
      [
        "scripts/run_python.mjs",
        "-c",
        [
          "import io, subprocess, sys",
          "from PIL import Image, ImageOps",
          "from pypdf import PdfReader",
          "pdf = sys.stdin.buffer.read()",
          "pages = PdfReader(io.BytesIO(pdf)).pages",
          "assert len(pages)==2",
          "assert all(abs(float(p.mediabox.width)-595)<1 and abs(float(p.mediabox.height)-842)<1 for p in pages)",
          // At 254 dpi each millimetre is 10 pixels. Include the PDF renderer's pixel rounding.
          "for n in ('1', '2'):",
          "    cmd = ['pdftoppm', '-f', n, '-l', n, '-singlefile', '-gray', '-r', '254', '-']",
          "    image = Image.open(io.BytesIO(subprocess.check_output(cmd, input=pdf)))",
          "    x0, y0, x1, y1 = ImageOps.invert(image).getbbox()",
          "    margins = (x0, y0, image.width - x1, image.height - y1)",
          "    assert min(margins) >= 60, (n, margins)",
        ].join("\n"),
      ],
      { input: pdf },
    );

    const sheets = await page.locator(".sheet").evaluateAll((sheets) =>
      sheets.map((sheet) => {
        const origin = sheet.getBoundingClientRect();
        const mm = 25.4 / 96;
        function bounds(element: Element) {
          const rect = element.getBoundingClientRect();
          return [
            rect.left - origin.left,
            rect.top - origin.top,
            rect.right - origin.left,
            rect.bottom - origin.top,
          ].map((px) => px * mm);
        }
        return Array.from(sheet.children, (card) => ({
          slot: bounds(card),
          table: bounds(card.querySelector("table")!),
          qr: bounds(card.querySelector("svg")!),
          overflow: Array.from(card.querySelectorAll("td,th"))
            .filter((cell) => cell.scrollWidth > cell.clientWidth + 1)
            .map((cell) => cell.className),
        }));
      }),
    );
    expect(sheets.map((cards) => cards.length)).toEqual([size, 1]);
    for (const cards of sheets) {
      for (const [index, card] of cards.entries()) {
        const left = x + (index % columns) * (width + 2);
        const top = y + Math.floor(index / columns) * (height + 2);
        const expected = [left, top, left + width, top + height];
        card.slot.forEach((actual, i) => expect(Math.abs(actual - expected[i])).toBeLessThan(0.05));
        const [l, t, r, b] = card.table;
        expect(l).toBeGreaterThanOrEqual(Math.max(6, left - 0.05));
        expect(t).toBeGreaterThanOrEqual(Math.max(6, top - 0.05));
        expect(r).toBeLessThanOrEqual(Math.min(204, left + width + 0.05));
        expect(b).toBeLessThanOrEqual(Math.min(291, top + height + 0.05));
        const [ql, qt, qr, qb] = card.qr;
        expect(Math.min(ql - l, qt - t, r - qr, b - qb)).toBeGreaterThanOrEqual(0);
        const qrSize = Math.min(qr - ql, qb - qt);
        expect(qrSize).toBeGreaterThan(16);
        if (kind === "standard") {
          expect(qr - ql).toBeCloseTo(qb - qt, 1);
          if (cards.length === size) expect(qrSize).toBeCloseTo(19, 1);
        }
        expect(card.overflow).toEqual([]);
      }
    }
  });
}
