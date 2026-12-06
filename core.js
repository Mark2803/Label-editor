// Работа с шаблоном этикетки: поиск полей «Количество: … шт.» и «Дата фасовки:» и вставка значений.
// Модуль без DOM: его подключает страница (app.js) и тесты в Node. pdf-lib передаётся параметром (PDFLib).

import { GLYPHS } from "./glyphs.js";

export class LabelError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ---------- Матрицы PDF: [a b c d e f] ----------

const IDENTITY = [1, 0, 0, 1, 0, 0];
const mul = (m, n) => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// ---------- Разбор потока содержимого ----------

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set("()<>[]{}/%".split("").map((c) => c.charCodeAt(0)));

/** Строка PDF как массив кодов байтов. */
class PdfString {
  constructor(bytes) { this.bytes = bytes; }
}

function* tokenize(src) {
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src.charCodeAt(i);
    if (WS.has(c)) { i++; continue; }
    if (c === 37) { while (i < n && src[i] !== "\n" && src[i] !== "\r") i++; continue; } // %
    if (c === 40) { // ( строка )
      const bytes = [];
      let depth = 1;
      i++;
      while (i < n && depth > 0) {
        let ch = src.charCodeAt(i++);
        if (ch === 92) { // \
          const e = src[i++];
          const map = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
          if (e in map) bytes.push(map[e]);
          else if (e >= "0" && e <= "7") {
            let oct = e;
            while (oct.length < 3 && src[i] >= "0" && src[i] <= "7") oct += src[i++];
            bytes.push(parseInt(oct, 8) & 255);
          } else if (e === "\r") { if (src[i] === "\n") i++; } else if (e !== "\n") bytes.push(e.charCodeAt(0));
          continue;
        }
        if (ch === 40) depth++;
        if (ch === 41 && --depth === 0) break;
        bytes.push(ch);
      }
      yield new PdfString(bytes);
      continue;
    }
    if (c === 60 && src[i + 1] === "<") { i += 2; yield "<<"; continue; }
    if (c === 62 && src[i + 1] === ">") { i += 2; yield ">>"; continue; }
    if (c === 60) { // <hex>
      const end = src.indexOf(">", i);
      const hex = src.slice(i + 1, end).replace(/\s+/g, "");
      const bytes = [];
      for (let k = 0; k < hex.length; k += 2) bytes.push(parseInt((hex.slice(k, k + 2) + "0").slice(0, 2), 16));
      i = end + 1;
      yield new PdfString(bytes);
      continue;
    }
    if (c === 91 || c === 93 || c === 123 || c === 125) { i++; yield src[i - 1]; continue; }
    if (c === 47) { // /Имя
      let j = i + 1;
      while (j < n && !WS.has(src.charCodeAt(j)) && !DELIM.has(src.charCodeAt(j))) j++;
      yield { name: src.slice(i + 1, j) };
      i = j;
      continue;
    }
    let j = i;
    while (j < n && !WS.has(src.charCodeAt(j)) && !DELIM.has(src.charCodeAt(j))) j++;
    if (j === i) { i++; continue; }
    const word = src.slice(i, j);
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) { yield Number(word); continue; }
    if (word === "BI") { // встроенная картинка: пропустить до EI
      const ei = src.indexOf("EI", src.indexOf("ID", i));
      i = ei < 0 ? n : ei + 2;
      continue;
    }
    yield { op: word };
  }
}

/** Операторы с операндами; массивы собираются в JS-массивы, словари пропускаются как null. */
function* operations(src) {
  const stack = [];
  const nest = [];
  for (const t of tokenize(src)) {
    if (t === "[" || t === "<<") { nest.push(stack.length); stack.push(t); continue; }
    if (t === "]" || t === ">>") {
      const start = nest.pop();
      const items = stack.splice(start);
      stack.push(t === "]" ? items.slice(1) : null);
      continue;
    }
    if (t && t.op) {
      if (nest.length) { stack.push(t); continue; }
      yield { op: t.op, args: stack.splice(0) };
      continue;
    }
    stack.push(t);
  }
}

// ---------- Шрифты ----------

function parseToUnicode(text) {
  const map = new Map();
  const hexToStr = (h) => {
    let s = "";
    for (let k = 0; k + 4 <= h.length; k += 4) s += String.fromCharCode(parseInt(h.slice(k, k + 4), 16));
    if (h.length === 2) s = String.fromCharCode(parseInt(h, 16));
    return s;
  };
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(m[1], 16), hexToStr(m[2]));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]+>|\[[^\]]*\])/g)) {
      const lo = parseInt(m[1], 16);
      const hi = parseInt(m[2], 16);
      if (m[3].startsWith("[")) {
        [...m[3].matchAll(/<([0-9a-fA-F]+)>/g)].forEach((d, k) => map.set(lo + k, hexToStr(d[1])));
      } else {
        const base = m[3].slice(1, -1);
        const head = base.slice(0, -4);
        const last = parseInt(base.slice(-4), 16);
        for (let code = lo; code <= hi; code++) map.set(code, hexToStr(head + (last + code - lo).toString(16).padStart(4, "0")));
      }
    }
  }
  return map;
}

function streamText(PDFLib, stream) {
  const bytes = stream instanceof PDFLib.PDFRawStream
    ? PDFLib.decodePDFRawStream(stream).decode()
    : stream.getContents();
  let s = "";
  for (let k = 0; k < bytes.length; k += 8192) s += String.fromCharCode.apply(null, bytes.subarray(k, k + 8192));
  return s;
}

function loadFont(PDFLib, context, dict) {
  const N = (n) => PDFLib.PDFName.of(n);
  const num = (o) => (o && typeof o.asNumber === "function" ? o.asNumber() : 0);
  const subtype = dict.get(N("Subtype"))?.toString();
  const twoByte = subtype === "/Type0";
  const toUni = dict.lookup(N("ToUnicode"));
  const unicode = toUni ? parseToUnicode(streamText(PDFLib, toUni)) : new Map();
  const widths = new Map();
  let scale = 1 / 1000;
  let defaultWidth = twoByte ? 1000 : 0;
  if (twoByte) {
    const desc = dict.lookup(N("DescendantFonts"), PDFLib.PDFArray)?.lookup(0, PDFLib.PDFDict);
    if (desc?.get(N("DW"))) defaultWidth = num(desc.lookup(N("DW")));
    const w = desc?.lookup(N("W"), PDFLib.PDFArray);
    for (let k = 0; w && k < w.size(); ) {
      const first = num(w.lookup(k));
      const next = w.lookup(k + 1);
      if (next instanceof PDFLib.PDFArray) {
        for (let j = 0; j < next.size(); j++) widths.set(first + j, num(next.lookup(j)));
        k += 2;
      } else {
        for (let code = first; code <= num(next); code++) widths.set(code, num(w.lookup(k + 2)));
        k += 3;
      }
    }
  } else {
    const first = num(dict.lookup(N("FirstChar")));
    const w = dict.lookup(N("Widths"), PDFLib.PDFArray);
    for (let k = 0; w && k < w.size(); k++) widths.set(first + k, num(w.lookup(k)));
    const fm = dict.lookup(N("FontMatrix"), PDFLib.PDFArray);
    if (subtype === "/Type3" && fm) scale = num(fm.lookup(0));
  }
  return {
    twoByte,
    codes: (bytes) => {
      if (!twoByte) return bytes;
      const out = [];
      for (let k = 0; k + 1 < bytes.length; k += 2) out.push(bytes[k] * 256 + bytes[k + 1]);
      return out;
    },
    width: (code) => (widths.has(code) ? widths.get(code) : defaultWidth) * scale,
    char: (code) => (unicode.has(code) ? unicode.get(code) : twoByte ? "" : String.fromCharCode(code)),
  };
}

// ---------- Текст страницы ----------

/** Глифы страницы с координатами: { ch, x0, x1, baseline, size, pageIndex }. */
function pageGlyphs(PDFLib, doc, page, pageIndex) {
  const N = (n) => PDFLib.PDFName.of(n);
  const contents = page.node.Contents();
  if (!contents) return [];
  const streams = contents instanceof PDFLib.PDFArray
    ? contents.asArray().map((r) => doc.context.lookup(r))
    : [contents];
  const src = streams.map((s) => streamText(PDFLib, s)).join("\n");
  const fontDict = page.node.Resources()?.lookup(N("Font"), PDFLib.PDFDict);
  const fontCache = new Map();
  const getFont = (name) => {
    if (!fontCache.has(name)) {
      const d = fontDict?.lookup(N(name), PDFLib.PDFDict);
      fontCache.set(name, d ? loadFont(PDFLib, doc.context, d) : null);
    }
    return fontCache.get(name);
  };

  const glyphs = [];
  const gstack = [];
  let ctm = IDENTITY;
  let tm = IDENTITY;
  let tlm = IDENTITY;
  let font = null;
  let fs = 1;
  let tc = 0;
  let tw = 0;
  let th = 1;
  let tl = 0;
  let rise = 0;

  const show = (str) => {
    if (!font || !(str instanceof PdfString)) return;
    for (const code of font.codes(str.bytes)) {
      const advance = (font.width(code) * fs + tc + (!font.twoByte && code === 32 ? tw : 0)) * th;
      const m = mul(tm, ctm);
      const [x0, y0] = apply(m, 0, rise);
      const [x1] = apply(m, advance, rise);
      const size = fs * Math.hypot(m[2], m[3]);
      glyphs.push({ ch: font.char(code), x0, x1, baseline: y0, size, pageIndex });
      tm = mul([1, 0, 0, 1, advance, 0], tm);
    }
  };
  const nextLine = (tx, ty) => { tlm = mul([1, 0, 0, 1, tx, ty], tlm); tm = tlm; };

  for (const { op, args } of operations(src)) {
    switch (op) {
      case "q": gstack.push(ctm); break;
      case "Q": ctm = gstack.pop() ?? IDENTITY; break;
      case "cm": ctm = mul(args.slice(-6), ctm); break;
      case "BT": tm = tlm = IDENTITY; break;
      case "Tm": tm = tlm = args.slice(-6); break;
      case "Td": nextLine(args[0], args[1]); break;
      case "TD": tl = -args[1]; nextLine(args[0], args[1]); break;
      case "T*": nextLine(0, -tl); break;
      case "Tf": font = getFont(args[0]?.name); fs = args[1]; break;
      case "Tc": tc = args[0]; break;
      case "Tw": tw = args[0]; break;
      case "Tz": th = args[0] / 100; break;
      case "TL": tl = args[0]; break;
      case "Ts": rise = args[0]; break;
      case "Tj": show(args[0]); break;
      case "'": nextLine(0, -tl); show(args[0]); break;
      case "\"": tw = args[0]; tc = args[1]; nextLine(0, -tl); show(args[2]); break;
      case "TJ":
        for (const item of args[0] ?? []) {
          if (typeof item === "number") tm = mul([1, 0, 0, 1, (-item / 1000) * fs * th, 0], tm);
          else show(item);
        }
        break;
      default: break;
    }
  }
  return glyphs;
}

/** Склеивает глифы в слова: одна строка, без пробела и без зазора. */
export function groupWords(glyphs) {
  const words = [];
  let cur = null;
  for (const g of glyphs) {
    // Figma кладёт перенос строки внутрь знака (« \n») — пробельные символы в любом месте знака разрывают слово.
    const text = g.ch.replace(/\s/g, "");
    if (/^\s/.test(g.ch)) cur = null;
    if (text === "") { cur = null; continue; }
    const joins = cur && cur.pageIndex === g.pageIndex && Math.abs(cur.baseline - g.baseline) < 0.5
      && Math.abs(g.x0 - cur.x1) < 0.3 * g.size;
    if (joins) {
      cur.text += text;
      cur.x1 = g.x1;
    } else {
      cur = { text, x0: g.x0, x1: g.x1, baseline: g.baseline, size: g.size, pageIndex: g.pageIndex };
      words.push(cur);
    }
    if (/\s$/.test(g.ch)) cur = null;
  }
  return words;
}

async function loadDoc(PDFLib, bytes) {
  try {
    return await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
  } catch {
    throw new LabelError("BAD_PDF", "Файл не похож на PDF или повреждён.");
  }
}

export async function extractWords(PDFLib, bytes) {
  const doc = await loadDoc(PDFLib, bytes);
  return doc.getPages().flatMap((page, i) => groupWords(pageGlyphs(PDFLib, doc, page, i)));
}

const QTY_LABEL = /^(Количество|Вес|Масса|нетто):$/;

/** Поля по словам шаблона. Подпись: «Количество:», «Вес:», «Масса:», «Масса нетто:»;
 *  единица — первое слово справа на той же строке («шт.», «г», «гр.»). */
export function findFields(words) {
  const sameLine = (a, b) => a.pageIndex === b.pageIndex && Math.abs(a.baseline - b.baseline) < 0.5;
  let qty = null;
  for (const w of words.filter((x) => QTY_LABEL.test(x.text))) {
    const unit = words
      .filter((x) => sameLine(x, w) && x.x0 > w.x1 - 0.01)
      .sort((a, b) => a.x0 - b.x0)[0];
    if (unit) { qty = { w, unit }; break; }
  }
  if (!qty) throw new LabelError("FIELD_NOT_FOUND", "В шаблоне не нашлось «Количество: … шт.» (или «Вес: … г»)");
  const date = words.find((x) => x.text === "фасовки:");
  if (!date) throw new LabelError("FIELD_NOT_FOUND", "В шаблоне не нашлось «Дата фасовки:»");
  return {
    pageIndex: qty.w.pageIndex,
    size: qty.w.size,
    qtyLeft: qty.w.x1,
    qtyRight: qty.unit.x0,
    qtyBaseline: qty.w.baseline,
    unit: qty.unit.text.replace(/\.+$/, ""),
    datePageIndex: date.pageIndex,
    dateX: date.x1 + (GLYPHS.chars[" "].advance / GLYPHS.unitsPerEm) * date.size,
    dateBaseline: date.baseline,
    dateSize: date.size,
  };
}

/** Координаты полей количества и даты на шаблоне. */
export async function locateFields(PDFLib, bytes) {
  return findFields(await extractWords(PDFLib, bytes));
}

// ---------- Вставка значений ----------

const MIN_SIZE = 6;
const PAD = 0.3; // зазор до «Количество:» и «шт.», пт

const textWidth = (text, size) =>
  [...text].reduce((sum, ch) => sum + GLYPHS.chars[ch].advance, 0) * size / GLYPHS.unitsPerEm;

/** Видимые границы текста (без боковых полей первой и последней цифры) относительно начала пера. */
export function inkBox(text, size) {
  const chars = [...text].map((ch) => GLYPHS.chars[ch]);
  const scale = size / GLYPHS.unitsPerEm;
  const left = chars[0].xMin * scale;
  const right = (textWidth(text, size) - chars.at(-1).advance * scale) + chars.at(-1).xMax * scale;
  return { left, width: right - left };
}

/** «2026-12-06» (значение календаря) → «06.12.2026». */
export function formatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  if (!m) throw new LabelError("BAD_DATE", "Выберите дату фасовки.");
  return `${m[3]}.${m[2]}.${m[1]}`;
}

/** Размер и левый край числа количества: по центру промежутка, при нехватке места — мельче (не меньше 6). */
export function fitQuantity(fields, quantity) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
    throw new LabelError("BAD_QTY", `Количество «${quantity}» — нужно целое число от 1 до 999.`);
  }
  const text = String(quantity);
  const room = fields.qtyRight - fields.qtyLeft - 2 * PAD;
  let size = fields.size;
  if (inkBox(text, size).width > room) size = room / inkBox(text, 1).width;
  if (size < MIN_SIZE) {
    throw new LabelError("QTY_DOES_NOT_FIT", `Число ${text} не помещается между «Количество:» и «шт.» — раздвиньте место в шаблоне.`);
  }
  const ink = inkBox(text, size);
  const x = (fields.qtyLeft + fields.qtyRight) / 2 - ink.width / 2 - ink.left;
  return { size, x };
}

function drawText(PDFLib, page, text, x, baseline, size) {
  const scale = size / GLYPHS.unitsPerEm;
  for (const ch of text) {
    const glyph = GLYPHS.chars[ch];
    if (glyph.path) page.drawSvgPath(glyph.path, { x, y: baseline, scale, color: PDFLib.rgb(0, 0, 0), borderWidth: 0 });
    x += glyph.advance * scale;
  }
}

/** Готовая этикетка: шаблон + количество + дата («ДД.ММ.ГГГГ»). Остальное содержимое шаблона не меняется. */
export async function stampLabel(PDFLib, templateBytes, fields, { quantity, date }) {
  if (!/^\d{2}\.\d{2}\.\d{4}$/.test(date)) throw new LabelError("BAD_DATE", "Выберите дату фасовки.");
  const { size, x } = fitQuantity(fields, quantity);
  const doc = await loadDoc(PDFLib, templateBytes);
  drawText(PDFLib, doc.getPage(fields.pageIndex), String(quantity), x, fields.qtyBaseline, size);
  drawText(PDFLib, doc.getPage(fields.datePageIndex), date, fields.dateX, fields.dateBaseline, fields.dateSize);
  return doc.save();
}
