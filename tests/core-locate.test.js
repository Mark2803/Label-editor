import { test } from "node:test";
import assert from "node:assert/strict";
import { locateDate, extractWords, groupWords, findDate, LabelError } from "../core.js";
import { loadPdfLib, fixture } from "./helpers.js";

const PDFLib = loadPdfLib();
const near = (actual, expected, tol, label) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${label}: ${actual} ≠ ${expected} ±${tol}`);

test("находит «Дата фасовки:» на шаблоне «Шу» (эталон — pdfplumber)", async () => {
  const f = await locateDate(PDFLib, fixture("shu.pdf"));
  assert.equal(f.pageIndex, 0);
  near(f.size, 11, 0.01, "size");
  near(f.x, 187.94 + 3.3, 0.05, "x");
  near(f.baseline, 141, 0.05, "baseline");
});

const word = (text, x0, x1, baseline = 141) => ({ text, x0, x1, baseline, size: 11, pageIndex: 0 });

test("берётся «фасовки:» сразу после «Дата», если слово встречается несколько раз", () => {
  const f = findDate([word("фасовки:", 0, 40, 300), word("Дата", 100, 125), word("фасовки:", 128, 180)]);
  assert.equal(f.baseline, 141);
  assert.ok(Math.abs(f.x - 183.3) < 1e-9);
});

test("читает весь текст шаблона словами", async () => {
  const words = (await extractWords(PDFLib, fixture("shu.pdf"))).map((w) => w.text);
  for (const w of ["Смола", "ПУЭРА", "Количество:", "шт.", "Дата", "фасовки:", "24мес.", "info@tea-master-team.ru"]) {
    assert.ok(words.includes(w), `нет слова ${w}`);
  }
});

test("нет «Дата фасовки:» → понятная ошибка FIELD_NOT_FOUND", async () => {
  const bytes = await remapUnicode(fixture("shu.pdf"), "0444", "0445"); // ф → х: «хасовки:»
  await assert.rejects(locateDate(PDFLib, bytes), (e) => e instanceof LabelError && e.code === "FIELD_NOT_FOUND" && /Дата фасовки/.test(e.message));
});

test("не PDF → BAD_PDF", async () => {
  await assert.rejects(locateDate(PDFLib, new Uint8Array([1, 2, 3])), (e) => e instanceof LabelError && e.code === "BAD_PDF");
});

test("слово, разбитое на два куска текста без зазора, склеивается", () => {
  const g = (ch, x0, x1) => ({ ch, x0, x1, baseline: 141, size: 11, pageIndex: 0 });
  const words = groupWords([g("Ко", 6, 19), g("л", 19, 25.8), g("ич", 25.8, 39.6), g(" ", 39.6, 42.9), g("шт.", 50, 60)]);
  assert.deepEqual(words.map((w) => w.text), ["Колич", "шт."]);
  assert.equal(words[0].x0, 6);
  assert.equal(words[0].x1, 39.6);
});

test("разные строки не склеиваются", () => {
  const words = groupWords([
    { ch: "a", x0: 0, x1: 5, baseline: 141, size: 11, pageIndex: 0 },
    { ch: "b", x0: 5, x1: 10, baseline: 128, size: 11, pageIndex: 0 },
  ]);
  assert.equal(words.length, 2);
});

/** Подменяет в ToUnicode шрифта шаблона один символ на другой (имитация шаблона без нужного слова). */
async function remapUnicode(bytes, fromHex, toHex) {
  const doc = await PDFLib.PDFDocument.load(bytes);
  const fonts = doc.getPage(0).node.Resources().lookup(PDFLib.PDFName.of("Font"), PDFLib.PDFDict);
  for (const [, ref] of fonts.entries()) {
    const font = doc.context.lookup(ref, PDFLib.PDFDict);
    const cmapRef = font.get(PDFLib.PDFName.of("ToUnicode"));
    const stream = doc.context.lookup(cmapRef);
    const text = new TextDecoder().decode(PDFLib.decodePDFRawStream(stream).decode());
    const changed = text.replaceAll(`<${fromHex}>`, `<${toHex}>`);
    assert.notEqual(changed, text, "подмена не сработала");
    font.set(PDFLib.PDFName.of("ToUnicode"), doc.context.register(doc.context.flateStream(changed)));
  }
  return doc.save();
}

test("знак с переносом строки внутри (« \\n») не прилипает к словам", () => {
  const g = (ch, x0, x1) => ({ ch, x0, x1, baseline: 141, size: 11, pageIndex: 0 });
  const words = groupWords([g("пуэра", 0, 30), g("\n", 30, 30), g("Изг", 30, 45)]);
  assert.deepEqual(words.map((w) => w.text), ["пуэра", "Изг"]);
});
