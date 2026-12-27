const test = require("node:test");
const assert = require("node:assert/strict");
const { createHost } = require("./host.cjs");

const CRLF = "\uFEFF// canción, ñandú, 😀\r\nconst a = 1;\r\n";
const edit = async (h, p) => { await h.open(p); await h.press("mode-edit"); return h.editor(); };
const setup = async files => {
  const h = createHost();
  for (const [p, v] of Object.entries(files)) h.disk.files.set(p, v);
  await h.settle();
  return h;
};

test("guardar conserva CRLF, BOM y acentos", async () => {
  const h = await setup({ "a.ts": CRLF });
  const ed = await edit(h, "a.ts");
  assert.ok(!ed.Text().includes("\r") && !ed.Text().startsWith("\uFEFF"));
  assert.equal(h.disk.writes.length, 0);
  ed.type("const é = 'ü';\n");
  await h.settle();
  assert.ok(h.dirty("a.ts"));
  await h.save();
  assert.equal(h.disk.files.get("a.ts"), CRLF + "const é = 'ü';\r\n");
  assert.ok(!h.dirty("a.ts"));
  assert.equal(h.find("conflict"), undefined);
});

test("cambio externo sin cambios locales recarga en silencio y se puede deshacer", async () => {
  const h = await setup({ "a.ts": "uno\n" });
  const ed = await edit(h, "a.ts");
  h.disk.set("a.ts", "dos\n");
  await h.settle();
  assert.equal(ed.Text(), "dos\n");
  assert.ok(!h.dirty("a.ts"));
  await h.press("undo");
  assert.equal(ed.Text(), "uno\n");
  assert.ok(h.dirty("a.ts"));
  await h.press("redo");
  assert.equal(ed.Text(), "dos\n");
  assert.ok(!h.dirty("a.ts"));
});

test("conflicto: no pisa el disco ni el texto local; conservar la mía y después guardar", async () => {
  const h = await setup({ "a.ts": "uno\n" });
  const ed = await edit(h, "a.ts");
  ed.type("mío\n");
  h.disk.set("a.ts", "del agente\n");
  await h.settle();
  assert.ok(h.find("conflict"));
  assert.equal(ed.Text(), "uno\nmío\n");
  await h.save();
  assert.equal(h.disk.files.get("a.ts"), "del agente\n");
  await h.press("conflict-keep");
  assert.equal(h.find("conflict"), undefined);
  assert.equal(h.disk.files.get("a.ts"), "del agente\n");
  await h.save();
  assert.equal(h.disk.files.get("a.ts"), "uno\nmío\n");
});

test("conflicto: recargar toma el disco y deja deshacer", async () => {
  const h = await setup({ "a.ts": "uno\n" });
  const ed = await edit(h, "a.ts");
  ed.type("mío\n");
  h.disk.set("a.ts", "del agente\n");
  await h.settle();
  await h.press("conflict-reload");
  assert.equal(ed.Text(), "del agente\n");
  assert.ok(!h.dirty("a.ts"));
  await h.press("undo");
  assert.equal(ed.Text(), "uno\nmío\n");
});

test("guardar detecta un cambio que el vigilante no avisó", async () => {
  const h = await setup({ "a.ts": "uno\n" });
  const ed = await edit(h, "a.ts");
  ed.type("mío\n");
  h.disk.files.set("a.ts", "del agente\n");
  await h.save();
  assert.equal(h.disk.files.get("a.ts"), "del agente\n");
  assert.equal(h.disk.writes.length, 0);
  assert.ok(h.find("conflict"));
});

test("archivo borrado: el texto queda y se puede volver a crear", async () => {
  const h = await setup({ "a.ts": "uno\r\n" });
  const ed = await edit(h, "a.ts");
  ed.type("dos\n");
  h.disk.remove("a.ts");
  await h.settle();
  assert.match(h.text(), /se borró o se movió/);
  assert.equal(ed.Text(), "uno\ndos\n");
  await h.save();
  assert.equal(h.disk.files.has("a.ts"), false);
  await h.press("conflict-keep");
  assert.equal(h.disk.files.get("a.ts"), "uno\r\ndos\r\n");
  assert.equal(h.find("conflict"), undefined);
});

test("cerrar con cambios sin guardar pide confirmación", async () => {
  const h = await setup({ "a.ts": "uno\n" });
  const ed = await edit(h, "a.ts");
  ed.type("x");
  await h.settle();
  await h.press("tab-close-0");
  assert.equal(h.dialogs.length, 1);
  assert.equal(ed.Text(), "uno\nx");
  h.confirm = true;
  await h.press("tab-close-0");
  assert.equal(h.tab("a.ts"), undefined);
  assert.equal(h.disk.files.get("a.ts"), "uno\n");
  assert.deepEqual(h.disk.open(), []);
});

test("cambiar de pestaña, de sesión y cerrar el panel no pierde texto", async () => {
  const h = await setup({ "a.ts": "a\n", "b.ts": "b\n" });
  const a = await edit(h, "a.ts");
  a.type("A");
  const b = await edit(h, "b.ts");
  b.type("B");
  assert.notEqual(a, b);
  await h.press("tab-a.ts");
  assert.equal(h.editor().Text(), "a\nA");
  await h.route("s2");
  assert.deepEqual(h.disk.open(), []);
  assert.equal(h.tab("a.ts"), undefined);
  await h.route("s1");
  assert.equal(h.editor().Text(), "a\nA");
  h.panel.onClose();
  assert.deepEqual(h.disk.open(), []);
  assert.ok(h.trees.every(t => t.closed));
  await h.settle();
  assert.equal(h.editor().Text(), "a\nA");
  assert.ok(h.dirty("a.ts") && h.dirty("b.ts"));
  assert.deepEqual(h.disk.open().sort(), ["a.ts", "b.ts"]);
  assert.equal(h.trees.filter(t => !t.closed).length, 1);
  assert.equal(h.find("workspace-tree").p.tree.closed, false);
});

test("recargar el plugin conserva texto, marca y conflicto", async () => {
  const h = await setup({ "a.ts": "a\r\n" });
  const ed = await edit(h, "a.ts");
  ed.type("A");
  h.disk.set("a.ts", "agente\r\n");
  await h.settle();
  const next = createHost(h);
  await next.settle();
  assert.equal(next.editor().Text(), "a\nA");
  assert.ok(next.dirty("a.ts"));
  assert.ok(next.find("conflict"));
  await next.press("conflict-keep");
  await next.save();
  assert.equal(next.disk.files.get("a.ts"), "a\r\nA");
});

test("cerrar y reabrir el mismo archivo deja botones vivos", async () => {
  const h = await setup({ "a.ts": "a\n" });
  await edit(h, "a.ts");
  await h.press("tab-close-0");
  await edit(h, "a.ts");
  await h.press("tab-close-0");
  assert.equal(h.tab("a.ts"), undefined);
});

test("grandes, binarios y mezclados muestran aviso sin editor", async () => {
  const h = await setup({ "g.log": "x", "b.bin": "\u0000\u0001", "m.ts": "a\r\nb\n" });
  h.disk.stats.set("g.log", 2 * 1024 * 1024);
  for (const [p, words] of [["g.log", /Archivo grande \(2,0 MB\)/], ["b.bin", /No es un archivo de texto/], ["m.ts", /Finales de línea mezclados/]]) {
    await h.open(p);
    assert.match(h.text(), words);
    assert.equal(h.field(), undefined);
    assert.equal(h.find("mode-edit"), undefined);
  }
  await h.save();
  assert.equal(h.disk.writes.length, 0);
});

test("un archivo que ya no existe avisa aun sin pestañas", async () => {
  const h = await setup({});
  await h.open("nada.ts");
  assert.match(h.text(), /ya no existe/);
});

test("más de 12 archivos: se cierran los limpios, nunca los modificados", async () => {
  const files = Object.fromEntries(Array.from({ length: 15 }, (_, i) => ["f" + i + ".ts", "x\n"]));
  const h = await setup(files);
  const first = await edit(h, "f0.ts");
  first.type("local");
  for (let i = 1; i < 15; i++) await h.open("f" + i + ".ts");
  assert.ok(h.tab("f0.ts") && h.dirty("f0.ts"));
  assert.equal(h.tab("f1.ts"), undefined);
  await h.press("tab-f0.ts");
  assert.equal(h.editor().Text(), "x\nlocal");
});

test("enviar al chat: selección como cita, sin selección como archivo", async () => {
  const h = await setup({ "a.ts": "uno\ndos\ntres\n" });
  const ed = await edit(h, "a.ts");
  ed.SetSelectionUtf16(4, 7);
  await h.press("send");
  assert.deepEqual(h.quotes, [{ text: "dos", label: "a.ts:2-2", source: "a.ts" }]);
  ed.SetSelectionUtf16(0, 0);
  await h.press("send");
  assert.deepEqual(h.attached, [{ path: "a.ts" }]);
});

test("buscar: un Enter que cae en el editor prestado no escribe y sigue buscando", async () => {
  const h = await setup({ "a.ts": "x1 x2 x3\n" });
  const ed = await edit(h, "a.ts");
  await h.press("find");
  const q = h.find("find-field").p.editor;
  q.type("x");
  q.Submitted.Fire("x");
  h.render();
  const field = h.field();
  assert.ok(field.p.keys.includes("Enter"));
  ed.KeyPressed.Fire("Enter");
  assert.equal(ed.Text(), "x1 x2 x3\n");
  assert.equal(ed.SelectionUtf16().start, 3);
  await h.settle();
  assert.deepEqual(h.field().p.keys, ["Mod+F"]);
});

test("Nueva pestaña: fila con atajo y sin descripción", async () => {
  const h = await setup({});
  const open = h.commands.get("open");
  assert.equal(open.bind, "mod+alt+e");
  assert.equal(open.requiresSession, true);
  assert.equal(open.slash.name, "editor");
  assert.equal(h.panel.launcher, false);
  assert.equal(h.panel.description, undefined);
  assert.equal(h.menuItems.length, 1);
  assert.equal(h.menuItems[0].keybind, "rune-text.open");
  assert.equal(h.menuItems[0].menu, "session.panel");
  assert.equal(h.menuItems[0].description, undefined);
});

test("buscar: aunque el foco tarde en cambiar, nada escribe en el campo prestado", async () => {
  const h = await setup({ "a.ts": "x1 x2 x3\n" });
  const ed = await edit(h, "a.ts");
  await h.press("find");
  const q = h.find("find-field").p.editor;
  q.type("x");
  // El foco pedido se aplica al dibujar un cuadro, no en el acto.
  let focus = q, wanted = null;
  for (const e of [ed, q]) { e.Focus = () => { wanted = e; }; e.Focused = () => focus === e; }
  const frame = () => { if (wanted) focus = wanted; wanted = null; };
  const tick = () => { for (const x of h.timers.splice(0)) x.f(); h.render(); };
  const lentKeys = () => h.field().p.keys.includes("Enter") && h.field().p.keys.includes("Backspace");
  q.Submitted.Fire("x");
  h.render();
  // Cuadro demorado: vencen varios plazos antes de que el editor llegue a tomar el foco.
  for (let i = 0; i < 5; i++) tick();
  assert.ok(lentKeys());
  frame(); // ahora sí lo toma
  assert.equal(focus, ed);
  const at = ed.SelectionUtf16();
  ed.type("z", at.start, at.stop); // una letra que llega justo entonces
  assert.equal(ed.Text(), "x1 x2 x3\n");
  tick();
  assert.ok(lentKeys(), "sigue prestado hasta verlo de vuelta");
  frame();
  tick();
  assert.equal(focus, q);
  assert.deepEqual(h.field().p.keys, ["Mod+F"]);
  assert.equal(ed.Text(), "x1 x2 x3\n");
  // Ya devuelto, lo que se escribe queda.
  ed.type("!");
  assert.equal(ed.Text(), "x1 x2 x3\n!");
});

test("buscar: cambiar de pestaña con el campo prestado no deja teclas tomadas", async () => {
  const h = await setup({ "a.ts": "x1 x2\n", "b.ts": "hola\n" });
  await edit(h, "b.ts");
  const ed = await edit(h, "a.ts");
  await h.press("find");
  const q = h.find("find-field").p.editor;
  q.type("x");
  ed.Focus = () => {}; ed.Focused = () => true; // el foco no vuelve nunca
  q.Submitted.Fire("x");
  h.render();
  for (let i = 0; i < 80; i++) { for (const x of h.timers.splice(0)) x.f(); h.render(); }
  assert.ok(h.field().p.keys.includes("Backspace"));
  const other = await edit(h, "b.ts");
  assert.deepEqual(h.field().p.keys, ["Mod+F"]);
  other.type("!");
  assert.match(other.Text(), /!/);
});
