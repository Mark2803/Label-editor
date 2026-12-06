import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { locateFields, extractWords, stampLabel, fitQuantity, formatDate, inkBox, LabelError } from "../core.js";
import { loadPdfLib, fixture } from "./helpers.js";

const PDFLib = loadPdfLib();
const shu = fixture("shu.pdf");
const fieldsP = locateFields(PDFLib, shu);

test("formatDate: ГГГГ-ММ-ДД → ДД.ММ.ГГГГ", () => {
  assert.equal(formatDate("2026-12-06"), "06.12.2026");
  assert.throws(() => formatDate("06.12.2026"), (e) => e instanceof LabelError && e.code === "BAD_DATE");
});

test("две цифры на «Шу» — размер 11, по центру промежутка", async () => {
  const f = await fieldsP;
  for (const q of [20, 99]) {
    const { size, x } = fitQuantity(f, q);
    assert.equal(size, 11);
    const ink = inkBox(String(q), size);
    assert.ok(Math.abs(x + ink.left + ink.width / 2 - (f.qtyLeft + f.qtyRight) / 2) < 0.01);
  }
});

test("узкий промежуток — шрифт уменьшается, но не меньше 6", () => {
  const f = { size: 11, qtyLeft: 0, qtyRight: 10 };
  const { size, x } = fitQuantity(f, 99);
  assert.ok(size >= 6 && size < 11, String(size));
  const ink = inkBox("99", size);
  assert.ok(x + ink.left >= 0.3 - 1e-9 && x + ink.left + ink.width <= 9.7 + 1e-9);
});

test("слишком узкий промежуток — QTY_DOES_NOT_FIT", () => {
  assert.throws(() => fitQuantity({ size: 11, qtyLeft: 0, qtyRight: 6 }, 99), (e) => e.code === "QTY_DOES_NOT_FIT" && /99/.test(e.message));
});

test("количество вне 1…999 — BAD_QTY", async () => {
  const f = await fieldsP;
  for (const q of [0, 1000, 2.5, NaN]) assert.throws(() => fitQuantity(f, q), (e) => e.code === "BAD_QTY");
});

test("три цифры на «Шу» помещаются мельче, но не меньше 6", async () => {
  const f = await fieldsP;
  for (const q of [100, 999]) {
    const { size, x } = fitQuantity(f, q);
    assert.ok(size >= 6 && size < 11, String(size));
    const ink = inkBox(String(q), size);
    assert.ok(x + ink.left >= f.qtyLeft + 0.3 - 1e-9 && x + ink.left + ink.width <= f.qtyRight - 0.3 + 1e-9);
  }
});

test("вставка: тот же размер страницы, исходный текст не тронут, файл для просмотра", async () => {
  const f = await fieldsP;
  const out = await stampLabel(PDFLib, shu, f, { quantity: 20, date: "06.12.2026" });
  const doc = await PDFLib.PDFDocument.load(out);
  assert.equal(doc.getPageCount(), 1);
  const { width, height } = doc.getPage(0).getSize();
  assert.deepEqual([Math.round(width), Math.round(height)], [283, 449]);
  const streams = (d) => { const c = d.getPage(0).node.Contents(); return c instanceof PDFLib.PDFArray ? c.size() : 1; };
  assert.ok(streams(doc) > streams(await PDFLib.PDFDocument.load(shu)), "на странице нет нарисованных цифр");
  const before = (await extractWords(PDFLib, shu)).map((w) => w.text);
  const after = (await extractWords(PDFLib, out)).map((w) => w.text);
  assert.deepEqual(after, before);
  mkdirSync(new URL("./out/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./out/shu-20.pdf", import.meta.url), out);
});
