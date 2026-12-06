import { test } from "node:test";
import assert from "node:assert/strict";
import { GLYPHS } from "../glyphs.js";

test("контуры: цифры, точка и пробел ABeeZee", () => {
  assert.equal(GLYPHS.unitsPerEm, 1000);
  assert.deepEqual(Object.keys(GLYPHS.chars).sort(), [" ", ".", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
  for (const d of "0123456789") {
    assert.equal(GLYPHS.chars[d].advance, 600);
    assert.match(GLYPHS.chars[d].path, /^M/);
    const g = GLYPHS.chars[d];
    assert.ok(g.xMin > 0 && g.xMax < g.advance && g.xMax > g.xMin, `границы ${d}`);
  }
  assert.equal(GLYPHS.chars["."].advance, 300);
  assert.equal(GLYPHS.chars[" "].advance, 300);
  assert.equal(GLYPHS.chars[" "].path, "");
});
