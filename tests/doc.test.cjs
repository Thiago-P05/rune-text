const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("../plugin/doc.js");

test("decode y encode son reversibles byte a byte", () => {
  for (const raw of ["", "a\n", "a\r\nb\r\n", "\uFEFFñandú 😀\r\n", "sin salto final"]) {
    const d = D.decode(raw);
    assert.ok(d.ok);
    assert.equal(D.encode(d.text, d.eol, d.bom), raw);
  }
});

test("rechaza binarios y finales de línea que no puede devolver", () => {
  assert.equal(D.decode("a\u0000").reason, "binary");
  assert.equal(D.decode("a\ufffd").reason, "binary");
  assert.equal(D.decode("a\r\nb\n").reason, "mixed");
  assert.equal(D.decode("a\rb").reason, "mixed");
});

test("byteLength coincide con Buffer", () => {
  for (const s of ["", "abc", "ñandú", "€ 😀 漢字\r\n", "a".repeat(100) + "é"]) assert.equal(D.byteLength(s), Buffer.byteLength(s));
});

test("rutas fuera del proyecto o inválidas en Windows", () => {
  for (const p of ["src/a.ts", ".env", "a b/ñ.md"]) assert.ok(D.allowedPath(p), p);
  for (const p of ["../a", "/a", "a\\b", "con.txt", "a./b", "C:/x", ""]) assert.ok(!D.allowedPath(p), p);
});

test("findAll sin distinguir mayúsculas", () => {
  assert.deepEqual(D.findAll("Aa aa", "AA"), [0, 3]);
  assert.deepEqual(D.findAll("abc", ""), []);
});
