// Reglas puras de texto: sin host, para poder probarlas con node.
const MAX_EDIT = 1024 * 1024;
const MAX_VIEW = 8 * 1024 * 1024;

// El motor no tiene JIT: el ASCII se descuenta con una expresión nativa y solo se recorre el resto.
const byteLength = s => {
  const rest = s.replace(/[\x00-\x7f]+/g, "");
  let n = s.length - rest.length;
  for (let i = 0; i < rest.length; i++) {
    const c = rest.charCodeAt(i);
    n += c < 2048 || (c & 0xf800) === 0xd800 ? 2 : 3;
  }
  return n;
};
const lineOf = (s, index) => {
  let n = 1;
  for (let i = s.indexOf("\n"); i >= 0 && i < index; i = s.indexOf("\n", i + 1)) n++;
  return n;
};
const lf = s => s.replace(/\r\n/g, "\n");

// El campo del host trabaja con LF: CRLF y BOM se guardan aparte para devolverlos al disco.
function decode(raw) {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffd]/.test(raw)) return { ok: false, reason: "binary" };
  const bom = raw.startsWith("\uFEFF");
  const body = bom ? raw.slice(1) : raw;
  const crlf = body.includes("\r\n");
  if (/\r(?!\n)/.test(body) || (crlf && /(^|[^\r])\n/.test(body))) return { ok: false, reason: "mixed" };
  return { ok: true, text: crlf ? lf(body) : body, eol: crlf ? "\r\n" : "\n", bom };
}
const encode = (text, eol, bom) => (bom ? "\uFEFF" : "") + (eol === "\r\n" ? lf(text).replace(/\n/g, "\r\n") : text);

// Any project file opens, .env and keys included: only names invalid on Windows are refused.
const safe = name => !!name && !/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(name) &&
  !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i.test(name);
const allowedPath = p => typeof p === "string" && p.length < 500 && !p.startsWith("/") && !p.includes("\\") &&
  p.split("/").every(x => x && x !== "." && x !== ".." && safe(x));

function findAll(text, query) {
  const out = [];
  if (!query) return out;
  let hay = text.toLowerCase(), needle = query.toLowerCase();
  if (hay.length !== text.length) { hay = text; needle = query; }
  for (let i = hay.indexOf(needle); i >= 0 && out.length < 5000; i = hay.indexOf(needle, i + needle.length)) out.push(i);
  return out;
}

module.exports = { MAX_EDIT, MAX_VIEW, byteLength, lineOf, lf, decode, encode, allowedPath, findAll };
