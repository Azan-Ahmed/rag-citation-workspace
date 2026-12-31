'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { chunkPages } = require('../src/chunker');
const { bm25Search, rrfFuse, hybridSearch } = require('../src/retrieval');
const { embed, cosine, computeIdf } = require('../src/embed');
const { verifyQuote, composeExtractiveAnswer } = require('../src/citations');

const para = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} discusses topic ${i % 5} in some detail here.`).join(' ');

test('chunking respects size, overlap and exact offsets', () => {
  const chunks = chunkPages([{ page: 1, text: para }], { chunkSize: 300, overlap: 80 });
  assert.ok(chunks.length > 2);
  for (const c of chunks) {
    assert.equal(para.slice(c.startOffset, c.endOffset), c.text);
    assert.ok(c.text.length <= 300, `chunk too long: ${c.text.length}`);
    assert.ok(c.tokenCount > 0);
  }
  // overlap: consecutive chunks share text
  assert.ok(chunks[1].startOffset < chunks[0].endOffset);
});
test('chunking never crosses page boundary and tracks pages', () => {
  const chunks = chunkPages([{ page: 1, text: para }, { page: 2, text: para }], { chunkSize: 300, overlap: 50 });
  assert.ok(chunks.some(c => c.page === 1) && chunks.some(c => c.page === 2));
  for (const c of chunks) assert.equal(para.slice(c.startOffset, c.endOffset), c.text);
});
test('chunking rejects bad config', () => {
  assert.throws(() => chunkPages([{ page: 1, text: para }], { chunkSize: 100, overlap: 100 }));
});
test('BM25 ranks the on-topic chunk first', () => {
  const chunks = [
    { id: 'a', text: 'The library opens at eight and students borrow books from the library desk.' },
    { id: 'b', text: 'Round robin scheduling gives each process a fixed time quantum.' },
    { id: 'c', text: 'Cooking rice requires water, heat and patience.' },
  ];
  const r = bm25Search(chunks, 'library borrow books');
  assert.equal(r[0].chunk.id, 'a');
  assert.ok(r.every(x => x.score > 0));
});
test('RRF rewards agreement between rankers', () => {
  const mk = id => ({ chunk: { id }, score: 1 });
  const fused = rrfFuse([[mk('x'), mk('y'), mk('z')], [mk('y'), mk('x'), mk('w')]]);
  // x: 1/61+1/62, y: 1/62+1/61 -> tie broken stably; both beat single-list z/w
  assert.ok(['x', 'y'].includes(fused[0].chunk.id));
  assert.ok(fused.find(f => f.chunk.id === 'x').score > fused.find(f => f.chunk.id === 'z').score);
  assert.equal(fused.find(f => f.chunk.id === 'y').ranks[0], 2);
});
test('embedding is deterministic and cosine behaves', () => {
  const idf = computeIdf(['library books borrowing', 'process scheduling quantum']);
  const a1 = embed('library books', idf), a2 = embed('library books', idf);
  assert.deepEqual(a1, a2);
  assert.ok(Math.abs(cosine(a1, a1) - 1) < 1e-9);
  assert.ok(cosine(a1, embed('library borrowing books desk', idf)) > cosine(a1, embed('quantum scheduling process', idf)));
});
test('citation verifier: true quote verifies, fabricated quote fails', () => {
  const source = 'Students may borrow up to four books at a time for a period of fourteen days. Renewals are allowed twice.';
  assert.equal(verifyQuote('Students may borrow up to four books at a time for a period of fourteen days.', source).verified, true);
  // whitespace/case differences still verify (normalised)
  assert.equal(verifyQuote('students  may borrow up to four books', source).verified, true);
  const fake = verifyQuote('Students may borrow up to forty books for a period of ninety days.', source);
  assert.equal(fake.verified, false);
  assert.equal(verifyQuote('The library is open twenty four hours every day of the year.', source).verified, false);
  assert.equal(verifyQuote('', source).verified, false);
});
test('extractive answer only quotes real sentences and self-verifies', () => {
  const chunks = [{ id: 'c1', docId: 'd1', docName: 'handbook.pdf', page: 1, text: 'Students may borrow up to four books at a time for a period of fourteen days. The library closes at ten at night.', embedding: embed('borrow books fourteen days library') }];
  const { hybrid } = hybridSearch(chunks, 'how many books can students borrow', computeIdf([chunks[0].text]));
  const ans = composeExtractiveAnswer('how many books can students borrow', hybrid);
  assert.ok(ans.citations.length >= 1);
  assert.ok(ans.citations.every(c => c.verified));
  assert.ok(ans.answer.includes('[1]'));
  assert.ok(chunks[0].text.includes(ans.citations[0].quote));
});
test('unanswerable question gets an honest no-answer, not invention', () => {
  const ans = composeExtractiveAnswer('what is the tuition fee in dollars', []);
  assert.equal(ans.citations.length, 0);
  assert.match(ans.answer, /will not invent/);
});
test('LLM post-check verifies quoted citations and flags fabricated ones', () => {
  const { postCheckLlmAnswer } = require('../src/providers');
  const contexts = [{ chunk: { id: 'c1', docName: 'handbook.pdf', page: 1, text: 'Students may borrow up to four books at a time for a period of fourteen days.' } }];
  const good = postCheckLlmAnswer('"Students may borrow up to four books" [1]', contexts, verifyQuote);
  assert.equal(good.grounded, true);
  assert.equal(good.citations[0].verified, true);
  const fake = postCheckLlmAnswer('"Students may borrow up to forty books" [1] and also [9]', contexts, verifyQuote);
  assert.equal(fake.grounded, false);
  assert.equal(fake.citations[0].verified, false);
  assert.ok(fake.problems.length >= 2);
});
test('LLM post-check catches bare quotes with no citation number', () => {
  const { postCheckLlmAnswer } = require('../src/providers');
  const contexts = [{ chunk: { id: 'c1', docName: 'handbook.pdf', page: 1, text: 'Students may borrow up to four books at a time for a period of fourteen days.' } }];
  // Real behaviour observed from a local 0.5B model: exact quote, no [n].
  const bare = postCheckLlmAnswer('"students may borrow up to four books at a time for a period of fourteen days"', contexts, verifyQuote);
  assert.equal(bare.citations.length, 1);
  assert.equal(bare.citations[0].verified, true);
  assert.equal(bare.citations[0].inferred, true);
  assert.equal(bare.citations[0].n, 1);
  const fabricated = postCheckLlmAnswer('"The library charges a fine of fifty taka per day"', contexts, verifyQuote);
  assert.equal(fabricated.grounded, false);
  assert.equal(fabricated.citations[0].verified, false);
  assert.ok(fabricated.problems.length >= 1);
});
test('LLM post-check handles curly quotes and [n] trapped inside the quote', () => {
  const { postCheckLlmAnswer } = require('../src/providers');
  const contexts = [{ chunk: { id: 'c1', docName: 'handbook.pdf', page: 1, text: 'Students may borrow up to four books at a time for a period of fourteen days.' } }];
  const curly = postCheckLlmAnswer('“Students may borrow up to four books at a time [1]”', contexts, verifyQuote);
  assert.equal(curly.citations.length, 1);
  assert.equal(curly.citations[0].verified, true);
  const trappedFake = postCheckLlmAnswer('“The library charges a fine of fifty taka per day [1]”', contexts, verifyQuote);
  assert.equal(trappedFake.grounded, false);
  assert.equal(trappedFake.citations[0].verified, false);
});
test('LLM post-check flags bare [n] citations with no quoted phrase', () => {
  const { postCheckLlmAnswer } = require('../src/providers');
  const contexts = [{ chunk: { id: 'c1', docName: 'handbook.pdf', page: 1, text: 'Students may borrow up to four books.' } }];
  const r = postCheckLlmAnswer('The library book is returned late by 4 hours. [1]', contexts, verifyQuote);
  assert.equal(r.grounded, false);
  assert.match(r.problems[0], /no quoted phrase/);
});
