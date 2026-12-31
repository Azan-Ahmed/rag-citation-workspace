'use strict';
const { contentTokens, termFreq } = require('./text');
/**
 * Offline embedding: signed feature hashing of unigrams + bigrams,
 * weighted by sublinear TF x corpus IDF, L2-normalised. Deterministic,
 * no model download, no network. It captures lexical overlap (with bigram
 * phrase signal), NOT true semantic similarity — see README limitations.
 */
const DIM = 384;
function hash(str) { // FNV-1a 32-bit
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
function features(text) {
  const toks = contentTokens(text); const feats = [...toks];
  for (let i = 0; i + 1 < toks.length; i++) feats.push(toks[i] + ' ' + toks[i + 1]);
  return feats;
}
function computeIdf(texts) {
  const df = new Map();
  for (const t of texts) for (const f of new Set(features(t))) df.set(f, (df.get(f) || 0) + 1);
  const N = Math.max(texts.length, 1); const idf = new Map();
  for (const [f, n] of df) idf.set(f, Math.log(1 + (N - n + 0.5) / (n + 0.5)) + 1);
  return idf;
}
function embed(text, idf = new Map()) {
  const vec = new Float64Array(DIM);
  const tf = termFreq(features(text));
  for (const [f, count] of tf) {
    const h = hash(f); const idx = h % DIM; const sign = (h & 0x80000000) ? -1 : 1;
    const weight = (1 + Math.log(count)) * (idf.get(f) ?? 1);
    vec[idx] += sign * weight;
  }
  let norm = 0; for (const v of vec) norm += v * v; norm = Math.sqrt(norm);
  if (norm > 0) for (let i = 0; i < DIM; i++) vec[i] /= norm;
  return Array.from(vec);
}
function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
module.exports = { DIM, hash, features, computeIdf, embed, cosine };
