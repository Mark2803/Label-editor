// Проверка страницы в браузере (не входит в npm test).
// 1) сервер: AUTH=off SESSION_SECRET=x DATA_DIR=/tmp/cl-e2e PORT=3431 node server.js
// 2) PLAYWRIGHT_FROM=/путь/к/node_modules/ LABELS_DIR=/папка/с/PDF node tests/e2e-browser.mjs
//    В LABELS_DIR — несколько копий tests/fixtures/shu.pdf с именами «Шу 2 шт.pdf», «Шу 6 шт.pdf», «Шу 10 шт.pdf».
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url);
const { chromium } = require("playwright");
const URL = "http://127.0.0.1:3431/management/consumer-labels/";
const dir = process.env.LABELS_DIR;
const files = readdirSync(dir).map((f) => join(dir, f));

const browser = await chromium.launch({ channel: "chromium", env: { ...process.env, LC_ALL: "C.UTF-8" } });
const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1300, height: 800 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const button = (p, name) => p.getByRole("button", { name, exact: true });

await page.goto(URL);
await page.getByText("Пока нет чаёв").waitFor();
const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button(page, "+ Добавить чай").click()]);
await chooser.setFiles(files);
await page.getByText("3 этикетки").waitFor({ timeout: 15000 });
console.log("название чая из имён файлов:", await page.locator('input[aria-label="Название чая"]').inputValue());
console.log("порядок:", await page.locator(".label-name").allTextContents());
await page.locator('input[aria-label="Название чая"]').fill("Шу с травами");
await button(page, "Сохранить изменения").click();
await page.getByText("Сохранено.").waitFor();
await page.reload();
await page.getByText("3 этикетки").waitFor({ timeout: 15000 });
console.log("после перезагрузки:", await page.locator('input[aria-label="Название чая"]').inputValue(), await page.locator(".status-ok").count(), "готовы");

await page.locator('input[type="date"]').fill("2026-12-07");
const [dl] = await Promise.all([page.waitForEvent("download"), button(page, "Применить — скачать архив").click()]);
await dl.saveAs("/tmp/e2e.zip");
console.log("архив:", dl.suggestedFilename());
console.log(execFileSync("unzip", ["-Z1", "/tmp/e2e.zip"], { encoding: "utf8" }).trim());
await page.getByText(/Архив готов/).waitFor();
await page.screenshot({ path: "/tmp/e2e-page.png" });

// Убрать одну этикетку и сохранить
await page.locator(".labels li").first().getByRole("button", { name: "Убрать" }).click();
await button(page, "Сохранить изменения").click();
await page.getByText("Сохранено.").waitFor();
console.log("после «Убрать»:", await page.locator(".label-name").allTextContents());

// Вторая вкладка с устаревшей версией → предупреждение
const p2 = await ctx.newPage();
await p2.goto(URL);
await p2.getByText("2 этикетки").waitFor({ timeout: 15000 });
await page.locator('input[aria-label="Название чая"]').fill("Шу");
await button(page, "Сохранить изменения").click();
await page.getByText("Сохранено.").waitFor();
await p2.locator('input[aria-label="Название чая"]').fill("Другое");
await button(p2, "Сохранить изменения").click();
await p2.getByText(/другой вкладке/).waitFor();
console.log("409 во второй вкладке: ок");
console.log("ошибки страницы:", errors);
await browser.close();
