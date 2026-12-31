'use strict';
/**
 * Optional provider adapters (OpenAI-compatible). Implemented against the
 * documented HTTP shapes. Still untested against a hosted provider (no API
 * key), but llmAnswer + postCheckLlmAnswer ARE tested end-to-end against a
 * real local LLM (Qwen2.5-0.5B-Instruct) behind an OpenAI-compatible shim —
 * see verify/llm-qa.js and the README Verification section. The demo path
 * never depends on them. Keys come only from env, never from clients.
 */
async function llmAnswer({ question, contexts, env = process.env, fetchFn = fetch }) {
  const key = env.LLM_API_KEY;
  if (!key) { const e = new Error('LLM mode requested but LLM_API_KEY is not set. Demo (extractive) mode needs no key.'); e.status = 400; throw e; }
  const base = (env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const numbered = contexts.map((c, i) => `[${i + 1}] (${c.chunk.docName}, p.${c.chunk.page}) ${c.chunk.text}`).join('\n\n');
  const res = await fetchFn(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: env.LLM_MODEL || 'gpt-4o-mini', temperature: 0,
      messages: [
        { role: 'system', content: 'Answer ONLY from the numbered sources. Quote the exact supporting phrase in double quotes and put its citation number right after. Copy quotes word for word. If the sources do not answer, reply exactly: The sources do not answer this question.' },
        // Worked example first: measured with a local 0.5B model
        // (verify/llm-qa.js) — without it, small models answer in bare
        // fragments with no quotes/citations for the verifier to check.
        { role: 'user', content: `Example:\nSources:\n[1] (museum.txt, p.1) The museum opens at nine in the morning and closes at five.\n\nQuestion: When does the museum open?\nAnswer: "The museum opens at nine in the morning" [1]\n\nNow the real task:\nSources:\n${numbered}\n\nQuestion: ${question}\nAnswer:` },
      ],
    }),
  });
  if (!res.ok) throw new Error(`LLM provider error: HTTP ${res.status}`);
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}
/** Post-check an LLM answer: every [n] must reference a real context, and any
 *  double-quoted phrase must verify against that context's chunk.
 *  Bare quotes with no citation number (observed from a real local 0.5B
 *  model in verify/llm-qa.js — it quoted exactly but omitted [n]) are also
 *  checked: against every context, attributed to the matching source with
 *  `inferred: true`, or flagged unverified if no source contains the quote.
 *  A fabricated quote therefore cannot slip through by dropping its [n]. */
function postCheckLlmAnswer(answer, contexts, verifyQuote) {
  const problems = []; const citations = [];
  // Models emit curly quotes and sometimes trap the [n] inside the quote
  // ("... circular wait [2]") — both observed from the local 0.5B model.
  // Normalise curly quotes so neither form slips past the check.
  const text = String(answer).replace(/[“”]/g, '"');
  const re = /"([^"]{10,})"\s*\[(\d+)\]|"([^"]{10,})"|\[(\d+)\]/g; let m;
  while ((m = re.exec(text)) !== null) {
    if (m[3] !== undefined) { // bare quote, no citation number outside it
      const quote = m[3].replace(/\s*\[\d+\]\s*$/, '');
      let best = null;
      contexts.forEach((ctx, i) => {
        const v = verifyQuote(quote, ctx.chunk.text);
        if (!best || v.score > best.v.score) best = { ctx, n: i + 1, v };
      });
      if (best && best.v.verified) {
        citations.push({ n: best.n, inferred: true, chunkId: best.ctx.chunk.id, docName: best.ctx.chunk.docName, page: best.ctx.chunk.page, quote, verified: true, verification: best.v });
      } else {
        citations.push({ n: null, inferred: false, chunkId: null, docName: '(no matching source)', page: null, quote, verified: false, verification: best ? best.v : { verified: false, method: 'not-found', score: 0, reason: 'No retrieved sources to check against' } });
        problems.push(`Quoted text without a citation was not found in any retrieved source: "${quote.slice(0, 80)}"`);
      }
      continue;
    }
    const n = Number(m[2] || m[4]); const ctx = contexts[n - 1];
    if (!ctx) { problems.push(`Citation [${n}] does not reference any retrieved source`); continue; }
    if (!m[1]) { // bare [n], no quoted phrase: nothing the verifier can prove
      problems.push(`Citation [${n}] has no quoted phrase to verify`);
      continue;
    }
    if (m[1]) {
      const v = verifyQuote(m[1], ctx.chunk.text);
      citations.push({ n, chunkId: ctx.chunk.id, docName: ctx.chunk.docName, page: ctx.chunk.page, quote: m[1], verified: v.verified, verification: v });
      if (!v.verified) problems.push(`Quoted text for [${n}] failed verification: ${v.reason}`);
    }
  }
  return { citations, problems, grounded: problems.length === 0 && citations.length > 0 && citations.every(c => c.verified) };
}
async function providerEmbed(texts, env = process.env, fetchFn = fetch) {
  const key = env.EMBEDDING_API_KEY;
  if (!key) { const e = new Error('EMBEDDING_PROVIDER is not "local" but EMBEDDING_API_KEY is not set'); e.status = 400; throw e; }
  const base = (env.EMBEDDING_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const res = await fetchFn(`${base}/embeddings`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: env.EMBEDDING_MODEL || 'text-embedding-3-small', input: texts }),
  });
  if (!res.ok) throw new Error(`Embedding provider error: HTTP ${res.status}`);
  const data = await res.json();
  return data.data.sort((a, b) => a.index - b.index).map(d => d.embedding);
}
module.exports = { llmAnswer, postCheckLlmAnswer, providerEmbed };
