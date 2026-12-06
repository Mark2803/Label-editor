// Вход: токен из админки «Менеджмент» (#t=…) проверяется по таблице management_access_tokens базы сайта,
// затем выдаётся своя подписанная cookie-сессия на 12 часов (но не дольше токена).
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";

const SESSION_MS = 12 * 3600_000;
const COOKIE = "cl_session";
const PATH = "/management/consumer-labels/";
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{20,100}$/;

export const tokenHash = (token) => createHash("sha256").update(token).digest("hex");

/** Боевая проверка: срок токена из базы сайта или null. */
export function psqlCheckToken(databaseUrl) {
  const url = databaseUrl.split("?")[0];
  return (token) => new Promise((resolve, reject) => {
    const sql = `SELECT extract(epoch FROM expires_at) FROM management_access_tokens WHERE token_hash = '${tokenHash(token)}' AND expires_at > now()`;
    execFile("psql", [url, "-tA", "-c", sql], { timeout: 10_000 }, (err, stdout) => {
      if (err) { reject(err); return; }
      const sec = parseFloat(stdout.trim());
      resolve(Number.isFinite(sec) ? new Date(sec * 1000) : null);
    });
  });
}

export function createAuth({ secret, checkToken, now = Date.now }) {
  const sign = (exp) => createHmac("sha256", secret).update(String(exp)).digest("base64url");

  async function login(token) {
    if (!TOKEN_FORMAT.test(token)) return null;
    const tokenExpires = await checkToken(token);
    if (!tokenExpires) return null;
    const exp = Math.min(now() + SESSION_MS, tokenExpires.getTime());
    const maxAge = Math.max(0, Math.floor((exp - now()) / 1000));
    return { cookie: `${COOKIE}=${exp}.${sign(exp)}; Path=${PATH}; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}` };
  }

  function sessionOk(req) {
    const raw = (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
    if (!raw) return false;
    const [exp, sig] = raw.slice(COOKIE.length + 1).split(".");
    const expected = sign(exp);
    if (!sig || sig.length !== expected.length) return false;
    if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
    return Number(exp) > now();
  }

  return { login, sessionOk };
}
