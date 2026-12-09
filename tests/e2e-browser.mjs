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
await page.getByText("Всё сохранено").waitFor({ timeout: 15000 });
console.log("кнопки «Сохранить» нет:", await page.getByRole("button", { name: "Сохранить изменения" }).count() === 0);
console.log("название чая из имён файлов:", await page.locator('input[aria-label="Название чая"]').inputValue());
console.log("новый чай раскрыт:", await page.locator(".label-name").allTextContents());

// Без единого нажатия «Сохранить» — перезагрузка: всё на месте
await page.reload();
await page.getByText("3 этикетки").waitFor({ timeout: 15000 });
console.log("после перезагрузки свёрнут:", await page.locator(".label-name").count() === 0);
await page.getByRole("button", { name: /Шу/ }).first().click();
console.log("раскрыт по клику:", await page.locator(".label-name").allTextContents());

// Переименование сохраняется само
await page.locator('input[aria-label="Название чая"]').fill("Шу с травами");
await page.getByText("Всё сохранено").waitFor({ timeout: 5000 });
await page.waitForTimeout(1500);
await page.getByText("Всё сохранено").waitFor({ timeout: 5000 });
await page.reload();
await page.getByText("3 этикетки").waitFor({ timeout: 15000 });
console.log("название после перезагрузки:", await page.locator('input[aria-label="Название чая"]').inputValue());

await page.locator('input[type="date"]').fill("2026-12-09");
const [dl] = await Promise.all([page.waitForEvent("download"), button(page, "Применить — скачать архив").click()]);
await dl.saveAs("/tmp/e2e.zip");
console.log("архив:", dl.suggestedFilename());
console.log(execFileSync("unzip", ["-Z1", "/tmp/e2e.zip"], { encoding: "utf8" }).trim());
await page.getByText(/Архив готов/).waitFor();

// Убрать этикетку — сохраняется само
await page.getByRole("button", { name: /Шу с травами/ }).first().click();
await page.locator(".labels li").first().getByRole("button", { name: "Убрать" }).click();
await page.getByText("Всё сохранено").waitFor({ timeout: 5000 });
await page.reload();
await page.getByText("2 этикетки").waitFor({ timeout: 15000 });
console.log("после «Убрать» и перезагрузки: 2 этикетки");
await page.getByRole("button", { name: /Шу с травами/ }).first().click();
await page.screenshot({ path: "/tmp/e2e-page.png" });

// Вторая вкладка с устаревшей версией → понятное предупреждение
const p2 = await ctx.newPage();
await p2.goto(URL);
await p2.getByText("2 этикетки").waitFor({ timeout: 15000 });
await page.locator('input[aria-label="Название чая"]').fill("Шу");
await page.waitForTimeout(1500);
await p2.locator('input[aria-label="Название чая"]').fill("Другое");
await p2.locator(".alert").getByText(/другой вкладке/).waitFor({ timeout: 5000 });
console.log("строка состояния:", await p2.locator(".save-status").innerText());
console.log("409 во второй вкладке: ок");
console.log("ошибки страницы:", errors.filter((e) => !/404/.test(e)));
await browser.close();
