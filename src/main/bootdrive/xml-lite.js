'use strict';
// Storage drivers: a small non-validating XML parser for the makers' catalogue files
// (Dell, HP, Lenovo). Pure Node, no dependencies.
//
// It is written as a loop with an explicit stack (no recursion), and it refuses any
// <!DOCTYPE, so no entity expansion or external reference can make the parsed view
// differ from the signed file that .NET checks. Size, depth and count limits stop a
// hostile file from using up memory.
//
// Node shape: { name, attrs, children, text }. `children` holds element children only;
// `text` is the element's own text and CDATA, joined, untrimmed. Namespace prefixes are
// kept in names; lookups match the local name.

const LIMITS = {
  chars: 32 * 1024 * 1024,     // input size
  depth: 256,                  // element nesting
  elements: 1000000,           // elements in one document
  attrValue: 64 * 1024,        // one attribute value
};

function xmlError(code, msg) {
  const e = new Error(msg);
  e.code = code;
  return e;
}

// Buffer -> string. UTF-8 BOM, UTF-16LE BOM (FF FE), UTF-16BE BOM (FE FF), else UTF-8.
function decodeText(buf) {
  if (typeof buf === 'string') return buf.charCodeAt(0) === 0xFEFF ? buf.slice(1) : buf;
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) return b.subarray(2, b.length - ((b.length - 2) % 2)).toString('utf16le');
  if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) {
    const n = b.length - 2 - ((b.length - 2) % 2);
    const sw = Buffer.alloc(n);
    for (let i = 0; i < n; i += 2) { sw[i] = b[i + 3]; sw[i + 1] = b[i + 2]; }
    return sw.toString('utf16le');
  }
  if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return b.subarray(3).toString('utf8');
  return b.toString('utf8');
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&([^;&\s]{0,12});?/g, (m, body) => {
    if (!m.endsWith(';')) throw xmlError('EXMLBAD', 'A stray & in the XML.');
    if (Object.prototype.hasOwnProperty.call(NAMED, body)) return NAMED[body];
    let cp = NaN;
    if (/^#x[0-9a-fA-F]{1,6}$/.test(body)) cp = parseInt(body.slice(2), 16);
    else if (/^#[0-9]{1,7}$/.test(body)) cp = parseInt(body.slice(1), 10);
    if (!Number.isFinite(cp)) throw xmlError('EXMLBAD', 'An unknown entity in the XML.');
    const okCp = cp === 0x9 || cp === 0xA || cp === 0xD || (cp >= 0x20 && cp <= 0xD7FF) || (cp >= 0xE000 && cp <= 0xFFFD) || (cp >= 0x10000 && cp <= 0x10FFFF);
    if (!okCp) throw xmlError('EXMLBAD', 'A character reference in the XML is not allowed.');
    return String.fromCodePoint(cp);
  });
}

const NAME_RE = /[^\s/>=<"'!?]+/y;
const ATTR_RE = /\s+([^\s/>=<"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;

function parse(input) {
  const text = decodeText(input);
  if (text.length > LIMITS.chars) throw xmlError('EXMLBIG', 'The XML file is too big.');
  if (/<!DOCTYPE/i.test(text)) throw xmlError('EXMLDTD', 'The XML file has a DOCTYPE, which is not accepted.');
  const len = text.length;
  const stack = [];
  let root = null;
  let count = 0;
  let i = 0;
  const addText = (s) => {
    if (!s) return;
    if (stack.length) stack[stack.length - 1].text += s;
    else if (/\S/.test(s)) throw xmlError('EXMLBAD', 'Text outside the root element.');
  };
  while (i < len) {
    const lt = text.indexOf('<', i);
    if (lt < 0) { addText(decodeEntities(text.slice(i))); break; }
    if (lt > i) addText(decodeEntities(text.slice(i, lt)));
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end < 0) throw xmlError('EXMLBAD', 'A comment in the XML is not closed.');
      i = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      if (end < 0) throw xmlError('EXMLBAD', 'A CDATA section in the XML is not closed.');
      if (!stack.length) throw xmlError('EXMLBAD', 'CDATA outside the root element.');
      stack[stack.length - 1].text += text.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (text.startsWith('<!', lt)) throw xmlError('EXMLBAD', 'An unexpected <! in the XML.');
    if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2);
      if (end < 0) throw xmlError('EXMLBAD', 'A processing instruction in the XML is not closed.');
      i = end + 2;
      continue;
    }
    if (text.startsWith('</', lt)) {
      NAME_RE.lastIndex = lt + 2;
      const m = NAME_RE.exec(text);
      if (!m) throw xmlError('EXMLBAD', 'A bad closing tag in the XML.');
      let j = lt + 2 + m[0].length;
      while (j < len && /\s/.test(text[j])) j++;
      if (text[j] !== '>') throw xmlError('EXMLBAD', 'A bad closing tag in the XML.');
      const top = stack.pop();
      if (!top || top.name !== m[0]) throw xmlError('EXMLBAD', 'Mismatched tags in the XML.');
      i = j + 1;
      continue;
    }
    // Start tag.
    NAME_RE.lastIndex = lt + 1;
    const m = NAME_RE.exec(text);
    if (!m) throw xmlError('EXMLBAD', 'A bad tag in the XML.');
    const node = { name: m[0], attrs: {}, children: [], text: '' };
    let j = lt + 1 + m[0].length;
    for (;;) {
      ATTR_RE.lastIndex = j;
      const a = ATTR_RE.exec(text);
      if (!a) break;
      const raw = a[2] !== undefined ? a[2] : a[3];
      if (raw.length > LIMITS.attrValue) throw xmlError('EXMLBIG', 'An attribute in the XML is too long.');
      if (raw.indexOf('<') >= 0) throw xmlError('EXMLBAD', 'A < inside an attribute in the XML.');
      if (Object.prototype.hasOwnProperty.call(node.attrs, a[1])) throw xmlError('EXMLBAD', 'A repeated attribute in the XML.');
      node.attrs[a[1]] = decodeEntities(raw);
      j = ATTR_RE.lastIndex;
    }
    while (j < len && /\s/.test(text[j])) j++;
    let selfClose = false;
    if (text[j] === '/' && text[j + 1] === '>') { selfClose = true; j += 2; }
    else if (text[j] === '>') j += 1;
    else throw xmlError('EXMLBAD', 'A bad tag in the XML.');
    if (++count > LIMITS.elements) throw xmlError('EXMLBIG', 'The XML file has too many elements.');
    if (stack.length) stack[stack.length - 1].children.push(node);
    else if (root) throw xmlError('EXMLBAD', 'More than one root element in the XML.');
    else root = node;
    if (!selfClose) {
      stack.push(node);
      if (stack.length > LIMITS.depth) throw xmlError('EXMLBIG', 'The XML file is nested too deeply.');
    }
    i = j;
  }
  if (stack.length) throw xmlError('EXMLBAD', 'The XML file ends before its elements are closed.');
  if (!root) throw xmlError('EXMLBAD', 'The XML file has no root element.');
  return root;
}

const localName = (n) => { const s = String(n || ''); const k = s.indexOf(':'); return k >= 0 ? s.slice(k + 1) : s; };

// Direct children, optionally only those with this local name.
function children(node, name) {
  if (!node || !Array.isArray(node.children)) return [];
  if (!name) return node.children.slice();
  return node.children.filter((c) => localName(c.name) === name);
}

// Every element matching a path of local names, e.g. 'SupportedSystems/Brand/Model'.
function findAll(node, p) {
  let cur = node ? [node] : [];
  for (const part of String(p || '').split('/').filter(Boolean)) {
    const next = [];
    for (const n of cur) for (const c of children(n, part)) next.push(c);
    cur = next;
  }
  return cur;
}

const find = (node, p) => findAll(node, p)[0] || null;

// Every element below `node` (any depth) with this local name. Iterative.
function descendants(node, name) {
  const out = [];
  const todo = node ? node.children.slice().reverse() : [];
  while (todo.length) {
    const n = todo.pop();
    if (localName(n.name) === name) out.push(n);
    for (let k = n.children.length - 1; k >= 0; k--) todo.push(n.children[k]);
  }
  return out;
}

function attr(node, k) {
  if (!node || !node.attrs) return undefined;
  if (Object.prototype.hasOwnProperty.call(node.attrs, k)) return node.attrs[k];
  for (const key of Object.keys(node.attrs)) if (localName(key) === k && !key.startsWith('xmlns')) return node.attrs[key];
  return undefined;
}

const textOf = (node) => (node && typeof node.text === 'string' ? node.text.trim() : '');

module.exports = { LIMITS, decodeText, parse, children, find, findAll, descendants, attr, textOf, localName };
