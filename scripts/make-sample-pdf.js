'use strict';
/** Generates a minimal valid multi-page PDF with FlateDecode content streams.
 *  Usage: node scripts/make-sample-pdf.js [outPath] */
const fs = require('node:fs'); const zlib = require('node:zlib');
const PAGES = [
  ['Sample Handbook - Library and Labs (SAMPLE DATA)',
   'This sample handbook is fictional sample data shipped with the workspace so the demo works instantly.',
   'The central library opens at eight in the morning and closes at ten at night during term time.',
   'Students may borrow up to four books at a time for a period of fourteen days.',
   'Renewals are allowed twice unless another reader has reserved the same title.'],
  ['Computing Laboratories (SAMPLE DATA)',
   'The CSE computing laboratories are located on the third floor of the academic building.',
   'Each laboratory workstation provides a Linux environment with compilers for C, C++ and Python.',
   'Students must save project work to their university drive because local disks are wiped weekly.',
   'The microprocessor laboratory requires students to bring their signed lab report to every session.'],
  ['Assessment Notes (SAMPLE DATA)',
   'Continuous assessment contributes forty percent of the final grade in most theory courses.',
   'The final examination contributes the remaining sixty percent of the grade.',
   'A student who misses a class test for medical reasons may apply for a retake within seven days.',
   'Academic dishonesty in a lab report leads to cancellation of marks for that experiment.'],
];
function esc(s) { return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)'); }
function contentStream(lines) {
  let y = 760; let out = 'BT /F1 13 Tf 56 760 Td\n';
  lines.forEach((line, i) => {
    if (i > 0) out += '0 -26 Td\n';
    // wrap long lines at ~88 chars so text stays on the page visually
    const words = line.split(' '); let cur = '';
    const wrapped = [];
    for (const w of words) { if ((cur + ' ' + w).trim().length > 88) { wrapped.push(cur.trim()); cur = w; } else cur += ' ' + w; }
    if (cur.trim()) wrapped.push(cur.trim());
    wrapped.forEach((w, j) => { if (j > 0) out += '0 -18 Td\n'; out += `(${esc(w)}) Tj\n`; });
  });
  return out + 'ET\n';
}
function buildPdf(pages = PAGES) {
  const objects = []; // 1 catalog, 2 pages, 3 font, then page/content pairs
  const pageNums = pages.map((_, i) => 4 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageNums.map(n => `${n} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  pages.forEach((lines, i) => {
    const pageNum = 4 + i * 2, contentNum = pageNum + 1;
    objects[pageNum] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentNum} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`;
    const compressed = zlib.deflateSync(Buffer.from(contentStream(lines), 'latin1'));
    objects[contentNum] = { dict: `<< /Length ${compressed.length} /Filter /FlateDecode >>`, stream: compressed };
  });
  let pdf = Buffer.from('%PDF-1.4\n', 'latin1'); const offsets = [0];
  for (let n = 1; n < objects.length; n++) {
    offsets[n] = pdf.length;
    const obj = objects[n];
    if (typeof obj === 'string') pdf = Buffer.concat([pdf, Buffer.from(`${n} 0 obj\n${obj}\nendobj\n`, 'latin1')]);
    else pdf = Buffer.concat([pdf, Buffer.from(`${n} 0 obj\n${obj.dict}\nstream\n`, 'latin1'), obj.stream, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
  }
  const xrefAt = pdf.length;
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objects.length; n++) xref += String(offsets[n]).padStart(10, '0') + ' 00000 n \n';
  xref += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.concat([pdf, Buffer.from(xref, 'latin1')]);
}
if (require.main === module) {
  const out = process.argv[2] || 'samples/sample-handbook.pdf';
  fs.writeFileSync(out, buildPdf());
  console.log(`Wrote ${out}`);
}
module.exports = { buildPdf, PAGES };
