import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { locateDate, extractWords, stampDate, formatDate, LabelError } from "../core.js";
import { loadPdfLib, fixture } from "./helpers.js";

const PDFLib = loadPdfLib();
const shu = fixture("shu.pdf");

test("formatDate: ГГГГ-ММ-ДД → ДД.ММ.ГГГГ", () => {
  assert.equal(formatDate("2026-12-07"), "07.12.2026");
  assert.throws(() => formatDate(""), (e) => e instanceof LabelError && e.code === "BAD_DATE");
});

test("вставка даты: тот же размер страницы, исходный текст не тронут, файл для просмотра", async () => {
  const field = await locateDate(PDFLib, shu);
  const out = await stampDate(PDFLib, shu, field, "07.12.2026");
  const doc = await PDFLib.PDFDocument.load(out);
  assert.equal(doc.getPageCount(), 1);
  const { width, height } = doc.getPage(0).getSize();
  assert.deepEqual([Math.round(width), Math.round(height)], [283, 449]);
  const streams = (d) => { const c = d.getPage(0).node.Contents(); return c instanceof PDFLib.PDFArray ? c.size() : 1; };
  assert.ok(streams(doc) > streams(await PDFLib.PDFDocument.load(shu)), "на странице нет нарисованной даты");
  assert.deepEqual((await extractWords(PDFLib, out)).map((w) => w.text), (await extractWords(PDFLib, shu)).map((w) => w.text));
  mkdirSync(new URL("./out/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./out/shu-date.pdf", import.meta.url), out);
});

test("дата в неверном виде — BAD_DATE", async () => {
  const field = await locateDate(PDFLib, shu);
  await assert.rejects(stampDate(PDFLib, shu, field, "2026-12-07"), (e) => e.code === "BAD_DATE");
});

test("дата не помещается до правого края страницы — DATE_DOES_NOT_FIT", async () => {
  const field = { ...(await locateDate(PDFLib, shu)), x: 250 };
  await assert.rejects(stampDate(PDFLib, shu, field, "07.12.2026"), (e) => e.code === "DATE_DOES_NOT_FIT");
});
