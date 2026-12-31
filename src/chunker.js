'use strict';
const { splitSentences, tokenize } = require('./text');
/**
 * Sentence-aware chunker. Chunks never cross a page boundary (pages = [{page, text}]).
 * Overlap is achieved by carrying trailing sentences of the previous chunk forward,
 * so overlapped text is always whole sentences and offsets stay exact.
 */
function chunkPages(pages, { chunkSize = 900, overlap = 160 } = {}) {
  if (!(chunkSize >= 100)) throw new Error('chunkSize must be >= 100');
  if (!(overlap >= 0 && overlap < chunkSize)) throw new Error('overlap must be >= 0 and < chunkSize');
  const chunks = []; let globalBase = 0;
  for (const { page, text } of pages) {
    const sentences = splitSentences(text);
    let i = 0;
    while (i < sentences.length) {
      let j = i; let len = 0;
      while (j < sentences.length) {
        const sLen = sentences[j].end - sentences[i].start;
        if (j > i && sLen > chunkSize) break;
        len = sLen; j++;
        if (len >= chunkSize) break;
      }
      // A single sentence longer than chunkSize: hard-split it by characters.
      if (j === i + 1 && sentences[i].end - sentences[i].start > chunkSize) {
        const s = sentences[i];
        for (let p = s.start; p < s.end; p += (chunkSize - overlap)) {
          const end = Math.min(s.end, p + chunkSize);
          chunks.push(mk(text, page, p, end, globalBase));
          if (end === s.end) break;
        }
        i++; continue;
      }
      const start = sentences[i].start, end = sentences[j - 1].end;
      chunks.push(mk(text, page, start, end, globalBase));
      if (j >= sentences.length) break;
      // step back for overlap: keep trailing sentences totalling <= overlap chars
      let k = j;
      while (k - 1 > i && (sentences[j - 1].end - sentences[k - 1].start) <= overlap) k--;
      i = Math.max(k, i + 1);
    }
    globalBase += text.length + 1;
  }
  return chunks;
}
function mk(pageText, page, start, end, globalBase) {
  const text = pageText.slice(start, end);
  return { text, page, startOffset: start, endOffset: end, globalStartOffset: globalBase + start, tokenCount: tokenize(text).length };
}
module.exports = { chunkPages };
