'use strict';
// Low-spec PC: small wording helpers. Pure.

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const round1 = (v) => Math.round(v * 10) / 10;

// 3 -> "three", 14 -> "14".
function word(n) { return Number.isInteger(n) && n >= 0 && n < WORDS.length ? WORDS[n] : String(n); }
function cap(s) { const t = String(s == null ? '' : s); return t ? t[0].toUpperCase() + t.slice(1) : t; }
function plural(n, one, many) { return n === 1 ? one : (many || one + 's'); }
// "a, b and c"
function joinAnd(list) {
  const l = (list || []).filter(Boolean);
  if (l.length <= 1) return l.join('');
  return l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1];
}
// For a sentence: "a", "a, and b", "a, b, and c".
function listComma(list) {
  const l = (list || []).filter(Boolean);
  if (l.length <= 1) return l.join('');
  return l.slice(0, -1).join(', ') + ', and ' + l[l.length - 1];
}
// 5400 -> "5,400"
function thousands(n) { return isNum(n) ? Math.round(n).toLocaleString('en-GB') : ''; }
// 3.2 -> "3.2", 4 -> "4"
function trim1(n) { return isNum(n) ? String(round1(n)).replace(/\.0$/, '') : ''; }
// Memory, as Windows shows it (1 GB = 1024 MB): "3.9 GB".
function gbText(n) { return isNum(n) ? trim1(n) + ' GB' : ''; }
// Megabytes for a program: "96 MB", "1.2 GB".
function mbText(mb) {
  if (!isNum(mb)) return '';
  return mb >= 1000 ? trim1(mb / 1024) + ' GB' : Math.round(mb) + ' MB';
}
// A drive's size as its maker sells it (1 GB = 1,000,000,000 bytes): "1 TB", "256 GB".
function driveSizeText(bytes) {
  if (!isNum(bytes) || bytes <= 0) return '';
  const gb = bytes / 1e9;
  if (gb >= 950) return trim1(Math.round(gb / 100) / 10) + ' TB';
  // Sold sizes are round numbers; a drive reads a little over or under.
  const sold = [16, 32, 64, 120, 128, 160, 180, 240, 250, 256, 320, 480, 500, 512, 640, 750];
  for (const s of sold) if (Math.abs(gb - s) <= s * 0.03) return s + ' GB';
  return Math.round(gb) + ' GB';
}
// 161 -> "2m 41s"; 43 -> "43s".
function durShort(sec) {
  if (!isNum(sec) || sec < 0) return '';
  const s = Math.round(sec);
  return s >= 60 ? Math.floor(s / 60) + 'm ' + (s % 60) + 's' : s + 's';
}
// 161 -> "2 min 41 s"; 43 -> "43 s".
function durLong(sec) {
  if (!isNum(sec) || sec < 0) return '';
  const s = Math.round(sec);
  return s >= 60 ? Math.floor(s / 60) + ' min ' + (s % 60) + ' s' : s + ' s';
}
// "6 days", "3 hours", "40 minutes" (the largest unit only).
function agoText(ms) {
  if (!isNum(ms) || ms < 0) return '';
  const min = Math.floor(ms / 60000);
  if (min < 1) return 'less than a minute';
  if (min < 60) return min + ' ' + plural(min, 'minute');
  const h = Math.floor(min / 60);
  if (h < 48) return h + ' ' + plural(h, 'hour');
  const d = Math.floor(h / 24);
  return d + ' ' + plural(d, 'day');
}
// 10:42 (24-hour, local time).
function clock(ms) {
  if (!isNum(ms)) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getHours()) + ':' + p(d.getMinutes());
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// 29 Dec 2026 (local time).
function dateText(ms) {
  if (!isNum(ms)) return '';
  const d = new Date(ms);
  return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
}
// One line of plain text from outside (a program's or a PC's name): control
// characters out, spaces closed up, cut to max. Shown with textContent only.
function plain(v, max) {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...s];
  return chars.length > (max || 80) ? chars.slice(0, max || 80).join('').trimEnd() : s;
}

module.exports = { isNum, isObj, round1, word, cap, plural, joinAnd, listComma, thousands, trim1, gbText, mbText, driveSizeText, durShort, durLong, agoText, clock, dateText, plain };
