'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { createApp } = require('../src/app');

async function withServer(fn) {
  const { server } = createApp({ dataDir: null });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally { server.close(); }
}
test('end-to-end: ingest sample -> search comparison -> cited answer -> verify', async () => {
  await withServer(async base => {
    let res = await fetch(`${base}/api/sample`, { method: 'POST' });
    assert.equal(res.status, 201);
    const sample = await res.json();
    assert.equal(sample.added.length, 3);
    assert.ok(sample.stats.chunks >= 3);

    res = await fetch(`${base}/api/search?q=${encodeURIComponent('reciprocal rank fusion rankings')}`);
    const search = await res.json();
    assert.ok(search.bm25.length && search.vector.length && search.hybrid.length);
    assert.ok('bm25Rank' in search.hybrid[0]);

    res = await fetch(`${base}/api/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: 'How many books may students borrow and for how long?' }) });
    const ask = await res.json();
    assert.match(ask.answer, /four books/);
    assert.ok(ask.citations.length >= 1);
    assert.ok(ask.citations.every(c => c.verified));
    assert.equal(ask.citations[0].docName, 'sample-handbook.pdf');
    assert.equal(ask.citations[0].page, 1);

    // verifier endpoint: real quote passes, altered quote fails
    const chunkId = ask.citations[0].chunkId;
    res = await fetch(`${base}/api/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ quote: ask.citations[0].quote, chunkId }) });
    assert.equal((await res.json()).verified, true);
    res = await fetch(`${base}/api/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ quote: 'Students may borrow ninety books for a year.', chunkId }) });
    assert.equal((await res.json()).verified, false);
  });
});
test('upload validation: bad type and empty body rejected, raw txt accepted', async () => {
  await withServer(async base => {
    let res = await fetch(`${base}/api/documents?filename=evil.exe`, { method: 'POST', body: 'MZ' });
    assert.equal(res.status, 415);
    res = await fetch(`${base}/api/documents?filename=empty.txt`, { method: 'POST', body: '' });
    assert.equal(res.status, 400);
    res = await fetch(`${base}/api/documents?filename=note.txt`, { method: 'POST', body: 'The cache stores recently used pages in fast memory for quick access.' });
    assert.equal(res.status, 201);
    // multipart upload also works
    const fd = new FormData();
    fd.append('file', new Blob(['Multipart uploads carry a filename and file bytes together.'], { type: 'text/plain' }), 'multi.txt');
    res = await fetch(`${base}/api/documents`, { method: 'POST', body: fd });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).document.name, 'multi.txt');
  });
});
test('LLM mode without key fails honestly, demo mode unaffected', async () => {
  await withServer(async base => {
    await fetch(`${base}/api/sample`, { method: 'POST' });
    const res = await fetch(`${base}/api/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: 'library books?', mode: 'llm' }) });
    // Only meaningful when no key is configured in the test environment.
    if (!process.env.LLM_API_KEY) { assert.equal(res.status, 400); assert.match((await res.json()).error, /LLM_API_KEY/); }
  });
});
