# Research notes

Sources consulted while building this workspace. Implementation choices in
`src/retrieval.js` trace back to these.

## BM25 (lexical ranking)

Okapi BM25 is a bag-of-words ranking function from the probabilistic relevance
framework (Robertson, Spärck Jones and colleagues; the Okapi system at City
University London). It scores a document by summing, per query term, an IDF
weight times a saturated term-frequency component with document-length
normalisation. Common parameter ranges are k1 ∈ [1.2, 2.0] and b = 0.75;
this project uses k1 = 1.5, b = 0.75. BM25 is the lexical half of the hybrid
retriever: strong on exact terms, IDs and rare words, blind to paraphrase.

- Okapi BM25 overview and formula: https://en.wikipedia.org/wiki/Probabilistic_relevance_model_(BM25)
- Elastic, "What is BM25?": https://www.elastic.co/what-is/bm25

## Reciprocal Rank Fusion (fusion)

Cormack, Clarke & Buettcher, "Reciprocal Rank Fusion outperforms Condorcet
and individual Rank Learning Methods", SIGIR 2009. RRF scores a document as
Σ 1/(k + rank) over the input rankings, with k = 60 fixed during their pilot
investigation. It needs no training data and no score calibration, which is
why it suits fusing BM25 scores (unbounded) with cosine similarities (0–1).
In the paper RRF beat the best individual system and Condorcet Fuse by
roughly 4–5% MAP on their TREC/LETOR setups. Note the paper fused many
rankings, not a lexical+dense pair — hybrid use is an application of the
method, and this project presents it as such.

- Original paper (PDF): https://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf
- Mirror: https://lintool.github.io/robust04-analysis-papers/p758-cormack.pdf

## Hybrid search (why both)

Production hybrid search runs a BM25 keyword query and a vector similarity
query against the same collection and fuses the lists, commonly with RRF,
because raw scores across the two systems aren't comparable. Lexical search
misses paraphrases; dense search can miss exact identifiers — the pair covers
each other's blind spots. This project's local "vector" side is hashing/TF-IDF
rather than a neural embedding model, so its paraphrase ability is limited;
the architecture (two rankers + RRF + comparison view) is the same shape a
pgvector-backed version would use (see `docker-compose.yml`).

- Azure DocumentDB hybrid search guide: https://learn.microsoft.com.mcas.ms/en-us/azure/documentdb/hybrid-search
- Hybrid search for RAG (BM25 + vectors + RRF) walkthrough: https://dev.to/pavan_yn/hybrid-search-for-rag-bm25-vectors-and-reciprocal-rank-fusion-45og

## Citation verification (design note)

No external source: the verifier is this project's own design. Extractive
quoting + normalised substring / ordered-token verification is deliberately
simple and auditable — a citation either demonstrably exists in the source
chunk or it is flagged. It verifies *provenance* (the quote is real), not
*entailment* (the quote fully supports the claim); with extractive answers
the quote is the claim, so provenance is the property that matters.

## Alternative verification (2026-12-31)

Hosted providers, Docker and pgvector were unavailable in the development
environment, so `verify/` exercises real local equivalents. Sources/models:

- **Embeddings**: `Xenova/all-MiniLM-L6-v2` (sentence-transformers
  all-MiniLM-L6-v2, 384-dim) q8 ONNX via `@huggingface/transformers` 3.8.1
  (ONNX Runtime 1.21). Result: 13/14 top-1 vs hashing fallback 11/14;
  paraphrase subset 6/6 (MRR 1.0) vs 4/6 (MRR 0.721).
  https://huggingface.co/Xenova/all-MiniLM-L6-v2
- **LLM**: `onnx-community/Qwen2.5-0.5B-Instruct` q4f16 ONNX (483 MB).
  The q4 file is 786 MB; its download was abandoned at ~115 MB
  (~1 MB/s bandwidth, tight RAM) in favour of q4f16 — same model.
  Served behind an OpenAI-shaped shim and driven through the app's own
  adapter; 2/8 attempts grounded+verified, trap-question hallucination
  flagged 2/2. Findings fed back into `postCheckLlmAnswer` (bare quotes,
  curly quotes, `[n]` inside quotes, bare `[n]` without a quote) and the
  adapter prompt (worked example).
  https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct
- **Postgres**: `embedded-postgres` 18.1.0-beta.16 runs real PostgreSQL
  18.1 binaries. pgvector is not bundled: `CREATE EXTENSION vector` →
  `extension "vector" is not available` (0A000). Cosine NN in SQL array
  math matched JS ranking 9/9. Gotchas: root privilege-drop vs 0770
  files, hardcoded `en_US.UTF-8` locale absent from container (later
  `--lc-messages` flag wins), 0007 umask vs password file, `real*real`
  underflow in the dot product (cast to double precision).
- **PDF**: fpdf2 2.9.0 PDF extracts 5/5 phrases; LibreOffice PDF
  (subsetted CID fonts, no ToUnicode handling in `src/pdf.js`) extracts
  0/5 — confirming the documented limitation empirically.

Full numbers: README "Verification" section; raw reports in
`verify/results/*.json`.
