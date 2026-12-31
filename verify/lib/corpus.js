'use strict';
/**
 * Shared corpus for the verification harness: the app's own sample corpus,
 * ingested through the app's own Store/chunker/PDF extractor, but with a
 * smaller chunk size (350/60 instead of the app default 900/160) so the
 * 3-document sample yields enough chunks for ranking comparison to mean
 * something. Same code paths, different config knob.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Store } = require('../../src/store');

const APP_ROOT = path.join(__dirname, '..', '..');

function loadCorpus() {
  const store = new Store({ chunkSize: 350, overlap: 60 });
  for (const f of ['cse-study-notes.md', 'retrieval-notes.txt', 'sample-handbook.pdf']) {
    store.ingest({ name: f, buffer: fs.readFileSync(path.join(APP_ROOT, 'samples', f)), sample: true });
  }
  // Stable human-readable ids for reports (app ids are random UUIDs).
  const chunks = store.chunks.map((c, i) => ({ ...c, id: `c${i}`, label: `${c.docName} p.${c.page} #${c.index}` }));
  return { store, chunks };
}

/**
 * Test queries. `gold` is a phrase that occurs in exactly the chunk(s) that
 * answer the query; a retrieval counts as correct if a gold chunk is ranked.
 * `kind: 'paraphrase'` queries deliberately avoid the source wording — the
 * case where hashing/TF-IDF is expected to struggle and a real semantic
 * embedding model should not.
 */
const QUERIES = [
  { q: 'How many books may students borrow and for how long?', kind: 'lexical', gold: 'borrow up to four books' },
  { q: 'What time does the library open and close?', kind: 'lexical', gold: 'opens at eight in the morning' },
  { q: 'What are the four conditions required for deadlock?', kind: 'lexical', gold: 'Deadlock requires four conditions' },
  { q: 'How does a binary search tree keep keys sorted?', kind: 'lexical', gold: 'binary search tree keeps keys in sorted order' },
  { q: 'Why does BM25 saturate term frequency?', kind: 'lexical', gold: 'saturates term frequency' },
  { q: 'What percentage of the grade is continuous assessment?', kind: 'lexical', gold: 'forty percent of the final grade' },
  { q: 'Where are the computing labs located?', kind: 'lexical', gold: 'located on the third floor' },
  { q: 'How much memory can the 8086 address?', kind: 'lexical', gold: 'address one megabyte of memory' },
  { q: 'Can I take books home from the library, and when must I return them?', kind: 'paraphrase', gold: 'borrow up to four books' },
  { q: 'What happens to files I leave on a lab computer?', kind: 'paraphrase', gold: 'local disks are wiped weekly' },
  { q: 'How are marks split between coursework and the final exam?', kind: 'paraphrase', gold: 'forty percent of the final grade' },
  { q: 'What must I bring to every microprocessor lab session?', kind: 'paraphrase', gold: 'signed lab report to every session' },
  { q: 'How does the CPU form a physical memory address from segment and offset?', kind: 'paraphrase', gold: 'shifting the segment register left by four bits' },
  { q: 'Why combine keyword search with vector search instead of using one?', kind: 'paraphrase', gold: 'fuses the two ranked lists' },
];

function goldChunkIds(chunks, goldPhrase) {
  return chunks.filter(c => c.text.toLowerCase().includes(goldPhrase.toLowerCase())).map(c => c.id);
}

module.exports = { loadCorpus, QUERIES, goldChunkIds, APP_ROOT };
