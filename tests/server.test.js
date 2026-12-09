import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../store.js";
import { createServer } from "../server.js";

const BASE = "/management/consumer-labels";
const PDF = Buffer.from("%PDF-1.7\nтестовый шаблон");
let server, url, dataDir;
let loggedIn = true;
const fakeAuth = {
  sessionOk: () => loggedIn,
  login: async (token) => (token === "good" ? { cookie: "cl_session=x" } : null),
};

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "cl-"));
  server = createServer({ store: createStore(dataDir), auth: fakeAuth });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}${BASE}`;
});
after(() => server.close());

const api = (path, init = {}) => fetch(`${url}/api${path}`, init);
const upload = (body, name = "Шу.pdf") =>
  api("/templates", { method: "POST", body, headers: { "Content-Type": "application/pdf", "X-File-Name": encodeURIComponent(name) } });
const putPresets = (baseVersion, presets) =>
  api("/presets", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ baseVersion, presets }) });

test("шаблон: загрузка и чтение тех же байтов", async () => {
  const res = await upload(PDF);
  assert.equal(res.status, 200);
  const { data } = await res.json();
  assert.match(data.id, /^t_[0-9a-f]{12}$/);
  assert.equal(data.name, "Шу.pdf");
  const back = Buffer.from(await (await api(`/templates/${data.id}`)).arrayBuffer());
  assert.deepEqual(back, PDF);
});

test("не PDF → 400 NOT_PDF", async () => {
  const res = await upload(Buffer.from("hello"));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, "NOT_PDF");
});

test("больше 10 МБ → 413 TOO_BIG", async () => {
  const res = await upload(Buffer.concat([Buffer.from("%PDF"), Buffer.alloc(10 * 1024 * 1024 + 1)]));
  assert.equal(res.status, 413);
});

test("преднастройки: сохранение с верной версией, 409 на устаревшей, файл не тронут", async () => {
  const t = (await (await upload(PDF)).json()).data;
  const start = (await (await api("/presets")).json()).data;
  const t2 = (await (await upload(PDF, "Шу 6 шт.pdf")).json()).data;
  const preset = { id: "p_000000000001", name: "Шу пуэр", labels: [{ templateId: t.id, name: t.name }, { templateId: t2.id, name: t2.name }] };
  const ok = await putPresets(start.version, [preset]);
  assert.equal(ok.status, 200);
  const v = (await ok.json()).data.version;
  assert.equal(v, start.version + 1);
  const before = readFileSync(join(dataDir, "presets.json"), "utf8");
  const stale = await putPresets(start.version, []);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.code, "STALE");
  assert.equal(readFileSync(join(dataDir, "presets.json"), "utf8"), before);
  const got = (await (await api("/presets")).json()).data;
  assert.deepEqual(got.presets, [preset]);
});

test("преднастройки: неверные данные → 400", async () => {
  const { version } = (await (await api("/presets")).json()).data;
  const bad = [
    [{ id: "p_000000000002", name: "", labels: [] }],
    [{ id: "p_000000000002", name: "Шу", labels: [{ templateId: "t_000000000000", name: "a.pdf" }] }],
    [{ id: "p_000000000002", name: "Шу", labels: "нет" }],
  ];
  for (const presets of bad) assert.equal((await putPresets(version, presets)).status, 400);
});

test("используемый шаблон не удаляется (409), неиспользуемый — удаляется", async () => {
  const { presets } = (await (await api("/presets")).json()).data;
  assert.equal((await api(`/templates/${presets[0].labels[1].templateId}`, { method: "DELETE" })).status, 409);
  const free = (await (await upload(PDF)).json()).data;
  assert.equal((await api(`/templates/${free.id}`, { method: "DELETE" })).status, 200);
  assert.equal(existsSync(join(dataDir, "templates", `${free.id}.pdf`)), false);
});

test("вход: хороший токен ставит cookie, плохой — 401", async () => {
  const ok = await api("/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: "good" }) });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("set-cookie"), /cl_session=x/);
  const bad = await api("/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: "bad" }) });
  assert.equal(bad.status, 401);
});

test("старые преднастройки (один шаблон + количества) читаются как группа из одной этикетки", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cl-old-"));
  const store = createStore(dir);
  const t = store.addTemplate("Габа.pdf", PDF);
  writeFileSync(join(dir, "presets.json"), JSON.stringify({ version: 3, presets: [{ id: "p_000000000009", name: "Габа", templateId: t.id, templateName: "Габа.pdf", quantities: [2, 6] }] }));
  assert.deepEqual(store.listPresets(), { version: 3, presets: [{ id: "p_000000000009", name: "Габа", labels: [{ templateId: t.id, name: "Габа.pdf" }] }] });
});

test("сохранение не удаляет загруженные этикетки, даже не попавшие в чай и старые", async () => {
  const orphan = (await (await upload(PDF, "Габа 6 шт.pdf")).json()).data;
  const file = join(dataDir, "templates", `${orphan.id}.pdf`);
  utimesSync(file, new Date(2020, 0, 1), new Date(2020, 0, 1)); // «загружен давно»
  const { version, presets } = (await (await api("/presets")).json()).data;
  assert.equal((await putPresets(version, presets)).status, 200);
  assert.equal(existsSync(file), true);
});

test("изменения пишутся в журнал службы: что, с каким ответом", async () => {
  const lines = [];
  const orig = console.log;
  console.log = (...a) => lines.push(a.join(" "));
  try {
    await upload(PDF, "Шу 2 шт.pdf");
    const { version } = (await (await api("/presets")).json()).data;
    await putPresets(version - 1, []);
  } finally {
    console.log = orig;
  }
  assert.ok(lines.some((l) => /POST \/templates 200 .*Шу 2 шт\.pdf/.test(l)), lines.join("\n"));
  assert.ok(lines.some((l) => /PUT \/presets 409/.test(l)), lines.join("\n"));
});

test("без сессии: /me — не вошёл, /presets — 401 NO_SESSION", async () => {
  loggedIn = false;
  try {
    assert.deepEqual((await (await api("/me")).json()).data, { authenticated: false });
    const res = await api("/presets");
    assert.equal(res.status, 401);
    assert.match((await res.json()).error.message, /Менеджмент/);
  } finally {
    loggedIn = true;
  }
});

test("статика: только разрешённые файлы", async () => {
  const page = await fetch(`${url}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html/i);
  assert.equal((await fetch(`${url}/core.js`)).status, 200);
  for (const p of ["/server.js", "/.env", "/../server.js", "/%2e%2e/server.js", "/data/presets.json"]) {
    assert.equal((await fetch(`${url}${p}`)).status, 404, p);
  }
});
