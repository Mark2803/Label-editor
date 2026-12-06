import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeZip, safeName, uniqueNames, labelFileName } from "../zip.js";

test("ZIP с русскими именами открывается стандартным unzip, байты те же", () => {
  const a = new Uint8Array([37, 80, 68, 70, 1, 2, 3]);
  const b = new TextEncoder().encode("второй файл".repeat(100));
  const names = ["Шу пуэр/Шу пуэр_2шт_06.12.2026.pdf", "Габа/Габа_10шт_06.12.2026.pdf"];
  const zip = makeZip([{ name: names[0], data: a }, { name: names[1], data: b }]);
  const dir = mkdtempSync(join(tmpdir(), "zip-"));
  const file = join(dir, "t.zip");
  writeFileSync(file, zip);
  execFileSync("unzip", ["-tq", file]); // CRC и структура
  const list = execFileSync("unzip", ["-Z1", file], { encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(list, names);
  assert.deepEqual(new Uint8Array(execFileSync("unzip", ["-p", file, names[0]])), a);
  assert.deepEqual(new Uint8Array(execFileSync("unzip", ["-p", file, names[1]])), b);
});

test("safeName убирает запрещённые в именах файлов знаки", () => {
  assert.equal(safeName('Шу/пуэр: "лучший"'), "Шупуэр лучший");
  assert.equal(safeName("  ..Габа.. "), "Габа");
  assert.equal(safeName('<>:"/\\|?*'), "Без названия");
});

test("uniqueNames: повтор получает « (2)»", () => {
  assert.deepEqual(uniqueNames(["Шу", "Шу", "Габа", "Шу"]), ["Шу", "Шу (2)", "Габа", "Шу (3)"]);
});

test("labelFileName", () => {
  assert.equal(labelFileName("Шу пуэр", 20, "шт", "06.12.2026"), "Шу пуэр/Шу пуэр_20шт_06.12.2026.pdf");
  assert.equal(labelFileName("Габа", 250, "г", "06.12.2026"), "Габа/Габа_250г_06.12.2026.pdf");
});
