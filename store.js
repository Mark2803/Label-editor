// Хранение на диске: шаблоны (data/templates/<id>.pdf) и преднастройки (data/presets.json).
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class StoreError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const TEMPLATE_ID = /^t_[0-9a-f]{12}$/;
const PRESET_ID = /^p_[0-9a-f]{12}$/;
export const newId = (prefix) => `${prefix}_${randomBytes(6).toString("hex")}`;

function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

export function createStore(dataDir) {
  const templatesDir = join(dataDir, "templates");
  const presetsFile = join(dataDir, "presets.json");
  mkdirSync(templatesDir, { recursive: true });
  const templatePath = (id) => (TEMPLATE_ID.test(id) ? join(templatesDir, `${id}.pdf`) : null);

  function listPresets() {
    if (!existsSync(presetsFile)) return { version: 0, presets: [] };
    return JSON.parse(readFileSync(presetsFile, "utf8"));
  }

  function validate(presets) {
    const bad = (message) => { throw new StoreError(400, "BAD_PRESETS", message); };
    if (!Array.isArray(presets) || presets.length > 500) bad("Неверный список преднастроек.");
    const ids = new Set();
    return presets.map((p) => {
      if (!p || !PRESET_ID.test(p.id) || ids.has(p.id)) bad("Неверный номер преднастройки.");
      ids.add(p.id);
      const name = typeof p.name === "string" ? p.name.trim() : "";
      if (!name || name.length > 100) bad("Название чая — от 1 до 100 символов.");
      const path = templatePath(p.templateId);
      if (!path || !existsSync(path)) bad(`У «${name}» нет шаблона — загрузите его заново.`);
      const q = p.quantities;
      if (!Array.isArray(q) || q.length > 30 || !q.every((n) => Number.isInteger(n) && n >= 1 && n <= 999)) {
        bad(`У «${name}» количества — целые числа от 1 до 999, не больше 30 штук.`);
      }
      const templateName = String(p.templateName ?? "").slice(0, 200);
      return { id: p.id, name, templateId: p.templateId, templateName, quantities: q };
    });
  }

  function savePresets(baseVersion, presets) {
    const current = listPresets();
    if (baseVersion !== current.version) {
      throw new StoreError(409, "STALE", "Преднастройки уже изменены в другой вкладке — обновите страницу.");
    }
    const next = { version: current.version + 1, presets: validate(presets), updatedAt: new Date().toISOString() };
    writeAtomic(presetsFile, JSON.stringify(next, null, 2));
    return next.version;
  }

  function addTemplate(name, bytes) {
    const id = newId("t");
    mkdirSync(templatesDir, { recursive: true });
    writeAtomic(templatePath(id), bytes);
    return { id, name: String(name).slice(0, 200), size: bytes.length };
  }

  function readTemplate(id) {
    const path = templatePath(id);
    return path && existsSync(path) ? readFileSync(path) : null;
  }

  const usedTemplates = () => new Set(listPresets().presets.map((p) => p.templateId));

  function deleteTemplate(id) {
    const path = templatePath(id);
    if (!path || !existsSync(path)) throw new StoreError(404, "NOT_FOUND", "Шаблон не найден.");
    if (usedTemplates().has(id)) throw new StoreError(409, "TEMPLATE_IN_USE", "Шаблон используется в преднастройке.");
    unlinkSync(path);
  }

  /** Удаляет шаблоны, на которые не ссылается ни одна преднастройка и которые старше maxAgeMs. */
  function gcTemplates(maxAgeMs = 3600_000) {
    const used = usedTemplates();
    for (const file of readdirSync(templatesDir)) {
      const id = file.replace(/\.pdf$/, "");
      const path = templatePath(id);
      if (path && !used.has(id) && Date.now() - statSync(path).mtimeMs > maxAgeMs) unlinkSync(path);
    }
  }

  return { listPresets, savePresets, addTemplate, readTemplate, deleteTemplate, gcTemplates };
}
