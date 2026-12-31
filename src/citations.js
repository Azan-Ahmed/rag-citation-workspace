'use strict';
const { normalizeForMatch, contentTokens, splitSentences } = require('./text');
/**
 * Citation verifier — the headline feature.
 * A citation is VERIFIED only if its quoted text really occurs in the source
 * chunk: exact normalized substring match, or (labelled "fuzzy") >=92% of the
 * quote's content tokens appear in order in the chunk. Anything else is
 * flagged unverified with the reason. It never rubber-stamps.
 */
function verifyQuote(quote, sourceText) {
  const q = normalizeForMatch(quote); const s = normalizeForMatch(sourceText);
  if (!q) return { verified: false, method: 'none', score: 0, reason: 'Empty quote' };
  if (s.includes(q)) return { verified: true, method: 'exact-normalized', score: 1, reason: 'Quote found verbatim (after whitespace/case/punctuation normalisation)' };
  const qToks = q.split(' '); const sToks = s.split(' ');
  // ordered subsequence containment
  let matched = 0, pos = 0;
  for (const t of qToks) { const idx = sToks.indexOf(t, pos); if (idx !== -1) { matched++; pos = idx + 1; } }
  const score = qToks.length ? matched / qToks.length : 0;
  if (score >= 0.92 && qToks.length >= 4) return { verified: true, method: 'fuzzy-ordered-tokens', score: round(score), reason: `${matched}/${qToks.length} quote tokens found in order in source` };
  return { verified: false, method: 'not-found', score: round(score), reason: `Quote not found in source (only ${matched}/${qToks.length} tokens matched in order)` };
}
function round(n) { return Math.round(n * 1000) / 1000; }
/**
 * Extractive grounded answer composer (demo mode). It only quotes sentences
 * that exist in retrieved chunks — it cannot invent claims. Each quoted
 * sentence becomes a citation, then every citation is run through the
 * verifier before the answer leaves the server.
 */
function composeExtractiveAnswer(question, hybridResults, { maxCitations = 4 } = {}) {
  const qToks = new Set(contentTokens(question));
  const picked = []; const seenQuotes = new Set();
  for (const result of hybridResults) {
    if (picked.length >= maxCitations) break;
    const sentences = splitSentences(result.chunk.text)
      .map(s => ({ ...s, hits: contentTokens(s.text).filter(t => qToks.has(t)).length }))
      .filter(s => s.hits >= (qToks.size >= 3 ? 2 : 1) && s.text.length >= 25)
      .sort((a, b) => b.hits - a.hits);
    const best = sentences[0];
    if (!best || seenQuotes.has(best.text)) continue;
    seenQuotes.add(best.text);
    picked.push({ chunk: result.chunk, quote: best.text });
  }
  if (!picked.length) {
    return { answer: 'No passage in the indexed documents directly answers this question. Try rephrasing, or upload a document that covers it — this workspace will not invent an answer.', citations: [], grounded: false };
  }
  const citations = picked.map((p, i) => {
    const v = verifyQuote(p.quote, p.chunk.text);
    return {
      n: i + 1, chunkId: p.chunk.id, docId: p.chunk.docId, docName: p.chunk.docName,
      page: p.chunk.page, quote: p.quote, verified: v.verified, verification: v,
    };
  });
  const answer = picked.map((p, i) => `${p.quote} [${i + 1}]`).join(' ');
  return { answer, citations, grounded: citations.every(c => c.verified) };
}
module.exports = { verifyQuote, composeExtractiveAnswer };
