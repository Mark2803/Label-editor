// Хранение на диске: заготовки этикеток (data/templates/<id>.pdf) и чаи — группы этикеток (data/presets.json).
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
    const data = JSON.parse(readFileSync(presetsFile, "utf8"));
    // До 07.12.2026 чай хранил один шаблон и список количеств — читаем как группу из одной этикетки.
    const presets = data.presets.map((p) => (Array.isArray(p.labels) ? p
      : { id: p.id, name: p.name, labels: [{ templateId: p.templateId, name: p.templateName }] }));
    return { version: data.version, presets };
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
      const labels = p.labels;
      if (!Array.isArray(labels) || labels.length < 1 || labels.length > 100) bad(`У «${name}» должно быть от 1 до 100 этикеток.`);
      return {
        id: p.id,
        name,
        labels: labels.map((l) => {
          const path = templatePath(l?.templateId);
          if (!path || !existsSync(path)) bad(`У «${name}» одна из этикеток не найдена на сервере — загрузите её заново.`);
          return { templateId: l.templateId, name: String(l.name ?? "").slice(0, 200) };
        }),
      };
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

  const usedTemplates = () => new Set(listPresets().presets.flatMap((p) => p.labels.map((l) => l.templateId)));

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
