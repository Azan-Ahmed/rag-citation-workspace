'use strict';
/**
 * Alternative verification #1a: real local embeddings vs the app's
 * hashing/TF-IDF fallback, on the app's own sample corpus.
 *
 * For each test query (lexical + paraphrase) both embedders rank all chunks
 * by cosine similarity. We report: gold-chunk rank, top-1 / top-3 correct
 * retrieval, and top-3 agreement between the two rankers.
 *
 * Run:  cd verify && npm install && npm run embeddings
 * Writes results/embeddings-compare.json (+ chunk-embeddings.json, reused
 * by postgres-check.js; gitignored as derived data).
 */
const fs = require('node:fs');
const path = require('node:path');
const { loadCorpus, QUERIES, goldChunkIds } = require('./lib/corpus');
const { loadEmbedder } = require('./lib/real-embeddings');
const { computeIdf, embed: hashEmbed, cosine } = require('../src/embed');

function rankAll(chunks, vectors, queryVector) {
  return chunks
    .map((c, i) => ({ id: c.id, label: c.label, score: cosine(queryVector, vectors[i]) }))
    .sort((a, b) => b.score - a.score);
}
function goldRank(ranked, goldIds) {
  const i = ranked.findIndex(r => goldIds.includes(r.id));
  return i === -1 ? null : i + 1;
}
const r3 = n => Math.round(n * 1000) / 1000;

(async () => {
  const { chunks } = loadCorpus();
  console.log(`Corpus: ${chunks.length} chunks (chunkSize 350/60) from 3 sample docs`);

  // --- hashing/TF-IDF fallback (the app's embedder) ---
  const tHash0 = Date.now();
  const idf = computeIdf(chunks.map(c => c.text));
  const hashVectors = chunks.map(c => hashEmbed(c.text, idf));
  const hashChunkMs = Date.now() - tHash0;

  // --- real model ---
  const { embedTexts, loadMs, modelId, dtype } = await loadEmbedder();
  console.log(`Loaded ${modelId} (${dtype}) in ${loadMs} ms`);
  const { vectors: realVectors, ms: realChunkMs } = await embedTexts(chunks.map(c => c.text));
  console.log(`Embedded ${chunks.length} chunks: real model ${realChunkMs} ms, hashing ${hashChunkMs} ms; dim real=${realVectors[0].length} hashing=${hashVectors[0].length}`);

  const rows = [];
  for (const { q, kind, gold } of QUERIES) {
    const goldIds = goldChunkIds(chunks, gold);
    if (!goldIds.length) throw new Error(`Gold phrase not found in any chunk: "${gold}"`);
    const hashRanked = rankAll(chunks, hashVectors, hashEmbed(q, idf));
    const { vectors: [qv] } = await embedTexts([q]);
    const realRanked = rankAll(chunks, realVectors, qv);
    const top3 = r => r.slice(0, 3).map(x => x.id);
    const inter = top3(hashRanked).filter(id => top3(realRanked).includes(id)).length;
    rows.push({
      query: q, kind, goldChunkIds: goldIds,
      hashing: { goldRank: goldRank(hashRanked, goldIds), top3: hashRanked.slice(0, 3).map(x => ({ id: x.id, score: r3(x.score) })) },
      realModel: { goldRank: goldRank(realRanked, goldIds), top3: realRanked.slice(0, 3).map(x => ({ id: x.id, score: r3(x.score) })) },
      top3Overlap: inter, sameTop1: hashRanked[0].id === realRanked[0].id,
    });
    const row = rows[rows.length - 1];
    console.log(`[${kind}] "${q}"\n  gold=${goldIds.join(',')} hashing rank=${row.hashing.goldRank} (top1 ${row.hashing.top3[0].id} ${row.hashing.top3[0].score}) | MiniLM rank=${row.realModel.goldRank} (top1 ${row.realModel.top3[0].id} ${row.realModel.top3[0].score}) | top3 overlap ${inter}/3`);
  }

  const summarize = (key, subset) => {
    const rs = subset.map(r => r[key].goldRank);
    return {
      queries: rs.length,
      top1: rs.filter(r => r === 1).length,
      top3: rs.filter(r => r !== null && r <= 3).length,
      meanGoldRank: r3(rs.reduce((s, r) => s + (r ?? chunks.length), 0) / rs.length),
      meanReciprocalRank: r3(rs.reduce((s, r) => s + (r ? 1 / r : 0), 0) / rs.length),
    };
  };
  const summary = {
    all: { hashing: summarize('hashing', rows), realModel: summarize('realModel', rows) },
    lexical: { hashing: summarize('hashing', rows.filter(r => r.kind === 'lexical')), realModel: summarize('realModel', rows.filter(r => r.kind === 'lexical')) },
    paraphrase: { hashing: summarize('hashing', rows.filter(r => r.kind === 'paraphrase')), realModel: summarize('realModel', rows.filter(r => r.kind === 'paraphrase')) },
    agreement: {
      sameTop1: rows.filter(r => r.sameTop1).length,
      meanTop3Overlap: r3(rows.reduce((s, r) => s + r.top3Overlap, 0) / rows.length),
    },
  };
  console.log('\nSUMMARY', JSON.stringify(summary, null, 2));

  const resultsDir = path.join(__dirname, 'results');
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(path.join(resultsDir, 'embeddings-compare.json'), JSON.stringify({
    ranAt: new Date().toISOString(), model: modelId, dtype,
    modelLoadMs: loadMs, chunkEmbedMs: { realModel: realChunkMs, hashing: hashChunkMs },
    chunks: chunks.length, chunkConfig: '350/60', dim: realVectors[0].length,
    summary, rows,
  }, null, 2));
  // Reused by postgres-check.js so the model need not load twice in one sitting.
  fs.writeFileSync(path.join(resultsDir, 'chunk-embeddings.json'), JSON.stringify({
    model: modelId, dtype,
    chunks: chunks.map((c, i) => ({ id: c.id, docName: c.docName, page: c.page, text: c.text, embedding: realVectors[i] })),
  }));
  console.log('Wrote results/embeddings-compare.json and results/chunk-embeddings.json');
})().catch(e => { console.error('FAILED:', e); process.exit(1); });
