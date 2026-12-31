'use strict';
const { contentTokens, termFreq } = require('./text');
const { embed, cosine } = require('./embed');
/** Okapi BM25 (k1=1.5, b=0.75) over chunks. Returns [{chunk, score}] desc, score>0 only. */
function bm25Search(chunks, query, { k1 = 1.5, b = 0.75 } = {}) {
  const qTerms = [...new Set(contentTokens(query))];
  if (!qTerms.length || !chunks.length) return [];
  const docs = chunks.map(c => { const toks = contentTokens(c.text); return { chunk: c, tf: termFreq(toks), len: toks.length }; });
  const avgdl = docs.reduce((s, d) => s + d.len, 0) / docs.length || 1;
  const df = new Map();
  for (const d of docs) for (const t of qTerms) if (d.tf.has(t)) df.set(t, (df.get(t) || 0) + 1);
  const N = docs.length; const out = [];
  for (const d of docs) {
    let score = 0;
    for (const t of qTerms) {
      const f = d.tf.get(t) || 0; if (!f) continue;
      const n = df.get(t) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * (d.len / avgdl)));
    }
    if (score > 0) out.push({ chunk: d.chunk, score });
  }
  return out.sort((x, y) => y.score - x.score);
}
function vectorSearch(chunks, query, idf) {
  const qv = embed(query, idf);
  return chunks.map(c => ({ chunk: c, score: cosine(qv, c.embedding) }))
    .filter(r => r.score > 0.01).sort((x, y) => y.score - x.score);
}
/** Reciprocal Rank Fusion (Cormack, Clarke & Buettcher, SIGIR 2009), k=60. */
function rrfFuse(rankedLists, { k = 60 } = {}) {
  const acc = new Map();
  rankedLists.forEach((list, listIdx) => {
    list.forEach((item, i) => {
      const id = item.chunk.id; const rank = i + 1;
      if (!acc.has(id)) acc.set(id, { chunk: item.chunk, score: 0, ranks: {} });
      const e = acc.get(id); e.score += 1 / (k + rank); e.ranks[listIdx] = rank;
    });
  });
  return [...acc.values()].sort((x, y) => y.score - x.score);
}
function hybridSearch(chunks, query, idf, { topK = 8, candidateK = 50 } = {}) {
  const bm25 = bm25Search(chunks, query).slice(0, candidateK);
  const vector = vectorSearch(chunks, query, idf).slice(0, candidateK);
  const hybrid = rrfFuse([bm25, vector]).slice(0, topK)
    .map(h => ({ ...h, bm25Rank: h.ranks[0] ?? null, vectorRank: h.ranks[1] ?? null }));
  const withRank = list => list.slice(0, topK).map((r, i) => ({ ...r, rank: i + 1 }));
  return { bm25: withRank(bm25), vector: withRank(vector), hybrid: hybrid.map((r, i) => ({ ...r, rank: i + 1 })) };
}
module.exports = { bm25Search, vectorSearch, rrfFuse, hybridSearch };
