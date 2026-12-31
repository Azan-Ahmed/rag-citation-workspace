'use strict';
/**
 * Alternative verification #3: PDF extractor cross-tool test.
 *
 * The app's hand-written extractor (src/pdf.js) was developed against the
 * app's own generated sample PDF. Here it is tested against PDFs produced
 * by two independent, real-world tools:
 *   (a) fpdf2 (Python) — installed into a throwaway venv if not present;
 *   (b) LibreOffice headless (soffice --convert-to pdf) if available —
 *       a full office-suite producer with subsetted fonts / ToUnicode maps.
 * For each: generate a 2-page PDF with known sentences, extract with
 * src/pdf.js, and check page count + exact phrase recovery. Failures are
 * reported verbatim, not hidden.
 *
 * Run:  cd verify && npm run pdf
 * Writes results/pdf-crosscheck.json. Generated PDFs are gitignored.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { extractPdfPages } = require('../src/pdf');

const OUT = path.join(__dirname, 'pdf-out');
const SENTENCES = [
  'The verification harness generated this document with an independent tool.',
  'Students may borrow up to four books at a time for fourteen days.',
  'Citation checking proves that a quoted passage exists in its source.',
  'Hybrid retrieval fuses lexical and vector rankings with reciprocal rank fusion.',
];
const PAGE2 = 'Second page sentence: the microprocessor laboratory opens on the third floor.';

function check(label, pdfPath, producer) {
  const buf = fs.readFileSync(pdfPath);
  const entry = { label, producer, bytes: buf.length, header: buf.slice(0, 15).toString('latin1').trim() };
  try {
    const pages = extractPdfPages(buf);
    const all = pages.map(p => p.text).join('\n');
    entry.pages = pages.length;
    entry.extractedChars = all.length;
    entry.phrasesFound = SENTENCES.concat(PAGE2).filter(s => all.includes(s));
    entry.phrasesMissing = SENTENCES.concat(PAGE2).filter(s => !all.includes(s));
    entry.firstPagePreview = (pages[0]?.text || '').slice(0, 300);
    entry.ok = entry.phrasesMissing.length === 0 && pages.length === 2;
  } catch (e) {
    entry.ok = false; entry.error = String(e && e.message || e);
  }
  console.log(`\n[${label}] ${entry.bytes} bytes, header "${entry.header}"`);
  console.log(`  pages=${entry.pages} chars=${entry.extractedChars} phrases ${entry.phrasesFound?.length}/5 ok=${entry.ok}` +
    (entry.error ? ` error=${entry.error}` : '') +
    (entry.phrasesMissing?.length ? `\n  missing: ${JSON.stringify(entry.phrasesMissing)}\n  preview: ${JSON.stringify(entry.firstPagePreview)}` : ''));
  return entry;
}

function tryFpdf2() {
  const venv = path.join(__dirname, '.venv-pdf');
  const py = path.join(venv, 'bin', 'python');
  if (!fs.existsSync(py)) {
    console.log('Creating venv + installing fpdf2 (quick, pure-python)…');
    execFileSync('python3', ['-m', 'venv', venv], { stdio: 'inherit' });
    execFileSync(py, ['-m', 'pip', 'install', '--quiet', 'fpdf2'], { stdio: 'inherit' });
  }
  const version = execFileSync(py, ['-c', 'import fpdf; print(fpdf.__version__)']).toString().trim();
  const script = `
from fpdf import FPDF
pdf = FPDF()
pdf.set_auto_page_break(auto=True, margin=15)
pdf.add_page(); pdf.set_font("helvetica", size=12)
for s in ${JSON.stringify(SENTENCES)}:
    pdf.multi_cell(0, 8, s); pdf.ln(2)
pdf.add_page(); pdf.multi_cell(0, 8, ${JSON.stringify(PAGE2)})
pdf.output(${JSON.stringify(path.join(OUT, 'fpdf2.pdf'))})
`;
  execFileSync(py, ['-c', script], { stdio: 'inherit' });
  return check('fpdf2', path.join(OUT, 'fpdf2.pdf'), `fpdf2 ${version} (Python, core Helvetica font)`);
}

function tryLibreOffice() {
  let version;
  try { version = execFileSync('soffice', ['--version']).toString().trim(); }
  catch { return { label: 'libreoffice', ok: false, error: 'soffice not found on PATH' }; }
  const html = `<html><body><h1>Cross-tool PDF check</h1>` +
    SENTENCES.map(s => `<p>${s}</p>`).join('') +
    `<div style="page-break-before: always"></div><p>${PAGE2}</p></body></html>`;
  const htmlPath = path.join(OUT, 'libreoffice.html');
  fs.writeFileSync(htmlPath, html);
  execFileSync('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', OUT, htmlPath],
    { stdio: 'pipe', timeout: 120000 });
  return check('libreoffice', path.join(OUT, 'libreoffice.pdf'), `${version} (headless HTML -> PDF)`);
}

fs.mkdirSync(OUT, { recursive: true });
const results = [];
for (const [label, fn] of [['fpdf2', tryFpdf2], ['libreoffice', tryLibreOffice]]) {
  try { results.push(fn()); }
  catch (e) { console.log(`[${label}] generation FAILED: ${e.message}`); results.push({ label, ok: false, error: String(e.message || e) }); }
}
fs.writeFileSync(path.join(__dirname, 'results', 'pdf-crosscheck.json'),
  JSON.stringify({ ranAt: new Date().toISOString(), extractor: 'src/pdf.js extractPdfPages()', results }, null, 2));
console.log('\nWrote results/pdf-crosscheck.json');
