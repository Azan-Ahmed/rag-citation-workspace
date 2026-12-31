# RAG Citation Workspace

[![CI](https://github.com/Azan-Ahmed/rag-citation-workspace/actions/workflows/ci.yml/badge.svg)](https://github.com/Azan-Ahmed/rag-citation-workspace/actions/workflows/ci.yml)

**Live demo:** https://rag-citation-workspace.onrender.com _(free tier — first load may take ~50s to wake)_

**Answers you can audit.** A local-first retrieval-augmented generation workspace where every citation is machine-checked against its source before you trust it.

Upload PDFs / text / markdown → sentence-aware chunking → hybrid **BM25 + vector** retrieval fused with **Reciprocal Rank Fusion** → grounded answers with inline citations `[1][2]` → a **citation verifier** that proves each quoted passage really exists in the source chunk, or flags it unverified.

Built by **Tafsirul Ahmed Azan** (RUET CSE) as a portfolio project. **Zero dependencies** — plain Node.js ≥ 20, no `npm install`, no API key, no network needed for the full demo.

![Ask, with receipts: a cited answer, its verified citation, and the exact quoted sentence highlighted in the source chunk](docs/screenshot.png)

## Quickstart (actually run)

```bash
node src/server.js          # or: npm start
# open http://127.0.0.1:4173
```

Then click **Load sample corpus**, ask *"How many books may students borrow and for how long?"*, and click citation `[1]` to see the exact quoted sentence highlighted on page 1 of the sample handbook PDF.

Deploy: `render.yaml` describes a Render free web service (`node src/server.js`, health check `/api/health`, `HOST=0.0.0.0`, `PORT` injected by Render; optional provider keys are `sync: false` and unset by default, so demo mode needs no secrets). The index is in-memory/local, so uploads reset when a free instance sleeps or restarts — reload the labelled sample corpus from the UI.

Run the tests:

```bash
npm test    # 20 tests: chunking, BM25, RRF, embeddings, verifier, LLM post-check, PDF, end-to-end HTTP
```

Regenerate the sample PDF:

```bash
npm run sample-pdf
```

## Why this exists

Most RAG demos ask you to trust the citations. This one doesn't: the headline feature is a **citation verifier**. For every citation, the quoted text is checked against the source chunk (normalised exact-substring match, or a labelled fuzzy ordered-token match at ≥92%). Fabricated or altered quotes are flagged **✗ UNVERIFIED** in the UI and API. Try it yourself in panel 05 — change one word in a real quote and watch it fail.

The demo answer composer is **extractive**: it selects and quotes real sentences from retrieved chunks, so it structurally cannot invent claims. An optional LLM adapter (below) adds generative answers, with the same verifier post-checking its quotes.

## Architecture

```mermaid
flowchart LR
  U[Upload PDF/txt/md<br/>drag-drop or API] --> P[Parse<br/>minimal PDF extractor]
  P --> C[Sentence-aware chunker<br/>size + overlap, page-safe]
  C --> E[Local embedding<br/>hashing + TF-IDF, 384-dim]
  C --> I[(In-memory index<br/>persisted to data/index.json)]
  E --> I
  Q[Question] --> B[BM25 lexical]
  Q --> V[Vector cosine]
  I --> B
  I --> V
  B --> F[RRF fusion k=60]
  V --> F
  F --> A[Extractive answer composer<br/>or optional LLM adapter]
  A --> CV[Citation verifier]
  CV --> UI[Answer + verified citations<br/>click to highlight source]
  P -. SSE progress .-> UI
```

**Stack choice, honestly:** the production-grade version of this would be Next.js + FastAPI + Postgres/pgvector + a job queue. This build deliberately uses **zero-dependency Node.js** (built-in `http`, `node:test`, `node:zlib`) + vanilla HTML/CSS/JS so it runs and tests anywhere with nothing installed. `docker-compose.yml` sketches the production path (Postgres + pgvector + Redis) — it is documented, **not run** in this environment (no Docker available). Ingestion progress uses **Server-Sent Events** rather than WebSocket/polling: progress is one-way server→client, SSE works over plain HTTP with native auto-reconnect, and it needs no dependency.

## How retrieval works

- **Chunking** (`src/chunker.js`): sentence-aware, configurable size/overlap (`CHUNK_SIZE`, `CHUNK_OVERLAP`), never crosses a PDF page boundary, exact character offsets + token counts per chunk. The UI chunk browser shows exactly what retrieval sees.
- **Embeddings** (`src/embed.js`): offline signed feature hashing of unigrams + bigrams, sublinear-TF × corpus-IDF weighted, 384 dimensions, L2-normalised. Deterministic; no model download.
- **BM25** (`src/retrieval.js`): Okapi BM25, k1=1.5, b=0.75, over chunk text.
- **Fusion**: Reciprocal Rank Fusion (Cormack, Clarke & Buettcher, SIGIR 2009), score = Σ 1/(60 + rank). Rank-only, so incompatible BM25/cosine score scales never need calibrating.
- **Comparison view**: the same query in three columns (BM25 / vector / hybrid) with ranks and scores, plus each hybrid hit's rank in both source lists — so you can see fusion actually change the ordering.

## How the citation verifier works

`src/citations.js` — `verifyQuote(quote, sourceText)`:

1. Normalise both sides (case, whitespace, punctuation, smart quotes).
2. **Exact**: quote is a substring of the chunk → `verified`, method `exact-normalized`.
3. **Fuzzy**: ≥92% of the quote's tokens appear in order in the chunk → `verified`, method `fuzzy-ordered-tokens`, with the match count shown.
4. Otherwise → `unverified`, with the reason and token-match score.

Every answer citation is verified server-side before it leaves the API, and `POST /api/verify` exposes the check directly.

## API

| Route | What |
|---|---|
| `POST /api/documents?filename=x.pdf` | Raw-body upload (or multipart `file` field). 5 MB limit, type-validated |
| `POST /api/sample` | Ingest the built-in sample corpus (labelled sample data) |
| `GET /api/documents` · `DELETE /api/documents/:id` | List / remove documents + index stats |
| `GET /api/chunks?docId=` · `GET /api/chunks/:id` | Chunk browser data (page, offsets, tokens) |
| `GET /api/search?q=&topK=` | BM25 / vector / hybrid rankings side by side |
| `POST /api/ask` `{question, mode:"demo"\|"llm"}` | Grounded answer + verified citations |
| `POST /api/verify` `{quote, chunkId}` | Verify a quote against a chunk |
| `GET /api/events` | SSE ingestion progress |
| `GET /api/health` | Index stats |

## Optional providers (real adapters; hosted endpoints untested, local equivalents verified)

Copy `.env.example` to `.env` / export the variables:

- **LLM answers**: `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` (OpenAI-compatible chat completions). The prompt enforces quote-then-cite; `postCheckLlmAnswer` then verifies every quoted phrase and rejects citation numbers that don't reference a retrieved source. Requesting `mode:"llm"` without a key returns a clear 400 — demo mode never needs one.
- **Provider embeddings**: `EMBEDDING_PROVIDER`, `EMBEDDING_API_KEY`, `EMBEDDING_BASE_URL`, `EMBEDDING_MODEL` (OpenAI-compatible `/embeddings` adapter in `src/providers.js`).

Both adapters are implemented against the documented HTTP shapes but remain **untested against a hosted provider** — no key was available during development, and this README won't pretend otherwise. Instead, each was verified against a real local equivalent (next section): the LLM adapter end-to-end against a local Qwen2.5-0.5B-Instruct behind an OpenAI-compatible shim, and the embedding path against a real local MiniLM model. The provider-embedding HTTP adapter itself (`providerEmbed`) is still only shape-checked; what is proven is that real 384-dim neural embeddings drop into this pipeline and measurably beat the fallback.

## Verification (alternative paths, actually run 2026-12-31)

No API key, no Docker and no hosted services were available, so every part
that could not be tested against its real hosted counterpart was tested
against a real local equivalent instead. The harness lives in `verify/`
(own `package.json`; the app itself stays zero-dependency), each script
writes a JSON report to `verify/results/`, and the numbers below are from
those reports. Environment: Node 24, 4 cores, ~8 GB RAM (tight — models run
sequentially, one at a time).

### 1a. Real local embeddings vs hashing/TF-IDF fallback

`verify/embeddings-compare.js` — `Xenova/all-MiniLM-L6-v2`, q8-quantized
ONNX via transformers.js (23 MB download, 384-dim — same dimensionality as
the fallback), vs the app's hashing embedder, on the sample corpus chunked
at 350/60 (14 chunks) with 14 gold-labelled queries (8 lexical, 6 paraphrase
that deliberately avoid the source wording):

| | Top-1 correct | Top-3 correct | MRR |
|---|---|---|---|
| Hashing/TF-IDF (fallback) | 11/14 | 11/14 | 0.827 |
| MiniLM-L6-v2 q8 (real model) | **13/14** | **14/14** | **0.964** |
| — paraphrase subset, hashing | 4/6 | 4/6 | 0.721 |
| — paraphrase subset, MiniLM | **6/6** | **6/6** | **1.000** |

The two rankers agree on top-1 for 10/14 queries (mean top-3 overlap
1.57/3). Hashing's worst misses are exactly the predicted ones: paraphrases
ranked the gold chunk 8th ("What happens to files I leave on a lab
computer?" → "local disks are wiped weekly") and 5th. Timing: model load
31.5 s including the 23 MB download; embedding 14 chunks 143 ms (real) vs
1 ms (hashing). Gap to hosted: MiniLM-L6 is a small 2021-era model;
hosted embedding APIs are stronger and multilingual, but the integration
shape (384-dim float vectors, cosine ranking) is identical.

### 1b. Real local LLM through the app's LLM adapter + citation verifier

`verify/llm-qa.js` — `onnx-community/Qwen2.5-0.5B-Instruct`, q4f16 ONNX
(483 MB download; the q4 variant is 786 MB and its download was abandoned
at ~115 MB in this bandwidth-constrained environment — q4f16 is the same
model, smaller) behind a tiny OpenAI-compatible
`POST /v1/chat/completions` shim. The app's own `llmAnswer()` calls it
exactly as it would a hosted provider; `postCheckLlmAnswer()` +
`verifyQuote()` then check its actual output. 4 questions (incl. one trap
the corpus cannot answer: library late fines) × 2 attempts, greedy
decoding, top-2 contexts (with 4–6 long contexts this 0.5B model collapses
to fragments like "Four" / "round robin" — measured, see
`verify/results/llm-qa-baseline-prompt.json`; the app sends 6 contexts to a
hosted model).

Result: **2/8 attempts grounded with a verified citation, 6/8 flagged**
with explicit problems, 0 unverified quotes passed. The trap question
hallucinated both times ("The library returns a library book late by 30
minutes. [2]") and was flagged both times — a bare `[n]` with no quoted
phrase is not provable, so it is reported as a problem, never trusted.
Generation took 3.3–7.5 s per answer on CPU; cached model load 3.2 s
(first load 522 s, almost all of it the 483 MB download at ~1 MB/s).

This exercise also found and fixed three real post-check gaps, now covered
by unit tests: bare quotes with no `[n]` (the model quoted exactly but
omitted the number), curly quotes bypassing the straight-quote regex, and
`[n]` trapped inside the closing quote. A worked example was added to the
adapter prompt after measuring that without it the model produced no
quotes/citations at all (0/4 grounded, baseline report). Honest caveat:
the one verified quote was the library opening-hours sentence, not the
borrowing sentence the question asked about — the verifier proves
*provenance* (the quote exists), not *entailment* (it answers the
question). A 0.5B model is far weaker than any hosted LLM; what is proven
is the adapter → shim → verifier pipeline and its failure flagging, not
hosted answer quality.

### 2. Real Postgres (pgvector attempted, blocker documented)

`verify/postgres-check.js` — no Docker/system Postgres exists here, so it
uses `embedded-postgres`, which downloads and runs a genuine PostgreSQL
**18.1** server (up in 8.6 s). `CREATE EXTENSION vector` fails exactly as
expected on a stock build — `extension "vector" is not available`
(SQLSTATE 0A000; hint: "The extension must first be installed on the
system where PostgreSQL is running") — pgvector is a C extension that must
be compiled into the server image (the `pgvector/pgvector:pg16` image in
`docker-compose.yml` provides it; that compose path remains unrun). The
fallback actually exercised: `verify/sql/schema.sql` applied with a
`real[]` embedding column, the 14 sample chunks inserted with their real
MiniLM embeddings (167 ms), and cosine nearest-neighbour computed **in
SQL** via two-array `unnest(embedding, $query)` dot-product math in double precision
(single-precision `real*real` underflows — also measured). SQL ranking
matched the in-JS cosine ranking on **9/9 queries** (1–62 ms each), gold
chunk top-1 on 8/9. Environment gotchas hit and fixed in the script:
root-run privilege drop vs 0770 binaries/dirs, hardcoded `en_US.UTF-8`
locale missing from the container, and a 0007 umask making the password
file unreadable by the postgres user.

### 3. PDF extractor vs independent producers

`verify/pdf-crosscheck.js` — known-sentence 2-page PDFs from two real
tools, checked phrase-by-phrase against `src/pdf.js`:

| Producer | Result |
|---|---|
| fpdf2 2.9.0 (Python, core Helvetica) | **2/2 pages, 5/5 phrases exact** |
| LibreOffice headless (HTML → PDF, subsetted CID fonts) | 1 page detected, **0/5 phrases** — extracted text is glyph codes, as the documented no-ToUnicode limitation predicts |

### What remains unverified

- Hosted LLM / embedding APIs with a real key (adapter shapes + local
  equivalents proven; provider-specific quirks, rate limits, billing not).
- pgvector itself (`vector(384)` column, HNSW index, `<=>` operator) —
  needs the pgvector Docker image or a compiled extension.
- Complex real-world PDFs (CID/ToUnicode) — proven to fail, fix is the
  pdf.js roadmap item.
- Answer *relevance/entailment* — verifier proves quote provenance only.

## Honest limitations

- **Embedding quality**: hashing/TF-IDF captures lexical overlap (plus bigram phrase signal), not true semantics. "Car" won't match "automobile". That's exactly why BM25 runs alongside it, and why the provider adapter exists.
- **PDF parser scope**: a hand-written minimal extractor (`src/pdf.js`) for uncompressed + FlateDecode streams, `Tj`/`TJ` operators, hex strings, page order from the `/Pages` tree. No OCR, no encrypted PDFs, no CID-font/ToUnicode handling, no multi-column layout reconstruction. Measured cross-tool (see Verification): an fpdf2-generated PDF extracts perfectly (5/5 known phrases, 2/2 pages), while a LibreOffice-produced PDF (subsetted CID fonts) extracts as glyph-code garbage (0/5 phrases) — that failure is real and documented, not hypothetical. It produces **no bounding boxes**, so citations highlight page + exact extracted text — never a fake bbox.
- **Demo answers are extractive**: verbatim quoted sentences, not fluent synthesis. That's a feature for trust, a limitation for readability.
- **Scale**: in-memory index + JSON persistence suits a personal corpus (thousands of chunks), not millions. The compose file shows the pgvector path.
- Sample corpus content is **fictional sample data**, labelled as such in the UI and files.

## Roadmap

- [ ] Short demo GIF (real screenshot added: `docs/screenshot.png`)
- [ ] pgvector-backed store behind the same API (schema + SQL cosine verified on real Postgres; pgvector extension itself still needs a pgvector-enabled image — see Verification)
- [ ] Cross-encoder reranking stage after RRF, with an eval set
- [ ] pdf.js extraction option for complex PDFs, keeping the zero-dep path as default
- [ ] Answer-quality eval harness (citation precision/recall on a labelled set)
- [ ] Per-document chunking config in the UI

## Project layout

```
src/        chunker, embed, retrieval (BM25/RRF), citations (verifier), pdf, store, providers, app, server
public/     vanilla UI (accessible, responsive, XSS-safe rendering)
samples/    fictional sample corpus (2 notes + generated sample PDF)
scripts/    make-sample-pdf.js — generates the sample PDF from scratch
test/       node:test suites (unit + PDF + end-to-end HTTP)
docs/       RESEARCH.md — sources for BM25, RRF, hybrid search, verification notes
verify/     alternative-verification harness (dev-only deps; app stays zero-dep)
```

## License

MIT
