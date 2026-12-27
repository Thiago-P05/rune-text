const host = require("@opencode/ui");
// El motor funde lo que aparece y desliza lo que se mueve en el cuadro de un clic o una tecla. Acá
// nada funde; lo que se reacomoda cambia de clave y entra ya en su lugar.
const still = (make, at) => (...args) => { args[at] = { enter: "none", exit: "none", ...args[at] }; return make(...args); };
const ui = { hex: host.hex, text: still(host.text, 1), icon: still(host.icon, 1) };
for (const name of ["box", "row", "col", "button", "iconButton", "field", "fileTree", "codeView", "markdown", "spacer", "panelSidebar"]) ui[name] = still(host[name], 0);
const plugin = require("@opencode/plugin");
const D = require("./doc");

const id = "rune-text";
const SLOTS = 12;
const leaf = p => p.split("/").pop();
const projectName = p => p.replace(/[\\/]+$/g, "").split(/[\\/]/).pop() || p;
const isMarkdown = p => /\.(?:md|markdown)$/i.test(p);
const size = n => n < 1024 * 1024 ? Math.ceil(n / 1024) + " KB" : (n / 1048576).toFixed(1).replace(".", ",") + " MB";
const PERSIST = ["path", "slot", "raw", "initial", "mode", "wide", "kind", "size", "eol", "bom", "dirty", "conflict", "used"];

module.exports = plugin.defineWindow(ctx => {
  const get = n => ctx.GetService(n), layout = get("Layout"), ws = get("Workspace"), sessions = get("Sessions");
  const signal = ctx.CreateSignal(), refresh = () => signal.Fire();
  // Host-owned fields: text, caret and undo survive plugin reloads. Keep creation order stable.
  const editors = Array.from({ length: SLOTS }, () => ctx.CreateEditor(""));
  const filterEd = ctx.CreateEditor("");
  const findEd = ctx.CreateEditor("");
  const recent = get("Store").Value("recent", {});
  const states = new Map();
  // epoch y uid entran en las versiones de los memos: sin ellos quedan handlers de una pestaña o árbol cerrados.
  let attached = null, clock = 0, epoch = 0, uid = 0;

  const current = () => {
    const s = sessions.Routed();
    if (!s || !s.id || !s.directory || s.serverId !== "local" || get("Servers").Current() !== "local") return null;
    return JSON.stringify([s.id, s.directory]);
  };
  const active = () => states.get(current());
  const live = (s, t) => active() === s && s.tabs.includes(t);
  const stateFor = key => {
    let s = states.get(key);
    if (!s) { s = { tabs: [], index: 0 }; states.set(key, s); }
    Object.assign(s, { key, dir: JSON.parse(key)[1] });
    return s;
  };

  const textOf = t => D.lf(editors[t.slot].Text());
  const measure = t => { if (t.slot >= 0) t.dirty = textOf(t) !== t.initial; };
  const fail = (s, e) => { s.msg = String(e && e.message || e); refresh(); };

  // ---- Recursos del host: árbol, vigilancia y documentos de lectura ----
  const release = t => {
    if (t.timer) { task.cancel(t.timer); t.timer = null; }
    if (t.watch) { try { t.watch.Close(); } catch (_) {} t.watch = null; }
    if (t.doc) { try { t.doc.Close(); } catch (_) {} t.doc = null; }
  };
  const watch = (s, t) => {
    if (t.watch) return;
    try {
      t.watch = ws.WatchPath(t.path);
      // Un guardado atómico o por partes dispara varios avisos: se lee una sola vez al asentarse.
      t.watch.Changed.Connect(() => {
        if (t.timer) task.cancel(t.timer);
        t.timer = task.delay(0.15, () => { t.timer = null; sync(s, t); });
      });
    } catch (_) { t.watch = null; }
  };
  // Suelta el campo prestado a la búsqueda (ver lend): sin esto otra pestaña heredaría sus teclas.
  const unlend = s => { s.peek = false; lent = null; s.lend = (s.lend || 0) + 1; };
  const detach = () => {
    const s = attached;
    attached = null;
    if (!s) return;
    unlend(s);
    epoch++;
    s.tabs.forEach(release);
    if (s.tree) { try { s.tree.Close(); } catch (_) {} s.tree = null; }
  };
  const attach = s => {
    if (attached === s || active() !== s) return;
    detach();
    epoch++;
    attached = s;
    s.tabs.forEach(t => { watch(s, t); sync(s, t); });
  };
  const treeOf = s => s.tree || (s.tree = ws.OpenTree(""));

  // ---- Disco ----
  async function load(path) {
    const info = await ws.StatAsync(path);
    if (!info || !info.exists || info.isDir) return { kind: "missing" };
    if (info.size > D.MAX_EDIT) return { kind: "big", size: info.size };
    const r = await ws.ReadFileAsync(path);
    if (!r || r.error || typeof r.text !== "string") return { kind: "binary", size: info.size };
    const d = D.decode(r.text);
    if (!d.ok) return { kind: d.reason, size: info.size };
    return { kind: "text", size: info.size, raw: r.text, text: d.text, eol: d.eol, bom: d.bom };
  }

  const freeSlot = () => {
    const used = new Map();
    for (const s of states.values()) for (const t of s.tabs) if (t.slot >= 0) used.set(t.slot, { s, t });
    for (let n = 0; n < SLOTS; n++) if (!used.has(n)) return n;
    // Sin lugar: se cierra la pestaña sin cambios que hace más que no se usa.
    const old = [...used.values()].filter(x => !x.t.dirty && !x.t.conflict).sort((a, b) => (a.t.used || 0) - (b.t.used || 0))[0];
    if (!old) return -1;
    const slot = old.t.slot;
    drop(old.s, old.t);
    return slot;
  };

  // Reemplaza el contenido dejando un paso de deshacer.
  const setText = (slot, text) => {
    const ed = editors[slot], at = ed.SelectionUtf16();
    if (lent && lent.ed === ed) lent = null;
    ed.SelectAll();
    ed.Insert(text);
    if (D.lf(ed.Text()) !== text) ed.SetText(text);
    ed.SetSelectionUtf16(at.start, at.start);
  };

  let lent = null; // El campo prestado para desplazar la búsqueda, con su texto.
  const fill = (t, disk) => {
    Object.assign(t, { raw: disk.raw, initial: disk.text, eol: disk.eol, bom: disk.bom, size: disk.size, kind: "text", conflict: null, dirty: false });
  };

  function adopt(t, disk) {
    if (disk.kind !== "text") {
      Object.assign(t, { kind: disk.kind, size: disk.size || 0, slot: -1, raw: null, initial: null, conflict: null, dirty: false });
      return;
    }
    const slot = freeSlot();
    if (slot < 0) throw Error("Hay demasiadas pestañas con cambios sin guardar. Guardá o cerrá alguna.");
    editors[slot].SetText(disk.text);
    if (D.lf(editors[slot].Text()) !== disk.text) throw Error("El campo de edición no admite este archivo.");
    editors[slot].SetSelection(0, 0);
    t.slot = slot;
    fill(t, disk);
  }

  async function syncOnce(s, t) {
    const disk = await load(t.path);
    if (!live(s, t)) return;
    if (disk.kind === "missing") {
      if (t.kind === "missing" || (t.conflict && t.conflict.gone)) return;
      if (t.slot >= 0) t.conflict = { gone: true };
      else t.kind = "missing";
    } else if (t.kind !== "text") {
      if (disk.kind === t.kind && disk.size === t.size) { if (t.doc) t.doc.Reload(); return; }
      adopt(t, disk);
    } else if (disk.kind === "text" && disk.raw === t.raw) {
      if (!t.conflict) return;
      t.conflict = null;
    } else {
      measure(t);
      if (disk.kind !== "text") {
        if (t.dirty) t.conflict = { blocked: true };
        else adopt(t, disk);
      } else if (!t.dirty) {
        setText(t.slot, disk.text);
        fill(t, disk);
      } else if (textOf(t) === disk.text) {
        fill(t, disk);
      } else {
        if (t.conflict && t.conflict.raw === disk.raw) return;
        t.conflict = { raw: disk.raw };
      }
    }
    if (t.doc) t.doc.Reload();
    refresh();
  }
  async function sync(s, t) {
    // Mientras se guarda, el disco es el nuestro: write vuelve a comparar al terminar.
    if (t.writing) return;
    if (t.syncing) { t.again = true; return; }
    t.syncing = true;
    try {
      do { t.again = false; await syncOnce(s, t); } while (t.again && live(s, t));
    } catch (e) { if (live(s, t)) fail(s, e); }
    finally { t.syncing = false; }
  }

  // ---- Acciones ----
  async function run(s, fn) {
    if (active() !== s || s.busy) return;
    s.busy = true; s.msg = ""; refresh();
    try { await fn(); }
    catch (e) { fail(s, e); }
    finally { s.busy = false; refresh(); }
  }

  const remember = (s, path) => {
    const all = { ...recent.Get() };
    all[s.dir] = [path, ...(all[s.dir] || []).filter(p => p !== path)].slice(0, 8);
    recent.Set(all);
  };

  const select = (s, i) => {
    s.index = i;
    const t = s.tabs[i];
    if (t) t.used = ++clock;
    s.find = false;
    unlend(s);
    refresh();
  };

  const open = (s, path) => run(s, async () => {
    if (!D.allowedPath(path)) throw Error("Ese archivo está fuera del proyecto o su nombre no es válido.");
    const at = () => s.tabs.findIndex(t => t.path.toLowerCase() === path.toLowerCase());
    let i = at();
    if (i < 0) {
      const disk = await load(path);
      if (active() !== s) return;
      if (disk.kind === "missing") {
        const all = { ...recent.Get() };
        all[s.dir] = (all[s.dir] || []).filter(p => p !== path);
        recent.Set(all);
        throw Error("«" + path + "» ya no existe.");
      }
      const t = { path, uid: ++uid, slot: -1, mode: isMarkdown(path) ? "preview" : "read", wide: false };
      adopt(t, disk);
      i = s.tabs.push(t) - 1;
      watch(s, t);
      remember(s, path);
    } else sync(s, s.tabs[i]);
    select(s, i);
  });

  const conflictText = t => t.conflict.gone ? "El archivo se borró o se movió en disco." : "El archivo cambió en disco mientras lo editabas.";

  async function write(s, t, recreate) {
    const disk = await load(t.path);
    if (!live(s, t)) return;
    if (disk.kind === "missing") {
      if (!recreate) { t.conflict = { gone: true }; return; }
    } else if (disk.kind !== "text" || disk.raw !== t.raw) {
      t.conflict = disk.kind === "text" ? { raw: disk.raw } : { blocked: true };
      return;
    }
    const value = textOf(t), raw = D.encode(value, t.eol, t.bom);
    if (D.byteLength(raw) > D.MAX_EDIT) throw Error("El texto supera el límite de 1 MB. No se guardó.");
    t.writing = true;
    try {
      const result = await ws.WriteFileAsync(t.path, raw, { createDirs: true });
      if (!result || !result.ok) throw Error("No se pudo guardar: " + (result && result.error || "revisá el permiso de escritura."));
      Object.assign(t, { raw, initial: value, size: D.byteLength(raw), conflict: null });
    } finally { t.writing = false; }
    measure(t);
    if (t.doc) t.doc.Reload();
    sync(s, t);
  }
  const save = s => run(s, async () => {
    const t = s.tabs[s.index];
    if (!t || t.slot < 0) return;
    if (t.conflict) { s.msg = "Primero elegí qué versión conservar."; return; }
    measure(t);
    if (t.dirty) await write(s, t, false);
  });

  const reload = (s, t) => run(s, async () => {
    const disk = await load(t.path);
    if (!live(s, t)) return;
    if (disk.kind === "missing") { t.conflict = { gone: true }; return; }
    if (disk.kind !== "text") adopt(t, disk);
    else { setText(t.slot, disk.text); fill(t, disk); }
    if (t.doc) t.doc.Reload();
  });
  const keepMine = (s, t) => run(s, async () => {
    if (t.conflict.gone) return write(s, t, true);
    const disk = await load(t.path);
    if (!live(s, t)) return;
    if (disk.kind === "missing") { t.conflict = { gone: true }; return; }
    if (disk.kind !== "text") { t.conflict = { blocked: true }; return; }
    Object.assign(t, { raw: disk.raw, initial: disk.text, eol: disk.eol, bom: disk.bom, conflict: null });
    if (t.doc) t.doc.Reload();
    measure(t);
  });

  function drop(s, t) {
    const pos = s.tabs.indexOf(t);
    if (pos < 0) return;
    release(t);
    if (t.slot >= 0) editors[t.slot].SetText("");
    s.tabs.splice(pos, 1);
    if (pos < s.index) s.index--;
    else if (pos === s.index) s.index = Math.max(0, Math.min(pos, s.tabs.length - 1));
  }
  async function closeTab(s, t) {
    if (!live(s, t) || s.busy || s.confirming) return;
    measure(t);
    if (t.dirty) {
      s.confirming = true; refresh();
      let discard = false;
      try {
        discard = await get("Dialog").ConfirmAsync({ title: "Descartar cambios",
          body: "«" + leaf(t.path) + "» tiene cambios sin guardar. Si lo cerrás, se pierden.",
          confirmLabel: "Descartar", cancelLabel: "Cancelar", destructive: true });
      } catch (e) { fail(s, e); }
      finally { s.confirming = false; }
      if (!discard || !live(s, t)) { refresh(); return; }
    }
    drop(s, t);
    s.find = false;
    refresh();
  }

  function setMode(s, t, mode) {
    if (!live(s, t) || t.mode === mode) return;
    t.mode = mode;
    s.find = false;
    refresh();
    sync(s, t);
    if (mode === "edit" && t.slot >= 0) task.delay(0.05, () => { if (live(s, t) && s.tabs[s.index] === t && t.mode === "edit") editors[t.slot].Focus(); });
  }

  function sendToChat(s, t) {
    const composer = get("Composer");
    try {
      if (!composer.Active()) throw Error("Abrí el chat de la sesión para enviarle el archivo.");
      let picked = "", from = 0, to = 0;
      if (t.slot >= 0 && (t.mode === "edit" || t.dirty)) {
        const sel = editors[t.slot].SelectionUtf16(), text = textOf(t);
        const a = sel.start, b = sel.stop;
        if (b > a) { picked = text.slice(a, b); from = D.lineOf(text, a); to = D.lineOf(text, b - 1); }
        else if (t.dirty) { picked = text; from = 1; to = D.lineOf(text, text.length - 1); }
      }
      if (picked) composer.AttachQuote({ text: picked, label: t.path + ":" + from + "-" + to, source: t.path });
      else if (!composer.AttachFile({ path: t.path })) throw Error("No se pudo adjuntar el archivo.");
    } catch (e) { fail(s, e); }
  }

  function findStep(s, t, step) {
    if (!live(s, t) || t.slot < 0) return;
    const text = textOf(t), q = findEd.Text(), hits = D.findAll(text, q);
    if (!hits.length) return;
    const ed = editors[t.slot], sel = ed.SelectionUtf16();
    const onHit = sel.stop - sel.start === q.length && hits.includes(sel.start);
    let i = step > 0 ? hits.findIndex(h => onHit ? h > sel.start : h >= sel.start) : hits.filter(h => h < sel.start).length - 1;
    if (i < 0) i = step > 0 ? 0 : hits.length - 1;
    lend(s, t, ed);
    ed.SetSelectionUtf16(hits[i], hits[i] + q.length);
    refresh();
  }
  // El campo solo desplaza hasta la selección mientras tiene el teclado, así que se le presta. El foco
  // cambia recién al dibujar y un cuadro puede demorarse: se espera a ver que lo tomó y que lo devolvió.
  // Hasta entonces Enter y borrar vienen acá (`keys`) y una letra que entre se deshace, para que nada
  // escriba en el archivo. Solo lectura no sirve: así el campo no desplaza.
  function lend(s, t, ed) {
    const turn = (s.lend = (s.lend || 0) + 1);
    let took = false, tries = 0;
    const release = () => { s.peek = false; lent = null; refresh(); };
    s.peek = true;
    lent = { ed, text: ed.Text(), armed: true };
    ed.Focus();
    const wait = () => task.delay(0.03, () => {
      if (turn !== s.lend) return;
      if (!s.find || !live(s, t)) return release();
      tries++;
      if (!took) {
        took = ed.Focused() || tries > 20;
        if (took) findEd.Focus();
      } else if (!ed.Focused()) return release();
      else findEd.Focus();
      // Si el foco no vuelve, sigue prestado hasta el próximo Enter o Escape.
      if (tries < 60) wait();
    });
    wait();
  }
  function toggleFind(s, open) {
    s.find = open;
    if (!open) unlend(s);
    refresh();
    const t = s.tabs[s.index];
    if (open) task.delay(0.05, () => findEd.Focus());
    else if (t && t.slot >= 0) editors[t.slot].Focus();
  }

  async function menu(s, anchorKey, items) {
    try { return await get("Menu").OpenAsync({ anchorKey, align: "end", items }); }
    catch (e) { fail(s, e); return null; }
  }
  async function projectMenu(s) {
    const pick = await menu(s, "project-menu", [
      { id: "root", title: projectName(s.dir), detail: "Proyecto actual", checked: true, enabled: false },
      { id: "refresh", title: "Actualizar árbol" },
      { id: "copy-root", title: "Copiar ruta del proyecto" },
      { id: "reveal-root", title: "Mostrar en el explorador" }
    ]);
    if (!pick || active() !== s) return;
    try {
      if (pick === "refresh") treeOf(s).Refresh();
      else if (pick === "copy-root") get("System").CopyText(s.dir);
      else if (pick === "reveal-root") get("System").Reveal(s.dir);
    } catch (e) { fail(s, e); }
  }
  async function more(s, t) {
    const items = [];
    if (t.slot >= 0) items.push({ id: "copy", title: "Copiar contenido" });
    items.push({ id: "copy-path", title: "Copiar ruta" }, { id: "reveal", title: "Mostrar en el explorador" });
    if (t.mode === "preview") items.push({ id: "wide", title: "Ancho completo", checked: !!t.wide });
    if (t.slot >= 0 && t.dirty) items.push({ id: "reload", title: "Descartar cambios y recargar" });
    items.push({ id: "close", title: "Cerrar archivo", danger: true });
    const pick = await menu(s, "more", items);
    if (!pick || !live(s, t) || s.busy) return;
    const full = s.dir.replace(/[\\/]+$/, "") + "/" + t.path;
    try {
      if (pick === "copy") get("System").CopyText(D.encode(textOf(t), t.eol, false));
      else if (pick === "copy-path") get("System").CopyText(full);
      else if (pick === "reveal") get("System").Reveal(full);
      else if (pick === "wide") { t.wide = !t.wide; refresh(); }
      else if (pick === "reload") return reload(s, t);
      else if (pick === "close") return closeTab(s, t);
    } catch (e) { fail(s, e); }
  }

  // ---- Señales ----
  editors.forEach((ed, slot) => ed.Changed.Connect(() => {
    if (lent && lent.ed === ed) {
      // Se deshace una sola vez por cambio: si no alcanza (no fue una letra), no se sigue deshaciendo.
      if (ed.Text() === lent.text) lent.armed = true;
      else if (lent.armed) { lent.armed = false; ed.Undo(); return; }
    }
    for (const s of states.values()) for (const t of s.tabs) if (t.slot === slot) {
      const was = t.dirty;
      measure(t);
      if (was !== t.dirty) refresh();
      return;
    }
  }));
  editors.forEach(ed => ed.KeyPressed.Connect(key => {
    const s = active(), t = s && s.tabs[s.index];
    if (!t) return;
    if (key === "Mod+F") toggleFind(s, true);
    else if (key === "Escape") toggleFind(s, false);
    else if (key === "Enter" || key === "Shift+Enter") findStep(s, t, key === "Enter" ? 1 : -1);
  }));
  filterEd.Changed.Connect(refresh);
  findEd.Changed.Connect(refresh);
  findEd.KeyPressed.Connect(key => {
    const s = active(), t = s && s.tabs[s.index];
    if (!t) return;
    if (key === "Escape") toggleFind(s, false);
    else findStep(s, t, key === "Shift+Enter" ? -1 : 1);
  });
  findEd.Submitted.Connect(() => { const s = active(), t = s && s.tabs[s.index]; if (t) findStep(s, t, 1); });
  sessions.RoutedChanged.Connect(() => { if (attached && attached.key !== current()) detach(); refresh(); });
  ctx.FocusChanged.Connect(focused => { if (focused && attached && active() === attached) attached.tabs.forEach(t => sync(attached, t)); });
  ctx.Disposing.Connect(detach);
  ctx.BindHotState(
    () => Array.from(states, ([key, s]) => [key, { index: s.index, tabs: s.tabs.map(t => Object.fromEntries(PERSIST.map(k => [k, t[k]]))) }]),
    rows => {
      if (!Array.isArray(rows)) return;
      for (const [key, data] of rows) states.set(key, { index: data.index, tabs: data.tabs.map(old => {
        const t = { ...old, uid: ++uid, kind: old.kind || "text" };
        clock = Math.max(clock, t.used || 0);
        // 0.4.x guardaba solo raw/initial y un modo "edit" para todo el código.
        if (t.kind === "text") {
          if (!t.eol) Object.assign(t, { eol: t.raw.includes("\r\n") ? "\r\n" : "\n", bom: t.raw.startsWith("\uFEFF") });
          measure(t);
        }
        return t;
      }) });
    });

  ctx.AddCommand({ id: "open", title: "Abrir Editor Archivos", slash: { name: "editor" }, bind: "mod+alt+e", requiresSession: true, run: () => layout.OpenPanel(id) });
  ctx.AddCommand({ id: "save", title: "Guardar en Editor Archivos", bind: "mod+s", editable: true,
    run: () => {
      const s = active(), t = s && s.tabs[s.index];
      if (t && t.slot >= 0 && !s.busy && (editors[t.slot].Focused() || t.dirty) &&
          layout.PanelState(id, sessions.Routed().id) === "visible") return save(s);
    } });

  // ---- Vista ----
  const press = (s, fn) => () => { if (active() !== s || s.confirming) return; return fn(); };

  function sidebar(s, t, opened, atEnd) {
    const name = projectName(s.dir);
    return ui.col({ key: "explorer", w: "full", h: "full", minH: 0, fill: "bg-weak" }, [
      opened ? ui.row({ key: "project", align: "center", gap: 6, h: 44, w: "full", pl: atEnd ? 14 : 48, pr: atEnd ? 48 : 8 }, [
        ui.text(name, { size: 13, weight: "semibold", color: "text-strong", truncate: true, grow: 1 }),
        ui.iconButton({ key: "project-menu", icon: "ellipsis", size: "small", label: "Proyecto " + name, help: "Proyecto", onPress: press(s, () => projectMenu(s)) })
      ]) : null,
      ui.col({ key: "filter-wrap", px: 4, pb: 4, w: "full" }, [
        ui.field({ key: "filter", editor: filterEd, variant: "filter", placeholder: "Filtrar archivos", w: "full",
          onSubmit: () => {
            const q = filterEd.Text();
            if (!q) return;
            const hit = treeOf(s).Find(q).find(D.allowedPath);
            if (hit) return open(s, hit);
          } })
      ]),
      ui.fileTree({ key: "workspace-tree", tree: treeOf(s), filter: filterEd.Text() || undefined,
        selectedPath: t ? t.path : undefined, highlightedPath: t ? t.path : undefined, grow: 1, w: "full", minH: 0,
        onSelect: e => { if (e && e.path) return open(s, e.path); } })
    ]);
  }

  function emptyView(s) {
    const items = (recent.Get()[s.dir] || []).slice(0, 8);
    return ui.col({ key: "empty", grow: 1, w: "full", h: "full", align: "center", pt: 56, px: 20, gap: 6, fill: "bg-base" }, [
      s.msg ? errorBanner(s) : null,
      ui.icon("folder", { size: 28, color: "icon-weak" }),
      ui.text("Abrí un archivo", { size: 14, weight: "semibold", color: "text-strong" }),
      ui.text("Elegilo en el árbol o filtrá por nombre y apretá Enter.", { size: 12, color: "text-weak", textAlign: "center", wrap: true, w: "full" }),
      items.length ? ui.col({ key: "recent", w: "full", maxW: 380, pt: 18, gap: 1 }, [
        ui.text("Recientes", { size: 11, weight: "medium", color: "text-weaker", pl: 8, pb: 4 }),
        ...items.map(path => ui.row({ key: "recent-" + path, role: "button", label: "Abrir " + path, align: "center", gap: 8, w: "full", h: 28, px: 8, radius: 6, hover: "surface-hover", onPress: press(s, () => open(s, path)) }, [
          ui.icon("file:" + leaf(path), { size: 14 }),
          ui.text(leaf(path), { size: 12, color: "text-base" }),
          ui.text(path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "", { size: 11, color: "text-weaker", truncate: true, grow: 1, minW: 0 })
        ]))
      ]) : null
    ]);
  }

  function tabStrip(s, pad) {
    return ui.row({ key: "open-tabs", align: "center", h: 40, w: "full", pl: pad.l, pr: pad.r, scrollX: true }, [ui.row({ key: "tabs", gap: 2, shrink: false }, s.tabs.map((tab, i) => {
      const on = i === s.index, label = leaf(tab.path);
      return ui.row({ key: "tab-" + tab.path, role: "button", label, gap: 6, align: "center", h: 28, pl: 8, pr: 2, radius: 7, shrink: false,
        fill: on ? "surface-selected" : undefined, hover: on ? undefined : "surface-hover", help: tab.path,
        onPress: press(s, () => { if (s.index !== i) { select(s, i); sync(s, tab); } }),
        onMiddlePress: press(s, () => closeTab(s, tab)) }, [
        ui.icon("file:" + label, { size: 13 }),
        ui.text(label, { size: 12, color: on ? "text-strong" : "text-weak", truncate: true, maxW: 150 }),
        tab.conflict ? ui.box({ key: "tab-dot", w: 7, h: 7, radius: 4, fill: "status-danger", label: "Conflicto" })
          : tab.dirty ? ui.box({ key: "tab-dot", w: 7, h: 7, radius: 4, fill: "status-warning", label: "Cambios sin guardar" })
          : ui.box({ key: "tab-clean", w: 7, h: 7 }),
        ui.iconButton({ key: "tab-close-" + i, icon: "close", size: "small", label: "Cerrar " + label, help: "Cerrar", onPress: press(s, () => closeTab(s, tab)) })
      ]);
    }))]);
  }

  function toolbar(s, t, width) {
    const editable = t.slot >= 0, md = isMarkdown(t.path);
    const mode = (value, text) => ui.button({ key: "mode-" + value, text, size: "small", variant: t.mode === value ? "neutral" : "ghost-muted", pressed: t.mode === value,
      onPress: press(s, () => setMode(s, t, value)) });
    const tool = (key, icon, label, onPress, extra) => ui.iconButton({ key, icon, label, help: label, size: "small", onPress: press(s, onPress), ...extra });
    const tight = width < 420;
    return ui.row({ key: "file-tools", align: "center", gap: 2, h: 36, w: "full", px: 8 }, [
      editable && (!md || t.mode === "read") ? mode("read", "Leer") : null,
      editable ? mode("edit", "Editar") : null,
      editable && md ? mode("preview", tight ? "Vista" : "Vista previa") : null,
      ui.spacer({ key: "gap" }),
      editable && t.mode === "edit" && !tight ? tool("undo", "undo", "Deshacer", () => { editors[t.slot].Undo(); measure(t); refresh(); }) : null,
      editable && t.mode === "edit" && !tight ? tool("redo", "redo", "Rehacer", () => { editors[t.slot].Redo(); measure(t); refresh(); }) : null,
      editable && t.mode === "edit" ? tool("find", "search", "Buscar en el archivo (Ctrl+F)", () => toggleFind(s, !s.find), { pressed: !!s.find }) : null,
      tool("send", "send", "Enviar al chat", () => sendToChat(s, t)),
      tool("more", "ellipsis", "Más acciones", () => more(s, t)),
      editable && t.dirty ? ui.button({ key: "save-file", text: "Guardar", size: "small", variant: "primary", help: "Guardar (Ctrl+S)", disabled: !!s.busy || !!t.conflict, onPress: press(s, () => save(s)) }) : null
    ]);
  }

  const banner = (key, tone, words, actions) => ui.row({ key, align: "center", gap: 8, w: "full", px: 12, py: 7, wrap: true, fill: "status-" + tone + "-bg" }, [
    ui.text(words, { size: 12, color: "text-strong", grow: 1, minW: 180, wrap: true }),
    ...actions
  ]);
  const action = (s, key, text, fn, variant) => ui.button({ key, text, size: "small", variant: variant || "neutral", disabled: !!s.busy, onPress: press(s, fn) });

  const errorBanner = s => banner("error", "danger", s.msg, [action(s, "error-ok", "Entendido", () => { s.msg = ""; refresh(); })]);

  function banners(s, t) {
    const out = [];
    if (t.conflict) out.push(banner("conflict", "warning", conflictText(t) + (t.conflict.blocked ? " Ya no es texto editable: copiá lo tuyo antes de recargar." : ""),
      t.conflict.gone ? [action(s, "conflict-close", "Cerrar", () => closeTab(s, t)), action(s, "conflict-keep", "Volver a crearlo", () => keepMine(s, t), "primary")]
        : [action(s, "conflict-reload", "Recargar", () => reload(s, t)), t.conflict.blocked ? null : action(s, "conflict-keep", "Conservar la mía", () => keepMine(s, t), "primary")]));
    else if (t.mode === "read" && t.dirty) out.push(banner("stale", "info", "Se muestra la versión guardada. Tus cambios están en Editar.", []));
    if (s.msg) out.push(errorBanner(s));
    return out;
  }

  function findBar(s, t) {
    const hits = D.findAll(textOf(t), findEd.Text());
    let label = "";
    if (findEd.Text()) {
      const n = hits.indexOf(editors[t.slot].SelectionUtf16().start);
      label = !hits.length ? "Sin resultados" : n < 0 ? hits.length + (hits.length === 1 ? " resultado" : " resultados") : (n + 1) + " de " + hits.length + " · línea " + D.lineOf(textOf(t), hits[n]);
    }
    return ui.row({ key: "find-bar", align: "center", gap: 4, h: 36, w: "full", px: 8 }, [
      ui.field({ key: "find-field", editor: findEd, placeholder: "Buscar en el archivo", size: "small", grow: 1, minW: 0, keys: ["Escape", "Shift+Enter"] }),
      ui.text(label, { size: 11, color: "text-weak", px: 4 }),
      ui.iconButton({ key: "find-prev", icon: "chevron", size: "small", label: "Anterior", help: "Anterior (Shift+Enter)", rotate: 180, onPress: press(s, () => findStep(s, t, -1)) }),
      ui.iconButton({ key: "find-next", icon: "chevron", size: "small", label: "Siguiente", help: "Siguiente (Enter)", onPress: press(s, () => findStep(s, t, 1)) }),
      ui.iconButton({ key: "find-close", icon: "close", size: "small", label: "Cerrar búsqueda", onPress: press(s, () => toggleFind(s, false)) })
    ]);
  }

  const codeView = t => {
    if (!t.doc) t.doc = ws.OpenDocument(t.path);
    return ui.codeView({ key: "code-" + t.path, doc: t.doc, grow: 1, w: "full", minH: 0 });
  };

  function notice(s, t) {
    const words = {
      big: ["Archivo grande (" + size(t.size) + ")", "Supera 1 MB, así que no se abre para editar."],
      binary: ["No es un archivo de texto", "Es binario o usa una codificación distinta de UTF-8."],
      mixed: ["Finales de línea mezclados", "Combina CRLF y LF. Para no alterarlo, no se abre para editar."],
      missing: ["El archivo ya no existe", "Se borró o se movió."]
    }[t.kind];
    const readable = t.kind === "mixed" || (t.kind === "big" && t.size <= D.MAX_VIEW);
    return ui.col({ key: "notice", grow: 1, w: "full", align: "center", pt: 56, px: 24, gap: 8 }, [
      ui.icon("file:" + leaf(t.path), { size: 28 }),
      ui.text(words[0], { size: 14, weight: "semibold", color: "text-strong", textAlign: "center", wrap: true, w: "full" }),
      ui.text(words[1], { size: 12, color: "text-weak", textAlign: "center", wrap: true, w: "full" }),
      ui.row({ key: "notice-actions", gap: 8, pt: 8 }, [
        readable ? action(s, "read-anyway", "Ver en lectura", () => { t.force = true; refresh(); }, "primary") : null,
        t.kind !== "missing" ? action(s, "reveal", "Mostrar en el explorador", () => get("System").Reveal(s.dir.replace(/[\\/]+$/, "") + "/" + t.path)) : null,
        action(s, "close-notice", "Cerrar", () => closeTab(s, t))
      ])
    ]);
  }

  function body(s, t, height) {
    if (t.slot < 0) return t.force ? codeView(t) : notice(s, t);
    if (t.mode === "edit") return ui.field({ key: "body-" + t.slot, editor: editors[t.slot], label: "Contenido de " + t.path, multiline: true, mono: true, lineNumbers: true,
      keys: s.peek ? ["Mod+F", "Enter", "Shift+Enter", "Escape", "Backspace", "Delete"] : ["Mod+F"], w: "full", h: Math.max(120, height) });
    if (t.mode === "preview") return ui.col({ key: "preview", grow: 1, w: "full", minH: 0, scrollY: true }, [
      ui.col({ key: "preview-column", w: "full", maxW: t.wide ? undefined : 760, px: 24, py: 20 }, [
        ui.markdown({ key: "markdown-" + t.slot, source: textOf(t), selectable: true, w: "full" })
      ])
    ]);
    return codeView(t);
  }

  // La fila de «Nueva pestaña» es un ítem de menú: los paneles no admiten atajo.
  ctx.AddMenuItem({ menu: "session.panel", id: "open", order: 4, title: "Editor Archivos", icon: "files", keybind: `${ctx.id}.open`,
    opened: sid => layout.PanelState(id, sid) !== "closed", run: () => layout.OpenPanel(id) });
  ctx.AddPanel({ id, title: "Editor Archivos", icon: "files", width: 960, wide: true, launcher: false,
    onClose: detach,
    onFocus: () => { if (attached && active() === attached) attached.tabs.forEach(t => sync(attached, t)); },
    render(view, p) {
      const key = current();
      signal.Version();
      if (!key || key !== JSON.stringify([p.sessionId, p.directory])) {
        return ui.col({ center: true, grow: 1, w: "full", h: "full", gap: 8, fill: "bg-base" }, [
          ui.icon("files", { size: 24, color: "icon-weak" }), ui.text("Abrí una sesión local para editar.", { size: 13, color: "text-weak" })]);
      }
      const s = stateFor(key), t = s.tabs[s.index];
      if (attached !== s) task.defer(() => attach(s));
      const side = layout.PanelSidebar() || {}, atEnd = side.side === "end", opened = !t || side.opened !== false;
      const tree = treeOf(s);
      const left = view.Memo("side", [key, epoch, t && t.path, opened, atEnd, view.dark, filterEd.Version(), tree.Version()].join("|"),
        () => sidebar(s, t, opened, atEnd));
      const asideWidth = opened ? side.width || 220 : 0;
      const width = p.width - asideWidth;
      let main;
      if (!t) {
        main = view.Memo("empty", [key, view.dark, recent.Version(), s.msg, s.busy].join("|"), () => emptyView(s));
      } else {
        const tabs = s.tabs.map(x => [x.uid, +!!x.dirty, +!!x.conflict].join(":")).join(",");
        const pad = { l: opened || atEnd ? 8 : 44, r: !opened && atEnd ? 44 : 8 };
        // La búsqueda ocupa el lugar de la barra de herramientas (mismo alto): el texto no se corre ni se
        // vuelve a montar, así que conserva el desplazamiento.
        const finding = s.find && t.mode === "edit" && t.slot >= 0;
        const chrome = view.Memo("chrome", [key, tabs, s.index, t.mode, t.kind, t.slot, s.busy, s.msg, opened, atEnd, width, view.dark, t.conflict && Object.keys(t.conflict)[0],
          finding ? findEd.Version() + ":" + editors[t.slot].Version() : ""].join("|"),
          () => ui.col({ key: "chrome", w: "full", shrink: false }, [tabStrip(s, pad),
            ui.col({ key: ["tools", t.uid, t.mode, +finding, +!!t.dirty, +!!t.conflict, +!!s.msg].join("-"), w: "full" }, [finding ? findBar(s, t) : toolbar(s, t, width), ...banners(s, t)])]));
        const extra = (t.conflict ? (width < 460 ? 66 : 42) : 0) + (s.msg ? 42 : 0);
        const edit = t.slot >= 0 && t.mode !== "read";
        const content = view.Memo("body", [key, epoch, t.uid, s.peek, t.mode, t.kind, t.slot, t.force, t.wide, p.height, extra, view.dark,
          edit ? editors[t.slot].Version() : "", t.doc ? t.doc.Version() : ""].join("|"),
          () => body(s, t, p.height - 40 - 36 - extra - 8));
        // Clave por archivo y modo: el texto de uno nunca se cruza con el del otro. Los avisos no entran en
        // la clave: que aparezca uno no puede volver a montar el editor mientras se escribe.
        const cut = ["body", t.uid, t.mode, +!!t.force].join("-");
        main = ui.col({ key: "file-view", grow: 1, w: "full", h: "full", minW: 0, fill: "bg-base" }, [chrome,
          ui.col({ key: cut, grow: 1, w: "full", minH: 0 }, [content])]);
      }
      return ui.panelSidebar({ key: "editor-frame", id, width: 220, minWidth: 180, maxWidth: Math.min(480, Math.round(p.width * 0.6)), locked: !t, w: p.width, h: p.height }, [left, main]);
    } });
});
