'use strict';
const zlib = require('node:zlib');
/**
 * Minimal PDF text extractor (zero deps). Scope, honestly:
 *  - uncompressed and FlateDecode content streams
 *  - Tj / TJ / ' / " text-showing operators, Td/TD/T* line breaks, hex strings
 *  - page order from the /Pages Kids tree when present, else stream order
 * Out of scope: OCR, encrypted PDFs, Type3/CID fonts with custom encodings,
 * ToUnicode CMaps, multi-column layout reconstruction. Complex real-world
 * PDFs will degrade; simple/generated PDFs extract cleanly. No bounding
 * boxes are produced, so the UI highlights page + quoted text, never fake bbox.
 */
function decodePdfString(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') { out += c; continue; }
    const n = s[++i];
    if (n === 'n') out += '\n'; else if (n === 'r') out += '\r'; else if (n === 't') out += '\t';
    else if (n === 'b') out += '\b'; else if (n === 'f') out += '\f';
    else if (n === '(' || n === ')' || n === '\\') out += n;
    else if (n >= '0' && n <= '7') { let oct = n; for (let j = 0; j < 2 && s[i + 1] >= '0' && s[i + 1] <= '7'; j++) oct += s[++i]; out += String.fromCharCode(parseInt(oct, 8)); }
    else if (n === '\n' || n === '\r') { if (n === '\r' && s[i + 1] === '\n') i++; }
    else if (n !== undefined) out += n;
  }
  return out;
}
function decodeHexString(hex) {
  const clean = hex.replace(/\s+/g, ''); let out = '';
  for (let i = 0; i + 1 < clean.length; i += 2) out += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16));
  return out;
}
function extractTextFromContentStream(content) {
  let out = ''; let i = 0;
  const push = t => { out += t; };
  while (i < content.length) {
    const c = content[i];
    if (c === '(') { // literal string, find matching close paren
      let depth = 1, j = i + 1, raw = '';
      while (j < content.length && depth > 0) {
        const ch = content[j];
        if (ch === '\\') { raw += ch + (content[j + 1] || ''); j += 2; continue; }
        if (ch === '(') depth++; else if (ch === ')') { depth--; if (!depth) break; }
        raw += ch; j++;
      }
      const rest = content.slice(j + 1, j + 12);
      if (/^\s*(Tj|'|")/.test(rest)) push(decodePdfString(raw));
      i = j + 1; continue;
    }
    if (c === '<' && content[i + 1] !== '<') {
      const end = content.indexOf('>', i); if (end === -1) break;
      const rest = content.slice(end + 1, end + 12);
      if (/^\s*(Tj|'|")/.test(rest)) push(decodeHexString(content.slice(i + 1, end)));
      i = end + 1; continue;
    }
    if (c === '[') { // TJ array: strings + kerning numbers; big negative kern => space
      let depth = 1, j = i + 1;
      while (j < content.length && depth > 0) { if (content[j] === '[') depth++; else if (content[j] === ']') depth--; j++; }
      const arr = content.slice(i, j);
      if (/^\s*TJ/.test(content.slice(j, j + 8))) {
        const tokenRe = /\((?:\\.|[^()\\])*\)|<([0-9a-fA-F\s]+)>|(-?\d+(?:\.\d+)?)/g; let m;
        while ((m = tokenRe.exec(arr)) !== null) {
          if (m[0].startsWith('(')) push(decodePdfString(m[0].slice(1, -1)));
          else if (m[1] !== undefined) push(decodeHexString(m[1]));
          else if (m[2] !== undefined && parseFloat(m[2]) < -120) push(' ');
        }
      }
      i = j; continue;
    }
    // operators of interest outside strings
    const op = content.slice(i, i + 4);
    if (/^(T\*|Td|TD)\b/.test(op)) { if (!out.endsWith('\n')) push('\n'); i += op.match(/^(T\*|Td|TD)/)[0].length; continue; }
    if (/^ET\b/.test(op)) { if (out && !out.endsWith('\n')) push('\n'); i += 2; continue; }
    i++;
  }
  const cleaned = out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  // Re-join visually wrapped lines: a line not ending in sentence punctuation
  // followed by a lowercase continuation is one sentence split by layout.
  const lines = cleaned.split('\n'); const joined = [];
  for (const line of lines) {
    const prev = joined[joined.length - 1];
    if (prev && !/[.!?:;]$/.test(prev.trim()) && (/^[a-z]/.test(line.trim()) || /\b(and|or|the|of|to|for|with)$/i.test(prev.trim()))) joined[joined.length - 1] = prev.trimEnd() + ' ' + line.trim();
    else joined.push(line);
  }
  return joined.join('\n');
}
function parseObjects(buf) {
  const latin = buf.toString('latin1'); const objects = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b([\s\S]*?)endobj/g; let m;
  while ((m = re.exec(latin)) !== null) objects.set(Number(m[1]), m[3]);
  return { latin, objects };
}
function streamData(buf, objBody) {
  const latin = buf.toString('latin1');
  const idx = latin.indexOf(objBody); if (idx === -1) return null;
  const sIdx = latin.indexOf('stream', idx); if (sIdx === -1) return null;
  let start = sIdx + 6;
  if (latin[start] === '\r' && latin[start + 1] === '\n') start += 2; else if (latin[start] === '\n') start += 1;
  const eIdx = latin.indexOf('endstream', start); if (eIdx === -1) return null;
  let end = eIdx; if (latin[end - 1] === '\n') end--; if (latin[end - 1] === '\r') end--;
  const raw = buf.subarray(start, end);
  if (/FlateDecode/.test(objBody.slice(0, objBody.indexOf('stream')))) {
    try { return zlib.inflateSync(raw).toString('latin1'); } catch { return null; }
  }
  return raw.toString('latin1');
}
/** Returns [{page: 1-based, text}] */
function extractPdfPages(buf) {
  if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('Not a PDF file (missing %PDF- header)');
  const { objects } = parseObjects(buf);
  // page order via /Type /Pages Kids
  let pageObjNums = [];
  for (const [, body] of objects) {
    if (/\/Type\s*\/Pages\b/.test(body)) {
      const kids = body.match(/\/Kids\s*\[([^\]]*)\]/);
      if (kids) pageObjNums = [...kids[1].matchAll(/(\d+)\s+\d+\s+R/g)].map(x => Number(x[1]));
    }
  }
  if (!pageObjNums.length) {
    for (const [num, body] of objects) if (/\/Type\s*\/Page\b(?!s)/.test(body)) pageObjNums.push(num);
    pageObjNums.sort((a, b) => a - b);
  }
  const pages = [];
  for (const num of pageObjNums) {
    const body = objects.get(num) || '';
    const contents = body.match(/\/Contents\s+(\d+)\s+\d+\s+R/) || body.match(/\/Contents\s*\[([^\]]*)\]/);
    let text = '';
    if (contents) {
      const refs = contents[1] && /^\d+$/.test(contents[1].trim()) ? [Number(contents[1])]
        : [...(contents[1] || '').matchAll(/(\d+)\s+\d+\s+R/g)].map(x => Number(x[1]));
      for (const ref of refs) {
        const cBody = objects.get(ref); if (!cBody) continue;
        const data = streamData(buf, cBody);
        if (data) text += (text ? '\n' : '') + extractTextFromContentStream(data);
      }
    }
    pages.push({ page: pages.length + 1, text: text.trim() });
  }
  if (!pages.length || pages.every(p => !p.text)) {
    // Fallback: every decodable stream that looks like a content stream
    const fallback = [];
    for (const [, body] of objects) {
      if (!body.includes('stream')) continue;
      const data = streamData(buf, body);
      if (data && /\b(BT|Tj|TJ)\b/.test(data)) {
        const t = extractTextFromContentStream(data);
        if (t) fallback.push({ page: fallback.length + 1, text: t });
      }
    }
    if (fallback.length) return fallback;
    throw new Error('No extractable text found in PDF (scanned/encrypted/complex PDFs are out of scope — no OCR)');
  }
  return pages;
}
module.exports = { extractPdfPages, extractTextFromContentStream, decodePdfString };
