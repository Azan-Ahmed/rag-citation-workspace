'use strict';
/**
 * Real local embedding model via transformers.js (ONNX Runtime, CPU).
 * Model: Xenova/all-MiniLM-L6-v2, q8-quantized ONNX (~23 MB download),
 * 384-dim — the same dimensionality as the app's hashing fallback, which
 * makes the comparison apples-to-apples. Downloaded once into
 * verify/.cache (gitignored); no API key, no hosted service.
 */
const path = require('node:path');

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
const DTYPE = 'q8';

async function loadEmbedder() {
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = path.join(__dirname, '..', '.cache');
  const t0 = Date.now();
  const extractor = await pipeline('feature-extraction', MODEL_ID, { dtype: DTYPE });
  const loadMs = Date.now() - t0;
  async function embedTexts(texts) {
    const t = Date.now();
    const out = await extractor(texts, { pooling: 'mean', normalize: true });
    const vectors = out.tolist();
    return { vectors, ms: Date.now() - t };
  }
  return { embedTexts, loadMs, modelId: MODEL_ID, dtype: DTYPE };
}

module.exports = { loadEmbedder, MODEL_ID, DTYPE };
