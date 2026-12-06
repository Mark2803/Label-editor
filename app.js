// Страница «Потребительские этикетки». pdf-lib подключён отдельным <script> (глобальный PDFLib).
import { locateFields, stampLabel, fitQuantity, formatDate, LabelError } from "./core.js";
import { makeZip, safeName, uniqueNames, labelFileName } from "./zip.js";

const PDFLib = window.PDFLib;
const CHECKED_KEY = "consumer-labels:checked";
const app = document.getElementById("app");

const state = {
  version: 0,
  presets: [],        // { id, name, templateId, templateName, quantities: number[], qtyText }
  dirty: false,
  checked: new Set(),
  analysis: new Map(), // templateId → { fields } | { error }
  templates: new Map(), // templateId → Uint8Array
  date: new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10),
  message: null,       // { kind: "alert" | "ok", text, reload? }
  busy: "",
  sessionLost: false,
};

// ---------- API ----------

class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

async function api(path, init = {}) {
  let res;
  try {
    res = await fetch(`api/${path}`, { credentials: "same-origin", ...init });
  } catch {
    throw new ApiError(0, "NETWORK", "Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.");
  }
  if (res.headers.get("content-type")?.includes("application/pdf")) return new Uint8Array(await res.arrayBuffer());
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) state.sessionLost = true;
    throw new ApiError(res.status, body.error?.code, body.error?.message ?? "Ошибка на сервере.");
  }
  return body.data;
}

// ---------- Разбор ----------

function parseQuantities(text) {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  const bad = parts.filter((p) => !/^\d+$/.test(p) || Number(p) < 1 || Number(p) > 999);
  if (bad.length) return { error: `Количество — целые числа от 1 до 999: «${bad[0]}» не подходит.` };
  return { quantities: [...new Set(parts.map(Number))] };
}

/** Что не так с чаем (для печати): null — всё в порядке. */
function presetProblem(p) {
  const q = parseQuantities(p.qtyText);
  if (q.error) return q.error;
  if (!q.quantities.length) return "Впишите количества, например: 2, 6, 10.";
  const a = state.analysis.get(p.templateId);
  if (!a) return "Шаблон проверяется…";
  if (a.error) return a.error;
  for (const n of q.quantities) {
    try { fitQuantity(a.fields, n); } catch (e) { return e.message; }
  }
  return null;
}

async function templateBytes(id) {
  if (!state.templates.has(id)) state.templates.set(id, await api(`templates/${id}`));
  return state.templates.get(id);
}

async function analyze(templateId) {
  if (state.analysis.has(templateId)) return;
  try {
    state.analysis.set(templateId, { fields: await locateFields(PDFLib, await templateBytes(templateId)) });
  } catch (e) {
    state.analysis.set(templateId, { error: e instanceof LabelError || e instanceof ApiError ? e.message : "Не удалось прочитать шаблон." });
  }
  render();
}

// ---------- Действия ----------

function saveChecked() {
  try { localStorage.setItem(CHECKED_KEY, JSON.stringify([...state.checked])); } catch { /* браузер без хранилища */ }
}

function loadChecked() {
  try { return new Set(JSON.parse(localStorage.getItem(CHECKED_KEY) ?? "[]")); } catch { return new Set(); }
}

function markDirty() {
  state.dirty = true;
  state.message = null;
  render();
}

function show(kind, text, extra = {}) {
  state.message = { kind, text, ...extra };
  render();
}

function report(e) {
  if (e instanceof ApiError && e.status === 409) show("alert", e.message, { reload: true });
  else show("alert", e.message || "Что-то пошло не так.");
}

async function loadPresets() {
  const data = await api("presets");
  state.version = data.version;
  state.presets = data.presets.map((p) => ({ ...p, qtyText: p.quantities.join(", ") }));
  state.dirty = false;
  const ids = new Set(state.presets.map((p) => p.id));
  state.checked = new Set([...loadChecked()].filter((id) => ids.has(id)));
  render();
  for (const p of state.presets) analyze(p.templateId);
}

function pickPdf() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/pdf,.pdf";
    input.onchange = () => resolve(input.files[0] ?? null);
    input.click();
  });
}

async function uploadTemplate() {
  const file = await pickPdf();
  if (!file) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const t = await api("templates", {
    method: "POST",
    headers: { "Content-Type": "application/pdf", "X-File-Name": encodeURIComponent(file.name) },
    body: bytes,
  });
  state.templates.set(t.id, bytes);
  return t;
}

const newPresetId = () => "p_" + [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");

async function addTea() {
  try {
    const t = await uploadTemplate();
    if (!t) return;
    const p = { id: newPresetId(), name: t.name.replace(/\.pdf$/i, ""), templateId: t.id, templateName: t.name, quantities: [], qtyText: "" };
    state.presets.push(p);
    state.checked.add(p.id);
    saveChecked();
    markDirty();
    analyze(t.id);
  } catch (e) { report(e); }
}

async function replaceTemplate(p) {
  try {
    const t = await uploadTemplate();
    if (!t) return;
    p.templateId = t.id;
    p.templateName = t.name;
    markDirty();
    analyze(t.id);
  } catch (e) { report(e); }
}

async function save() {
  for (const p of state.presets) {
    if (!p.name.trim()) return show("alert", "У одного из чаёв пустое название.");
    const q = parseQuantities(p.qtyText);
    if (q.error) return show("alert", `«${p.name}»: ${q.error}`);
  }
  state.busy = "Сохраняю…";
  render();
  try {
    const presets = state.presets.map((p) => ({
      id: p.id, name: p.name.trim(), templateId: p.templateId, templateName: p.templateName, quantities: parseQuantities(p.qtyText).quantities,
    }));
    const { version } = await api("presets", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ baseVersion: state.version, presets }) });
    state.version = version;
    state.dirty = false;
    state.busy = "";
    show("ok", "Преднастройки сохранены.");
  } catch (e) {
    state.busy = "";
    report(e);
  }
}

function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function preview(p) {
  const problem = presetProblem(p);
  if (problem) return show("alert", `«${p.name}»: ${problem}`);
  const tab = window.open("", "_blank"); // открыть сразу, пока действует клик (иначе браузер заблокирует вкладку)
  try {
    const qty = parseQuantities(p.qtyText).quantities[0];
    const bytes = await stampLabel(PDFLib, await templateBytes(p.templateId), state.analysis.get(p.templateId).fields, { quantity: qty, date: formatDate(state.date) });
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    if (tab) tab.location.href = url;
    else download(bytes, `${safeName(p.name)}_${qty}.pdf`, "application/pdf");
  } catch (e) {
    tab?.close();
    report(e);
  }
}

async function apply() {
  let date;
  try { date = formatDate(state.date); } catch (e) { return show("alert", e.message); }
  const chosen = state.presets.filter((p) => state.checked.has(p.id));
  if (!chosen.length) return show("alert", "Отметьте галочками чаи, для которых нужны этикетки.");
  const problems = chosen.map((p) => [p, presetProblem(p)]).filter(([, e]) => e);
  if (problems.length) return show("alert", "Архив не собран: " + problems.map(([p, e]) => `«${p.name}» — ${e}`).join("; "));
  const folders = uniqueNames(chosen.map((p) => safeName(p.name)));
  const total = chosen.reduce((s, p) => s + parseQuantities(p.qtyText).quantities.length, 0);
  const files = [];
  try {
    for (const [i, p] of chosen.entries()) {
      const bytes = await templateBytes(p.templateId);
      const { fields } = state.analysis.get(p.templateId);
      for (const qty of parseQuantities(p.qtyText).quantities) {
        state.busy = `Готово ${files.length} из ${total}…`;
        render();
        files.push({ name: labelFileName(folders[i], qty, fields.unit, date), data: await stampLabel(PDFLib, bytes, fields, { quantity: qty, date }) });
      }
    }
    download(makeZip(files), `Этикетки_${date}.zip`, "application/zip");
    state.busy = "";
    show("ok", `Архив готов: ${plural(files.length, "этикетка", "этикетки", "этикеток")}, ${plural(chosen.length, "чай", "чая", "чаёв")}.`);
  } catch (e) {
    state.busy = "";
    report(e);
  }
}

// ---------- Отрисовка ----------

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  const word = m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
  return `${n} ${word}`;
}

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "className") el.className = v;
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
  return el;
}

function statusNode(problem) {
  return problem ? h("span", { className: "status-err" }, problem) : h("span", { className: "status-ok" }, "✓ готов");
}

function row(p) {
  const qty = parseQuantities(p.qtyText);
  const status = h("td", {});
  const tr = h("tr", {});
  // Ввод обновляет только эту строку: перерисовка всей таблицы съедала бы нажатие кнопки сразу после ввода.
  const refresh = () => {
    const problem = presetProblem(p);
    status.replaceChildren(statusNode(problem));
    tr.className = problem && state.checked.has(p.id) ? "problem" : "";
  };
  const name = h("input", { className: "input", value: p.name, maxlength: 100, "aria-label": "Название чая", "data-key": `${p.id}:name`,
    oninput: (e) => { p.name = e.target.value; state.dirty = true; renderTop(); } });
  const qtyInput = h("input", { className: "input" + (qty.error ? " invalid" : ""), value: p.qtyText, placeholder: "2, 6, 10, 15, 20 или 100, 250", "aria-label": "Количества", "data-key": `${p.id}:qty`,
    oninput: (e) => { p.qtyText = e.target.value; state.dirty = true; e.target.classList.toggle("invalid", Boolean(parseQuantities(p.qtyText).error)); refresh(); renderTop(); } });
  refresh();
  tr.append(
    h("td", { className: "c-check" }, h("input", { type: "checkbox", checked: state.checked.has(p.id), "aria-label": `Печатать ${p.name}`,
      onchange: (e) => { e.target.checked ? state.checked.add(p.id) : state.checked.delete(p.id); saveChecked(); refresh(); renderCount(); } })),
    h("td", { className: "c-name" }, name),
    h("td", { className: "c-qty" }, qtyInput),
    h("td", { className: "c-file" }, h("div", {}, p.templateName), h("button", { className: "link", onclick: () => replaceTemplate(p) }, "Заменить шаблон")),
    status,
    h("td", { className: "nowrap" },
      h("button", { className: "link", onclick: () => preview(p) }, "Посмотреть"),
      h("button", { className: "link danger", onclick: () => {
        if (!confirm(`Удалить «${p.name}» из списка? Изменение вступит в силу после «Сохранить изменения».`)) return;
        state.presets = state.presets.filter((x) => x !== p);
        state.checked.delete(p.id);
        saveChecked();
        markDirty();
      } }, "Удалить")));
  return tr;
}

let topEl = null;
let countEl = null;
function renderCount() {
  if (countEl && !state.busy) countEl.textContent = `Отмечено: ${state.presets.filter((p) => state.checked.has(p.id)).length} из ${state.presets.length}`;
}

function renderTop() {
  const saveBtn = topEl?.querySelector("[data-save]");
  if (saveBtn) {
    saveBtn.disabled = !state.dirty || Boolean(state.busy);
    saveBtn.textContent = state.dirty ? "Сохранить изменения" : "Сохранено";
  }
}

/** Перерисовка всей страницы с сохранением поля, где стоит курсор (иначе ввод и Tab теряют фокус). */
function render() {
  const active = document.activeElement;
  const key = active?.dataset?.key;
  const sel = key ? [active.selectionStart, active.selectionEnd] : null;
  draw();
  if (key) {
    const el = app.querySelector(`[data-key="${key}"]`);
    if (el) { el.focus(); try { el.setSelectionRange(...sel); } catch { /* поле без выделения */ } }
  }
}

function draw() {
  if (state.sessionLost && !state.presets.length) {
    app.replaceChildren(h("h1", {}, "Потребительские этикетки"),
      h("div", { className: "alert" }, "Доступ закрыт. Откройте инструмент из админки → «Менеджмент» (PIN-код)."));
    return;
  }
  const busy = Boolean(state.busy);
  topEl = h("div", { className: "top" },
    h("div", {}, h("h1", {}, "Потребительские этикетки"),
      h("p", { className: "muted" }, "Отметьте чаи, выберите дату фасовки и скачайте архив: по папке на чай, по PDF на каждое количество (до 999 — штуки или граммы, как в шаблоне).")),
    h("div", { className: "actions" },
      h("button", { className: "btn secondary", onclick: addTea, disabled: busy }, "+ Добавить чай"),
      h("button", { className: "btn", "data-save": true, onclick: save, disabled: !state.dirty || busy }, state.dirty ? "Сохранить изменения" : "Сохранено")));

  const toolbar = h("div", { className: "panel toolbar" },
    h("label", { className: "field" }, "Дата фасовки",
      h("input", { className: "input", type: "date", value: state.date, style: "width:auto", onchange: (e) => { state.date = e.target.value; } })),
    h("button", { className: "btn secondary", onclick: () => { state.presets.forEach((p) => state.checked.add(p.id)); saveChecked(); render(); } }, "Выбрать все"),
    h("button", { className: "btn secondary", onclick: () => { state.checked.clear(); saveChecked(); render(); } }, "Снять все"),
    h("button", { className: "btn", onclick: apply, disabled: busy }, "Применить — скачать архив"),
    countEl = h("span", { className: "muted" }, state.busy || ""));
  renderCount();

  const messages = [];
  if (state.sessionLost) messages.push(h("div", { className: "alert" }, "Сеанс истёк. Откройте инструмент заново из «Менеджмента». Несохранённые изменения на этой странице пропадут при закрытии."));
  if (state.message) {
    messages.push(h("div", { className: state.message.kind }, state.message.text,
      state.message.reload ? h("button", { className: "link", onclick: () => { if (!state.dirty || confirm("Несохранённые изменения пропадут. Обновить?")) loadPresets().catch(report); } }, " Обновить") : null));
  }

  const table = state.presets.length
    ? h("div", { className: "table-wrap" }, h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, ""), h("th", {}, "Чай"), h("th", {}, "Количества"), h("th", {}, "Шаблон"), h("th", {}, "Проверка"), h("th", {}, ""))),
        h("tbody", {}, state.presets.map(row))))
    : h("div", { className: "panel empty muted" }, "Пока нет чаёв. Нажмите «+ Добавить чай» и выберите PDF этикетки из Figma.");

  app.replaceChildren(topEl, toolbar, ...messages, table);
}

// ---------- Запуск ----------

window.addEventListener("beforeunload", (e) => { if (state.dirty) e.preventDefault(); });

(async () => {
  const token = new URLSearchParams(location.hash.slice(1)).get("t");
  if (token) {
    history.replaceState(null, "", location.pathname + location.search);
    try { await api("login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) }); } catch { /* ниже /me скажет */ }
  }
  try {
    const me = await api("me");
    if (!me.authenticated) { state.sessionLost = true; render(); return; }
    state.sessionLost = false;
    await loadPresets();
  } catch (e) {
    report(e);
  }
})();
