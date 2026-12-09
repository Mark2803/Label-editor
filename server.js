// Сервер «Потребительских этикеток»: страница, шаблоны и преднастройки. Node 22 без библиотек.
import { createServer as createHttpServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createStore, StoreError } from "./store.js";

const ROOT = dirname(fileURLToPath(import.meta.url));
const STATIC = {
  "": ["index.html", "text/html; charset=utf-8"],
  "index.html": ["index.html", "text/html; charset=utf-8"],
  "app.js": ["app.js", "text/javascript; charset=utf-8"],
  "core.js": ["core.js", "text/javascript; charset=utf-8"],
  "zip.js": ["zip.js", "text/javascript; charset=utf-8"],
  "glyphs.js": ["glyphs.js", "text/javascript; charset=utf-8"],
  "style.css": ["style.css", "text/css; charset=utf-8"],
  "lib/pdf-lib.min.js": ["lib/pdf-lib.min.js", "text/javascript; charset=utf-8"],
};
const MAX_TEMPLATE = 10 * 1024 * 1024;
const MAX_JSON = 1024 * 1024;

const send = (res, status, body, type = "application/json; charset=utf-8", headers = {}) => {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff", ...headers });
  res.end(body);
};
const json = (res, status, data, headers) => send(res, status, JSON.stringify({ data }), undefined, headers);
const fail = (res, status, code, message) => {
  res.errorCode = code;
  send(res, status, JSON.stringify({ error: { code, message } }));
};

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new StoreError(413, "TOO_BIG", "Файл больше 10 МБ.")); req.resume(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  try {
    return JSON.parse((await readBody(req, MAX_JSON)).toString("utf8"));
  } catch (e) {
    if (e instanceof StoreError) throw e;
    throw new StoreError(400, "BAD_JSON", "Неверный запрос.");
  }
}

export function createServer({ store, auth, base = "/management/consumer-labels" }) {
  async function handleApi(req, res, path) {
    const m = req.method;
    if (path === "/me" && m === "GET") return json(res, 200, { authenticated: auth.sessionOk(req) });
    if (path === "/login" && m === "POST") {
      const { token } = await readJson(req);
      const session = await auth.login(typeof token === "string" ? token : "");
      if (!session) return fail(res, 401, "BAD_TOKEN", "Ссылка устарела. Откройте инструмент заново из Менеджмента.");
      return json(res, 200, { authenticated: true }, { "Set-Cookie": session.cookie });
    }
    if (!auth.sessionOk(req)) return fail(res, 401, "NO_SESSION", "Сеанс истёк. Откройте инструмент заново из Менеджмента.");

    if (path === "/presets" && m === "GET") return json(res, 200, store.listPresets());
    if (path === "/presets" && m === "PUT") {
      const body = await readJson(req);
      const version = store.savePresets(body?.baseVersion, body?.presets);
      const teas = Array.isArray(body?.presets) ? body.presets : [];
      res.logDetail = `версия ${version}: ${teas.length} чаёв, ${teas.reduce((n, p) => n + (p.labels?.length ?? 0), 0)} этикеток`;
      return json(res, 200, { version });
    }
    if (path === "/templates" && m === "POST") {
      const bytes = await readBody(req, MAX_TEMPLATE);
      if (bytes.subarray(0, 4).toString("latin1") !== "%PDF") return fail(res, 400, "NOT_PDF", "Это не PDF-файл.");
      let name = "шаблон.pdf";
      try { name = decodeURIComponent(req.headers["x-file-name"] ?? name); } catch { /* имя по умолчанию */ }
      const t = store.addTemplate(name, bytes);
      res.logDetail = `${t.id} «${t.name}»`;
      return json(res, 200, t);
    }
    const t = /^\/templates\/([^/]+)$/.exec(path);
    if (t && m === "GET") {
      const bytes = store.readTemplate(t[1]);
      return bytes ? send(res, 200, bytes, "application/pdf") : fail(res, 404, "NOT_FOUND", "Шаблон не найден.");
    }
    if (t && m === "DELETE") { store.deleteTemplate(t[1]); return json(res, 200, { deleted: true }); }
    return fail(res, 404, "NOT_FOUND", "Нет такого адреса.");
  }

  return createHttpServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://x");
      if (!url.pathname.startsWith(`${base}/`)) return fail(res, 404, "NOT_FOUND", "Нет такого адреса.");
      const path = url.pathname.slice(base.length);
      if (path.startsWith("/api/")) {
        // Журнал службы (journalctl -u consumer-labels): каждое изменение и ответ — чтобы потеря данных не была загадкой.
        if (req.method !== "GET") {
          res.on("finish", () => console.log(`${req.method} ${path.slice(4)} ${res.statusCode} ${res.errorCode ?? ""} ${res.logDetail ?? ""}`.trim()));
        }
        return await handleApi(req, res, path.slice(4));
      }
      const entry = Object.hasOwn(STATIC, path.slice(1)) ? STATIC[path.slice(1)] : null;
      if (req.method !== "GET" || !entry || !existsSync(join(ROOT, entry[0]))) return send(res, 404, "Не найдено", "text/plain; charset=utf-8");
      return send(res, 200, readFileSync(join(ROOT, entry[0])), entry[1]);
    } catch (e) {
      if (e instanceof StoreError) return fail(res, e.status, e.code, e.message);
      console.error(e);
      return fail(res, 500, "INTERNAL", "Ошибка на сервере. Попробуйте ещё раз.");
    }
  });
}

/** Настройки из окружения (backend/.env). Ошибка — сервер не запускается. */
export function loadConfig(env) {
  if (!env.SESSION_SECRET) throw new Error("Не задан SESSION_SECRET в .env (openssl rand -hex 32).");
  const authOff = env.AUTH === "off";
  if (!authOff && !env.DATABASE_URL) throw new Error("Не задан DATABASE_URL в .env (тот же, что у сайта). Для разработки без входа: AUTH=off.");
  return {
    port: Number(env.PORT) || 3430,
    host: env.HOST || "127.0.0.1",
    dataDir: env.DATA_DIR || join(ROOT, "data"),
    secret: env.SESSION_SECRET,
    databaseUrl: env.DATABASE_URL,
    authOff,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { createAuth, psqlCheckToken } = await import("./auth.js");
  let config;
  try {
    config = loadConfig(process.env);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  const auth = config.authOff
    ? { sessionOk: () => true, login: async () => ({ cookie: "cl_session=dev; Path=/" }) }
    : createAuth({ secret: config.secret, checkToken: psqlCheckToken(config.databaseUrl) });
  if (config.authOff) console.warn("ВНИМАНИЕ: AUTH=off — вход без PIN, только для разработки.");
  createServer({ store: createStore(config.dataDir), auth }).listen(config.port, config.host, () => {
    console.log(`Потребительские этикетки: http://${config.host}:${config.port}/management/consumer-labels/`);
  });
}
