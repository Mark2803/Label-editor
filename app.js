// Страница «Потребительские этикетки». pdf-lib подключён отдельным <script> (глобальный PDFLib).
import { locateDate, stampDate, formatDate, LabelError } from "./core.js";
import { makeZip, safeName, uniqueNames, labelFileName } from "./zip.js";

const PDFLib = window.PDFLib;
const CHECKED_KEY = "consumer-labels:checked";
const app = document.getElementById("app");

const state = {
  version: 0,
  presets: [],        // чаи: { id, name, labels: [{ templateId, name }] }
  dirty: false,
  checked: new Set(),
  analysis: new Map(), // templateId → { field } | { error }
  templates: new Map(), // templateId → Uint8Array
  date: new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10),
  message: null,       // { kind: "alert" | "ok", text, reload? }
  busy: "",
  sessionLost: false,
  save: "saved",       // "saved" | "saving" | "error" — автосохранение
  saveError: "",
  open: new Set(),     // раскрытые чаи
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

/** Что не так с этикеткой: null — готова. */
function labelProblem(label) {
  const a = state.analysis.get(label.templateId);
  if (!a) return "Проверяется…";
  return a.error ?? null;
}

/** Что мешает печати чая: null — всё в порядке. */
function teaProblem(p) {
  if (!p.labels.length) return "Нет этикеток — добавьте PDF.";
  const bad = p.labels.find((l) => labelProblem(l));
  return bad ? `${bad.name}: ${labelProblem(bad)}` : null;
}

async function templateBytes(id) {
  if (!state.templates.has(id)) state.templates.set(id, await api(`templates/${id}`));
  return state.templates.get(id);
}

async function analyze(templateId) {
  if (state.analysis.has(templateId)) return;
  try {
    state.analysis.set(templateId, { field: await locateDate(PDFLib, await templateBytes(templateId)) });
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

// ---------- Автосохранение ----------
// Любое изменение сразу уходит на сервер: отдельной кнопки «Сохранить» нет (её легко не нажать — так терялись этикетки).

let saveTimer = null;
let saving = false;
let saveAgain = false;

/** Изменение структуры (чай, этикетки) — сохранить сразу. */
function commit() {
  state.dirty = true;
  state.message = null;
  scheduleSave(0);
  render();
}

function scheduleSave(delayMs) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, delayMs);
}

async function saveNow() {
  if (saving) { saveAgain = true; return; }
  const empty = state.presets.find((p) => !p.name.trim());
  if (empty) { state.save = "error"; state.saveError = "у чая пустое название — впишите его"; renderTop(); return; }
  saving = true;
  saveAgain = false;
  state.save = "saving";
  renderTop();
  try {
    const presets = state.presets.map((p) => ({ id: p.id, name: p.name.trim(), labels: p.labels }));
    const { version } = await api("presets", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ baseVersion: state.version, presets }) });
    state.version = version;
    state.save = "saved";
    state.saveError = "";
    if (!saveAgain) state.dirty = false;
  } catch (e) {
    saveAgain = false;
    state.save = "error";
    state.saveError = e.message || "сервер не ответил";
    if (e instanceof ApiError && e.status === 409) {
      state.saveError = "открыта другая вкладка с этим инструментом";
      show("alert", "Чаи уже изменены в другой вкладке. Нажмите «Обновить страницу» — подтянутся последние данные, затем повторите изменение здесь.", { reload: true });
    }
    if (e instanceof ApiError && e.status === 401) render();
  } finally {
    saving = false;
    renderTop();
    if (saveAgain) saveNow();
  }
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
  state.presets = data.presets;
  state.dirty = false;
  const ids = new Set(state.presets.map((p) => p.id));
  state.checked = new Set([...loadChecked()].filter((id) => ids.has(id)));
  render();
  for (const p of state.presets) for (const l of p.labels) analyze(l.templateId);
}

function pickPdfs() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/pdf,.pdf";
    input.multiple = true;
    input.onchange = () => resolve([...input.files]);
    input.click();
  });
}

/** Загружает выбранные PDF на сервер; возвращает этикетки { templateId, name } в порядке имён (1, 2, 10 — по числам).
 *  Не загрузившиеся файлы перечисляются в сообщении, загрузившиеся не теряются. */
async function uploadLabels() {
  const files = (await pickPdfs()).sort((x, y) => x.name.localeCompare(y.name, "ru", { numeric: true }));
  const labels = [];
  const failed = [];
  for (const [i, file] of files.entries()) {
    state.busy = `Загружаю ${i + 1} из ${files.length}…`;
    renderTop();
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const t = await api("templates", {
        method: "POST",
        headers: { "Content-Type": "application/pdf", "X-File-Name": encodeURIComponent(file.name) },
        body: bytes,
      });
      state.templates.set(t.id, bytes);
      labels.push({ templateId: t.id, name: t.name });
      analyze(t.id);
    } catch (e) {
      failed.push(`${file.name} — ${e.message}`);
      if (e instanceof ApiError && e.status === 401) break;
    }
  }
  state.busy = "";
  if (failed.length) show("alert", `Не загрузились: ${failed.join("; ")}`);
  return labels;
}

const newPresetId = () => "p_" + [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Название чая по именам файлов: общее начало («Габа 2 шт», «Габа 6 шт» → «Габа»), иначе первое имя. */
function teaNameFrom(names) {
  const bare = names.map((n) => n.replace(/\.pdf$/i, ""));
  let prefix = bare[0] ?? "";
  for (const n of bare) while (!n.startsWith(prefix)) prefix = prefix.slice(0, -1);
  prefix = prefix.replace(/[\s_\-–—.,(]+$/, "").replace(/\s*\d+$/, "").trim();
  return (prefix.length >= 2 ? prefix : bare[0] ?? "").slice(0, 100) || "Новый чай";
}

async function addTea() {
  const labels = await uploadLabels();
  if (!labels.length) { render(); return; }
  const p = { id: newPresetId(), name: teaNameFrom(labels.map((l) => l.name)), labels };
  state.presets.push(p);
  state.checked.add(p.id);
  state.open.add(p.id);
  saveChecked();
  commit();
}

async function addLabels(p) {
  const labels = await uploadLabels();
  if (!labels.length) { render(); return; }
  p.labels.push(...labels);
  state.open.add(p.id);
  commit();
}

function removeTea(p) {
  state.presets = state.presets.filter((x) => x !== p);
  state.checked.delete(p.id);
  saveChecked();
  commit();
}

function removeLabel(p, label) {
  if (p.labels.length === 1) {
    if (confirm(`Это последняя этикетка «${p.name}». Удалить чай целиком?`)) removeTea(p);
    return;
  }
  p.labels = p.labels.filter((x) => x !== label);
  commit();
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

async function preview(label) {
  const problem = labelProblem(label);
  if (problem) return show("alert", `${label.name}: ${problem}`);
  let date;
  try { date = formatDate(state.date); } catch (e) { return show("alert", e.message); }
  const tab = window.open("", "_blank"); // открыть сразу, пока действует клик (иначе браузер заблокирует вкладку)
  try {
    const bytes = await stampDate(PDFLib, await templateBytes(label.templateId), state.analysis.get(label.templateId).field, date);
    if (tab) tab.location.href = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    else download(bytes, labelFileName("", label.name, date).slice(1), "application/pdf");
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
  const problems = chosen.map((p) => [p, teaProblem(p)]).filter(([, e]) => e);
  if (problems.length) return show("alert", "Архив не собран: " + problems.map(([p, e]) => `«${p.name}» — ${e}`).join("; "));
  const folders = uniqueNames(chosen.map((p) => safeName(p.name)));
  const total = chosen.reduce((s, p) => s + p.labels.length, 0);
  const files = [];
  try {
    for (const [i, p] of chosen.entries()) {
      const names = uniqueNames(p.labels.map((l) => labelFileName(folders[i], l.name, date)));
      for (const [k, label] of p.labels.entries()) {
        state.busy = `Готово ${files.length} из ${total}…`;
        render();
        const bytes = await stampDate(PDFLib, await templateBytes(label.templateId), state.analysis.get(label.templateId).field, date);
        files.push({ name: names[k], data: bytes });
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
  return problem ? h("span", { className: "status-err" }, problem) : h("span", { className: "status-ok" }, "✓ готова");
}

function teaCard(p) {
  const isOpen = state.open.has(p.id);
  const card = h("section", { className: "panel tea" + (isOpen ? " open" : "") });
  const summary = h("span", {});
  // Галочка и название обновляют только эту карточку: перерисовка всей страницы съедала бы следующее нажатие.
  const refresh = () => {
    const problem = teaProblem(p);
    summary.replaceChildren(problem ? statusNode(problem) : h("span", { className: "muted" }, plural(p.labels.length, "этикетка", "этикетки", "этикеток")));
    card.classList.toggle("problem", Boolean(problem) && state.checked.has(p.id));
  };
  const toggle = () => { isOpen ? state.open.delete(p.id) : state.open.add(p.id); render(); };
  const head = h("div", { className: "tea-head" },
    h("input", { type: "checkbox", checked: state.checked.has(p.id), "aria-label": `Печатать ${p.name}`,
      onchange: (e) => { e.target.checked ? state.checked.add(p.id) : state.checked.delete(p.id); saveChecked(); refresh(); renderCount(); } }),
    h("button", { className: "toggle", onclick: toggle, "aria-expanded": isOpen ? "true" : "false", "aria-label": `${isOpen ? "Свернуть" : "Развернуть"} ${p.name}` }, isOpen ? "▾" : "▸"),
    h("input", { className: "input tea-name", value: p.name, maxlength: 100, "aria-label": "Название чая", "data-key": `${p.id}:name`,
      oninput: (e) => { p.name = e.target.value; state.dirty = true; scheduleSave(800); } }),
    h("button", { className: "link summary", onclick: toggle }, summary),
    h("span", { className: "spacer" }),
    h("button", { className: "btn secondary", onclick: () => addLabels(p) }, "+ Этикетки"),
    h("button", { className: "link danger", onclick: () => {
      if (confirm(`Удалить «${p.name}» со всеми этикетками?`)) removeTea(p);
    } }, "Удалить чай"));
  refresh();
  card.append(head);
  if (isOpen) {
    card.append(h("ul", { className: "labels" }, p.labels.map((label) => h("li", {},
      h("span", { className: "label-name" }, label.name),
      statusNode(labelProblem(label)),
      h("span", { className: "spacer" }),
      h("button", { className: "link", onclick: () => preview(label) }, "Посмотреть"),
      h("button", { className: "link danger", onclick: () => removeLabel(p, label) }, "Убрать")))));
  }
  return card;
}

let topEl = null;
let countEl = null;
function renderCount() {
  if (countEl && !state.busy) countEl.textContent = `Отмечено: ${state.presets.filter((p) => state.checked.has(p.id)).length} из ${state.presets.length}`;
}

function saveStatusNode() {
  if (state.busy) return h("span", { className: "muted" }, state.busy);
  if (state.save === "saving" || (state.dirty && state.save !== "error")) return h("span", { className: "muted" }, "Сохраняю…");
  if (state.save === "error") {
    return h("span", { className: "save-error" }, `Не сохранено: ${state.saveError.replace(/[.\s]+$/, "")}. `,
      h("button", { className: "link", onclick: () => scheduleSave(0) }, "Повторить"));
  }
  return h("span", { className: "status-ok" }, "✓ Всё сохранено");
}

function renderTop() {
  const el = topEl?.querySelector("[data-save-status]");
  if (el) el.replaceChildren(saveStatusNode());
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
      h("p", { className: "muted" }, "Загрузите заготовки этикеток каждого чая один раз. Для печати: дата фасовки, галочки у нужных чаёв — и архив с датой на каждой этикетке.")),
    h("div", { className: "actions" },
      h("button", { className: "btn secondary", onclick: addTea, disabled: busy }, "+ Добавить чай"),
      h("span", { className: "save-status", "data-save-status": true }, saveStatusNode())));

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
      state.message.reload ? h("button", { className: "link", onclick: () => { state.message = null; state.save = "saved"; loadPresets().catch(report); } }, " Обновить страницу") : null));
  }

  const table = state.presets.length
    ? h("div", { className: "teas" }, state.presets.map(teaCard))
    : h("div", { className: "panel empty muted" }, "Пока нет чаёв. Нажмите «+ Добавить чай» и выберите сразу все PDF-этикетки этого чая.");

  app.replaceChildren(topEl, toolbar, ...messages, table);
}

// ---------- Запуск ----------

window.addEventListener("beforeunload", (e) => { if (state.dirty || saving || state.busy) e.preventDefault(); });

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
