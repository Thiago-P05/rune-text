// Host simulado mínimo: corre el init.js real contra un disco en memoria.
const Module = require("node:module");
const path = require("node:path");
const SRC = path.join(__dirname, "../plugin");

const signal = () => {
  const fns = [];
  return { Connect: f => (fns.push(f), { Disconnect() {} }), Fire: (...a) => fns.slice().forEach(f => f(...a)) };
};
const ui = new Proxy({}, { get: (_, t) => t === "hex" ? x => x : (a, b, c) =>
  t === "text" || t === "icon" ? { t, value: a, p: b || {} } : { t, p: a || {}, c: b } });

const original = Module._load;
Module._load = function (request, ...rest) {
  if (request === "@opencode/ui") return ui;
  if (request === "@opencode/plugin") return { defineWindow: f => f };
  return original.call(this, request, ...rest);
};

let focusOwner = null;
function makeEditor() {
  let text = "", a = 0, b = 0, version = 0, focused = false;
  const undo = [], redo = [];
  const ed = {
    Changed: signal(), Submitted: signal(), KeyPressed: signal(),
    Text: () => text,
    SetText: v => { text = v; a = b = v.length; undo.length = redo.length = 0; version++; },
    SelectAll: () => { a = 0; b = text.length; },
    Insert: v => { undo.push(text); redo.length = 0; text = text.slice(0, a) + v + text.slice(b); a = b = a + v.length; version++; },
    Undo: () => { if (undo.length) { redo.push(text); text = undo.pop(); version++; } },
    Redo: () => { if (redo.length) { undo.push(text); text = redo.pop(); version++; } },
    SelectionUtf16: () => ({ start: Math.min(a, b), stop: Math.max(a, b) }),
    SetSelectionUtf16: (x, y) => { a = x; b = y; version++; return true; },
    SetSelection: (x, y) => { a = x; b = y; },
    // Como en la app, el teclado lo tiene un solo campo a la vez.
    Focus: () => { if (focusOwner && focusOwner !== ed) focusOwner.blur(); focusOwner = ed; focused = true; },
    blur: () => { focused = false; },
    Focused: () => focused,
    Version: () => version,
    // Lo que hace una persona en el campo.
    type: (v, at = text.length, end = at) => { a = at; b = end; ed.Insert(v); ed.Changed.Fire(text); }
  };
  return ed;
}

function makeDisk() {
  const files = new Map(), watchers = [], writes = [], stats = new Map();
  const notify = p => watchers.filter(w => !w.closed && w.path === p).forEach(w => w.Changed.Fire(p));
  return {
    files, watchers, writes, stats,
    set(p, v) { files.set(p, v); notify(p); },
    remove(p) { files.delete(p); notify(p); },
    open: () => watchers.filter(w => !w.closed).map(w => w.path)
  };
}

function createHost(previous) {
  const disk = previous ? previous.disk : makeDisk();
  const store = previous ? previous.store : new Map();
  const editors = previous ? previous.editors : [];
  const menuItems = [], timers = [], commands = new Map(), memos = new Map(), trees = [], quotes = [], attached = [], dialogs = [];
  let created = 0, hot, panel, confirm = false, routed = { id: "s1", directory: "C:/proj", serverId: "local" };
  const routedChanged = signal(), focusChanged = signal(), disposing = signal();
  global.task = {
    delay: (s, f) => { const h = { f }; timers.push(h); return h; },
    defer: f => { const h = { f }; timers.push(h); return h; },
    cancel: h => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); }
  };
  const services = {
    Layout: { OpenPanel() {}, PanelState: () => "visible", PanelSidebar: () => ({ opened: true, width: 220, side: "start" }) },
    Sessions: { Routed: () => routed, RoutedChanged: routedChanged },
    Servers: { Current: () => "local" },
    Store: { Value: (name, initial) => ({ Get: () => store.has(name) ? store.get(name) : initial, Set: v => store.set(name, v), Version: () => JSON.stringify(store.get(name) || null) }) },
    Workspace: {
      StatAsync: async p => disk.files.has(p)
        ? { exists: true, isDir: false, size: disk.stats.get(p) || Buffer.byteLength(disk.files.get(p)), modified: 0 }
        : { exists: false, isDir: false, size: 0, modified: 0 },
      ReadFileAsync: async p => ({ text: disk.files.get(p) }),
      WriteFileAsync: async (p, v) => { disk.writes.push([p, v]); disk.set(p, v); return { ok: true }; },
      WatchPath: p => { const w = { path: p, closed: false, Changed: signal(), Close() { w.closed = true; } }; disk.watchers.push(w); return w; },
      OpenDocument: p => { const d = { path: p, closed: false, Version: () => 0, Reload() {}, Close() { d.closed = true; } }; return d; },
      OpenTree: () => { const t = { closed: false, Version: () => 0, Find: q => [...disk.files.keys()].filter(p => p.includes(q)), Refresh() {}, Close() { t.closed = true; } }; trees.push(t); return t; }
    },
    Dialog: { ConfirmAsync: async o => { dialogs.push(o); return confirm; } },
    Menu: { OpenAsync: async () => null },
    Composer: { Active: () => true, AttachQuote: q => quotes.push(q), AttachFile: f => (attached.push(f), "a1") },
    System: { CopyText() {}, Reveal() {} }
  };
  const ctx = {
    id: "rune-text",
    AddMenuItem: m => menuItems.push(m),
    GetService: n => services[n],
    CreateSignal: () => { let v = 0; return { Fire: () => v++, Version: () => v }; },
    CreateEditor: () => editors[created++] || (editors[created - 1] = makeEditor()),
    BindHotState: (save, load) => { hot = { save, load }; },
    AddCommand: c => commands.set(c.id, c),
    AddPanel: s => { panel = s; },
    FocusChanged: focusChanged, Disposing: disposing
  };
  // Los editores son los mismos tras recargar: sus señales viejas se descartan como hace el host.
  for (const ed of editors) { ed.Changed = signal(); ed.Submitted = signal(); ed.KeyPressed = signal(); }
  delete require.cache[require.resolve(path.join(SRC, "init.js"))];
  require(path.join(SRC, "init.js"))(ctx);
  if (previous) hot.load(JSON.parse(JSON.stringify(previous.hot.save())));

  const view = { dark: true, Memo: (key, version, build) => {
    const hit = memos.get(key);
    if (hit && hit.version === version) return hit.node;
    const node = build();
    memos.set(key, { version, node });
    return node;
  } };
  let tree;
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  const render = () => tree = panel.render(view, { sessionId: routed.id, directory: routed.directory, width: 640, height: 560 });
  const settle = async () => {
    await flush();
    for (let n = 0; n < 6; n++) {
      render();
      for (const h of timers.splice(0)) h.f();
      await flush();
    }
    return render();
  };
  const all = (node, out = []) => {
    if (Array.isArray(node)) node.forEach(x => all(x, out));
    else if (node && node.t) { out.push(node); all(node.c, out); }
    return out;
  };
  const find = key => all(tree).find(n => n.p.key === key);
  const host = {
    menuItems, disk, store, editors, commands, trees, quotes, attached, dialogs, settle, render, find, flush, timers,
    get hot() { return hot; },
    get panel() { return panel; },
    text: () => all(tree).filter(n => n.t === "text").map(n => String(n.value)).join(" | "),
    set confirm(v) { confirm = v; },
    async press(key) {
      const n = find(key);
      if (!n) throw Error("no hay nodo " + key);
      await n.p.onPress({});
      return settle();
    },
    async open(p) { await settle(); find("workspace-tree").p.onSelect({ path: p }); return settle(); },
    async route(id, directory = "C:/proj") { routed = { id, directory, serverId: "local" }; routedChanged.Fire(routed); return settle(); },
    async save() { await commands.get("save").run(); return settle(); },
    field: () => all(tree).find(n => n.t === "field" && String(n.p.key).startsWith("body-")),
    editor: () => host.field().p.editor,
    tab: name => all(tree).find(n => String(n.p.key).startsWith("tab-") && n.p.label === name),
    dirty: name => !!all(host.tab(name)).find(n => n.p.key === "tab-dot")
  };
  return host;
}

module.exports = { createHost };
