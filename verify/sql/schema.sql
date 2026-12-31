-- Production-path schema for the RAG Citation Workspace (Postgres + pgvector).
-- Exercised by verify/postgres-check.js against a real embedded Postgres.
-- The `vector(384)` column + HNSW index require the pgvector extension;
-- where pgvector is unavailable the harness falls back to `real[]` storage
-- with cosine similarity computed in SQL array math (see postgres-check.js),
-- and reports the pgvector blocker verbatim.

CREATE TABLE IF NOT EXISTS documents (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL,
  sample      BOOLEAN NOT NULL DEFAULT FALSE,
  pages       INTEGER NOT NULL DEFAULT 1,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Preferred (pgvector) variant:
--   CREATE EXTENSION IF NOT EXISTS vector;
--   embedding vector(384) NOT NULL
--   CREATE INDEX chunks_embedding_hnsw ON chunks
--     USING hnsw (embedding vector_cosine_ops);
--   -- nearest neighbours: ORDER BY embedding <=> $1::vector LIMIT $2
--
-- Fallback variant actually created by the harness when pgvector is absent:
CREATE TABLE IF NOT EXISTS chunks (
  id          TEXT PRIMARY KEY,
  doc_name    TEXT NOT NULL,
  page        INTEGER NOT NULL,
  text        TEXT NOT NULL,
  embedding   REAL[] NOT NULL,          -- 384-dim, L2-normalised (MiniLM)
  token_count INTEGER
);
