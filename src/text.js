'use strict';
const STOP = new Set(('a an the and or of to in is are was were be been being for on with as at by from that this it its into not no yes if then than so such can could should would may might do does did have has had will shall i you he she we they them his her our their my your me him us what which who whom when where why how all any each other some more most own same too very just about over under again once here there').split(' '));
function tokenize(text) {
  return (String(text || '').toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g) || []);
}
function contentTokens(text) { return tokenize(text).filter(t => !STOP.has(t) && t.length > 1); }
function termFreq(tokens) { const m = new Map(); for (const t of tokens) m.set(t, (m.get(t) || 0) + 1); return m; }
/** Split text into sentences keeping exact offsets into the original string. */
function splitSentences(text) {
  const out = []; const re = /[^.!?\n]+(?:[.!?]+["')\]]*)?/g; let m;
  while ((m = re.exec(text)) !== null) {
    const raw = m[0]; const trimmed = raw.trim(); if (!trimmed) continue;
    const lead = raw.length - raw.trimStart().length;
    out.push({ text: trimmed, start: m.index + lead, end: m.index + lead + trimmed.length });
  }
  return out;
}
function normalizeForMatch(s) {
  return String(s || '').toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
module.exports = { STOP, tokenize, contentTokens, termFreq, splitSentences, normalizeForMatch, escapeHtml };
