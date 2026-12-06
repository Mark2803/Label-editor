import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);

/** pdf-lib из lib/ (тот же файл, что грузит страница). */
export function loadPdfLib() {
  return require("../lib/pdf-lib.min.js");
}

export function fixture(name) {
  return new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
}
