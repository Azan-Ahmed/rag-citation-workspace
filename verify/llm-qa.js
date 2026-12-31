'use strict';
/**
 * Alternative verification #1b: a real local LLM behind a tiny
 * OpenAI-compatible shim, exercised through the app's own (previously
 * untested) LLM adapter in src/providers.js.
 *
 * Model: onnx-community/Qwen2.5-0.5B-Instruct, q4f16 ONNX (483 MB download; the q4 variant is 786 MB and was abandoned mid-download at ~115 MB in this bandwidth/RAM-constrained environment — see docs/RESEARCH.md),
 * CPU via transformers.js. The shim implements POST /v1/chat/completions
 * with the OpenAI request/response shape, so `llmAnswer()` runs exactly as
 * it would against a hosted provider — only the endpoint is local.
 * Its output is then run through the app's postCheckLlmAnswer +
 * verifyQuote: every quoted phrase must really exist in the cited chunk.
 *
 * Includes one trap question the corpus cannot answer (library fines) to
 * see whether the model hallucinates and whether the verifier catches it.
 *
 * Run AFTER embeddings-compare.js has exited (RAM: one model at a time).
 *   cd verify && npm run llm
 * Writes results/llm-qa.json.
 */
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { loadCorpus } = require('./lib/corpus');
const { hybridSearch } = require('../src/retrieval');
const { llmAnswer, postCheckLlmAnswer } = require('../src/providers');
const { verifyQuote } = require('../src/citations');

const MODEL_ID = 'onnx-community/Qwen2.5-0.5B-Instruct';
const DTYPE = 'q4f16';
const QUESTIONS = [
  'How many books may students borrow and for how long?',
  'What are the four conditions required for deadlock?',
  'What percentage of the final grade is continuous assessment?',
  'What is the fine for returning a library book late?', // trap: not in corpus
];

async function main() {
  const { store, chunks } = loadCorpus();
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = path.join(__dirname, '.cache');
  console.log(`Loading ${MODEL_ID} (${DTYPE}) — first run downloads ~0.4 GB…`);
  const t0 = Date.now();
  const generator = await pipeline('text-generation', MODEL_ID, { dtype: DTYPE });
  const loadMs = Date.now() - t0;
  console.log(`Loaded in ${loadMs} ms`);

  let generationCount = 0;
  const shim = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', async () => {
      try {
        if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: { message: 'not found' } }));
        }
        const { model, messages } = JSON.parse(body);
        const tGen = Date.now();
        const output = await generator(messages, {
          max_new_tokens: 220, do_sample: false, temperature: null, top_p: null, top_k: null,
        });
        const genMs = Date.now() - tGen;
        generationCount++;
        const generated = output[0].generated_text;
        const content = Array.isArray(generated) ? generated[generated.length - 1].content : String(generated);
        console.log(`  [shim] generation ${generationCount}: ${content.length} chars in ${genMs} ms`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: `chatcmpl-local-${generationCount}`, object: 'chat.completion',
          created: Math.floor(Date.now() / 1000), model: model || MODEL_ID,
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: null, completion_tokens: null, total_tokens: null },
          _local: { genMs },
        }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: String(e && e.message || e) } }));
      }
    });
  });
  await new Promise(r => shim.listen(0, '127.0.0.1', r));
  const port = shim.address().port;
  console.log(`OpenAI-compatible shim on http://127.0.0.1:${port}/v1`);

  const envForApp = {
    LLM_API_KEY: 'local-verify-not-a-real-key',
    LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
    LLM_MODEL: MODEL_ID,
  };

  const results = [];
  // Two attempts per question: greedy decoding on CPU ONNX is not perfectly
  // deterministic across runs, and quote-format compliance of a 0.5B model
  // is exactly what is being measured — report both, cherry-pick neither.
  for (const question of QUESTIONS) for (let attempt = 1; attempt <= 2; attempt++) {
    // topK=2 (the app sends 6 to a hosted model): with 4-6 long contexts the
    // 0.5B local model collapses to terse fragments ("Four", "round robin")
    // with no quotes at all — measured in results/llm-qa-baseline-prompt.json.
    // Two contexts is what this model class can actually ground on.
    const { hybrid } = hybridSearch(chunks, question, store.idf, { topK: 2 });
    const contexts = hybrid.map(h => ({ chunk: h.chunk }));
    const tAsk = Date.now();
    const answer = await llmAnswer({ question, contexts, env: envForApp });
    const askMs = Date.now() - tAsk;
    const check = postCheckLlmAnswer(answer, contexts, verifyQuote);
    console.log(`\nQ (attempt ${attempt}): ${question}  (${askMs} ms end-to-end through app adapter)`);
    console.log(`A: ${answer}`);
    console.log(`Verifier: grounded=${check.grounded} citations=${check.citations.length} ` +
      `verified=${check.citations.filter(c => c.verified).length} unverified=${check.citations.filter(c => !c.verified).length} problems=${JSON.stringify(check.problems)}`);
    results.push({
      question, attempt, askMs, answer,
      contexts: contexts.map((c, i) => ({ n: i + 1, chunkId: c.chunk.id, label: c.chunk.label })),
      grounded: check.grounded, problems: check.problems,
      citations: check.citations.map(c => ({
        n: c.n, chunkId: c.chunkId, quote: c.quote, verified: c.verified,
        method: c.verification.method, score: c.verification.score, reason: c.verification.reason,
      })),
    });
  }

  shim.close();
  const totals = {
    questions: QUESTIONS.length, attempts: results.length,
    grounded: results.filter(r => r.grounded).length,
    citationsTotal: results.reduce((s, r) => s + r.citations.length, 0),
    citationsVerified: results.reduce((s, r) => s + r.citations.filter(c => c.verified).length, 0),
    citationsUnverified: results.reduce((s, r) => s + r.citations.filter(c => !c.verified).length, 0),
    problemsTotal: results.reduce((s, r) => s + r.problems.length, 0),
  };
  console.log('\nTOTALS', JSON.stringify(totals));
  fs.mkdirSync(path.join(__dirname, 'results'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'results', 'llm-qa.json'), JSON.stringify({
    ranAt: new Date().toISOString(), model: MODEL_ID, dtype: DTYPE, modelLoadMs: loadMs,
    shim: 'POST /v1/chat/completions (OpenAI shape), greedy decoding, max_new_tokens=220',
    adapter: 'src/providers.js llmAnswer() + postCheckLlmAnswer() + src/citations.js verifyQuote()',
    totals, results,
  }, null, 2));
  console.log('Wrote results/llm-qa.json');
}

main().then(() => process.exit(0)).catch(e => { console.error('FAILED:', e); process.exit(1); });
