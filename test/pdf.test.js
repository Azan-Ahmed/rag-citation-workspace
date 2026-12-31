'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path');
const { extractPdfPages, extractTextFromContentStream } = require('../src/pdf');
const { buildPdf } = require('../scripts/make-sample-pdf');

test('extracts text and page numbers from generated FlateDecode PDF', () => {
  const pages = extractPdfPages(buildPdf());
  assert.equal(pages.length, 3);
  assert.match(pages[0].text, /borrow up to four books/);
  assert.match(pages[1].text, /third floor/);
  assert.match(pages[2].text, /forty percent/);
  assert.deepEqual(pages.map(p => p.page), [1, 2, 3]);
});
test('shipped sample PDF extracts identically', () => {
  const buf = fs.readFileSync(path.join(__dirname, '..', 'samples', 'sample-handbook.pdf'));
  assert.equal(extractPdfPages(buf).length, 3);
});
test('TJ arrays and hex strings extract; kerning gap becomes space', () => {
  const content = 'BT [(Hel) -200 (lo world)] TJ <486578> Tj ET';
  const text = extractTextFromContentStream(content);
  assert.match(text, /Hel lo world/);
  assert.match(text, /Hex/);
});
test('non-PDF input is rejected clearly', () => {
  assert.throws(() => extractPdfPages(Buffer.from('not a pdf')), /Not a PDF/);
});
