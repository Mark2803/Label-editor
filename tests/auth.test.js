import { test } from "node:test";
import assert from "node:assert/strict";
import { createAuth, tokenHash } from "../auth.js";

const HOUR = 3600_000;
const TOKEN = "A".repeat(43);
const reqWith = (cookie) => ({ headers: { cookie } });
const cookieValue = (setCookie) => setCookie.split(";")[0];

function setup({ tokenExpiresInMs = HOUR, start = 1_000_000 } = {}) {
  let now = start;
  const calls = [];
  const auth = createAuth({
    secret: "секрет",
    now: () => now,
    checkToken: async (t) => { calls.push(t); return t === TOKEN ? new Date(start + tokenExpiresInMs) : null; },
  });
  return { auth, calls, tick: (ms) => { now += ms; } };
}

test("верный токен → cookie, сессия действует", async () => {
  const { auth } = setup();
  const s = await auth.login(TOKEN);
  assert.match(s.cookie, /^cl_session=/);
  assert.match(s.cookie, /Path=\/management\/consumer-labels\/; HttpOnly; Secure; SameSite=Strict/);
  assert.equal(auth.sessionOk(reqWith(cookieValue(s.cookie))), true);
});

test("подделанная подпись → нет сессии", async () => {
  const { auth } = setup();
  const value = cookieValue((await auth.login(TOKEN)).cookie);
  const [exp, sig] = value.slice("cl_session=".length).split(".");
  assert.equal(auth.sessionOk(reqWith(`cl_session=${Number(exp) + HOUR}.${sig}`)), false);
  assert.equal(auth.sessionOk(reqWith("")), false);
});

test("сессия не дольше 12 часов", async () => {
  const { auth, tick } = setup({ tokenExpiresInMs: 100 * HOUR });
  const value = cookieValue((await auth.login(TOKEN)).cookie);
  tick(12 * HOUR - 1);
  assert.equal(auth.sessionOk(reqWith(value)), true);
  tick(2);
  assert.equal(auth.sessionOk(reqWith(value)), false);
});

test("сессия не дольше токена", async () => {
  const { auth, tick } = setup({ tokenExpiresInMs: 10 * 60_000 });
  const value = cookieValue((await auth.login(TOKEN)).cookie);
  tick(10 * 60_000 + 1);
  assert.equal(auth.sessionOk(reqWith(value)), false);
});

test("неверный токен → null; токен странного вида в базу не идёт", async () => {
  const { auth, calls } = setup();
  assert.equal(await auth.login("B".repeat(43)), null);
  assert.equal(await auth.login("x'; DROP TABLE users; --"), null);
  assert.deepEqual(calls, ["B".repeat(43)]);
});

test("tokenHash — sha256 hex", () => {
  assert.equal(tokenHash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

import { loadConfig } from "../server.js";

test("настройки: без SESSION_SECRET или базы сервер не запускается; AUTH=off — только явно", () => {
  assert.throws(() => loadConfig({ DATABASE_URL: "postgres://x" }), /SESSION_SECRET/);
  assert.throws(() => loadConfig({ SESSION_SECRET: "s" }), /DATABASE_URL/);
  const prod = loadConfig({ SESSION_SECRET: "s", DATABASE_URL: "postgres://x?schema=public" });
  assert.deepEqual([prod.port, prod.host, prod.authOff], [3430, "127.0.0.1", false]);
  assert.equal(loadConfig({ SESSION_SECRET: "s", AUTH: "off", PORT: "9000" }).authOff, true);
  assert.equal(loadConfig({ SESSION_SECRET: "s", AUTH: "off", PORT: "9000" }).port, 9000);
});
