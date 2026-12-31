'use strict';
/**
 * Alternative verification #2: real Postgres, attempted for real.
 *
 * No Docker / system Postgres exists in this environment, so this uses the
 * `embedded-postgres` npm package, which downloads genuine PostgreSQL
 * binaries and runs a real server as a child process. It then:
 *   1. tries CREATE EXTENSION vector  (pgvector) and records the exact error,
 *   2. applies verify/sql/schema.sql (real[] fallback column),
 *   3. inserts the sample chunks with their REAL MiniLM embeddings
 *      (results/chunk-embeddings.json from embeddings-compare.js),
 *   4. runs cosine-similarity nearest-neighbour queries IN SQL
 *      (unnest WITH ORDINALITY array math — no pgvector needed),
 *   5. cross-checks the SQL ranking against the in-JS cosine ranking.
 *
 * Run:  cd verify && npm run embeddings && npm run postgres
 * Writes results/postgres-check.json.
 */
const fs = require('node:fs');
const path = require('node:path');
const { QUERIES, goldChunkIds, loadCorpus } = require('./lib/corpus');
const { cosine } = require('../src/embed');

const PORT = 55432;

async function main() {
  const embPath = path.join(__dirname, 'results', 'chunk-embeddings.json');
  if (!fs.existsSync(embPath)) throw new Error('results/chunk-embeddings.json missing — run `npm run embeddings` first');
  const { model, chunks: embeddedChunks } = JSON.parse(fs.readFileSync(embPath, 'utf8'));
  const { chunks } = loadCorpus();
  if (embeddedChunks.length !== chunks.length) throw new Error('chunk count mismatch between embeddings file and corpus');

  // When run as root, embedded-postgres drops privileges to a `postgres`
  // user before spawning initdb; the npm-installed binaries are 0770
  // root-owned, so that user gets EACCES. Make them world-executable first
  // (observed failure, 2026-12-31; harmless when not root).
  try {
    const { execFileSync } = require('node:child_process');
    execFileSync('chmod', ['-R', 'a+rX', path.join(__dirname, 'node_modules', '@embedded-postgres')]);
    // Repo dirs may be 2770: the dropped-privilege user also needs bare
    // traversal (o+x, no read) through verify/ and node_modules/.
    execFileSync('chmod', ['o+x', __dirname, path.join(__dirname, '..'), path.join(__dirname, 'node_modules')]);
  } catch { /* best effort */ }
  const EmbeddedPostgres = (await import('embedded-postgres')).default;
  // This container's umask is 0007, so the password file embedded-postgres
  // writes to /tmp would be 0660 root-owned and unreadable by the
  // unprivileged postgres user running initdb (silent exit code 1).
  process.umask(0o022);
  const pg = new EmbeddedPostgres({
    onLog: m => process.stdout.write(`[postgres] ${m}`),
    onError: m => process.stderr.write(`[postgres-error] ${m}\n`),
    databaseDir: path.join(__dirname, 'pgdata'),
    user: 'ragverify', password: 'ragverify-local-only', port: PORT, persistent: false,
    // Required when running as root: creates/chowns the data dir for the
    // unprivileged `postgres` user the server process runs as.
    createPostgresUser: true,
    // embedded-postgres hardcodes --lc-messages=en_US.UTF-8; this container
    // only has C/C.utf8/POSIX locales, so initdb fails with
    // `invalid locale name "en_US.UTF-8"`. Later flags win in initdb.
    initdbFlags: ['--lc-messages=C.utf8', '--locale=C.utf8'],
  });
  const report = { ranAt: new Date().toISOString(), embeddingModel: model };
  try {
    const t0 = Date.now();
    await pg.initialise();
    await pg.start();
    report.postgresStartMs = Date.now() - t0;
    await pg.createDatabase('rag_workspace');
    console.log(`Embedded Postgres up on 127.0.0.1:${PORT} in ${report.postgresStartMs} ms`);

    const { Client } = require('pg');
    const client = new Client({ host: '127.0.0.1', port: PORT, user: 'ragverify', password: 'ragverify-local-only', database: 'rag_workspace' });
    await client.connect();
    report.serverVersion = (await client.query('SHOW server_version')).rows[0].server_version;
    console.log('server_version:', report.serverVersion);

    // 1. pgvector attempt — record the blocker exactly.
    try {
      await client.query('CREATE EXTENSION IF NOT EXISTS vector');
      report.pgvector = { available: true };
      console.log('pgvector: CREATE EXTENSION succeeded');
    } catch (e) {
      report.pgvector = { available: false, error: e.message, code: e.code || null };
      console.log('pgvector: NOT available —', e.message);
    }
    const avail = await client.query("SELECT name, default_version FROM pg_available_extensions WHERE name IN ('vector','pg_trgm')");
    report.availableExtensionsChecked = avail.rows;

    // 2. Schema (real[] fallback; pgvector variant documented in the file).
    const schema = fs.readFileSync(path.join(__dirname, 'sql', 'schema.sql'), 'utf8');
    await client.query(schema);
    console.log('Applied sql/schema.sql');

    // 3. Insert chunks with real embeddings.
    const tIns = Date.now();
    for (const c of embeddedChunks) {
      await client.query(
        'INSERT INTO chunks (id, doc_name, page, text, embedding) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING',
        [c.id, c.docName, c.page, c.text, c.embedding]);
    }
    report.insertedChunks = Number((await client.query('SELECT count(*)::int AS n FROM chunks')).rows[0].n);
    report.insertMs = Date.now() - tIns;
    console.log(`Inserted ${report.insertedChunks} chunks with ${embeddedChunks[0].embedding.length}-dim embeddings in ${report.insertMs} ms`);

    // 4+5. Cosine NN in SQL vs in JS, for a subset of queries. Query vectors
    // need the real model; load it only now (sequential, RAM-tight env).
    const { loadEmbedder } = require('./lib/real-embeddings');
    const { embedTexts, loadMs } = await loadEmbedder();
    report.queryEmbedderLoadMs = loadMs;
    const cosineSql = `
      SELECT c.id, c.doc_name, c.page,
             (SELECT sum(a::double precision * b::double precision)
              FROM unnest(c.embedding, $1::real[]) AS t(a, b)) AS cosine
      FROM chunks c ORDER BY cosine DESC LIMIT 3`;
    report.queries = [];
    for (const { q, kind, gold } of QUERIES.slice(0, 6).concat(QUERIES.slice(8, 11))) {
      const { vectors: [qv] } = await embedTexts([q]);
      const tQ = Date.now();
      const { rows } = await client.query(cosineSql, [qv]);
      const sqlMs = Date.now() - tQ;
      const jsRanked = embeddedChunks
        .map(c => ({ id: c.id, score: cosine(qv, c.embedding) }))
        .sort((a, b) => b.score - a.score).slice(0, 3);
      const goldIds = goldChunkIds(chunks, gold);
      const agree = rows.map(r => r.id).join(',') === jsRanked.map(r => r.id).join(',');
      report.queries.push({
        query: q, kind, sqlMs, goldChunkIds: goldIds,
        sqlTop3: rows.map(r => ({ id: r.id, cosine: Math.round(Number(r.cosine) * 1000) / 1000 })),
        jsTop3: jsRanked.map(r => ({ id: r.id, cosine: Math.round(r.score * 1000) / 1000 })),
        sqlMatchesJs: agree,
        goldInSqlTop1: goldIds.includes(rows[0].id),
      });
      console.log(`[${kind}] "${q}" SQL top3=${rows.map(r => `${r.id}:${Number(r.cosine).toFixed(3)}`).join(' ')} (${sqlMs} ms) matchesJS=${agree} goldTop1=${goldIds.includes(rows[0].id)}`);
    }
    report.summary = {
      queries: report.queries.length,
      sqlMatchesJs: report.queries.filter(q => q.sqlMatchesJs).length,
      goldTop1: report.queries.filter(q => q.goldInSqlTop1).length,
    };
    console.log('SUMMARY', JSON.stringify(report.summary));
    await client.end();
  } finally {
    try { await pg.stop(); } catch { /* already stopped */ }
  }
  fs.writeFileSync(path.join(__dirname, 'results', 'postgres-check.json'), JSON.stringify(report, null, 2));
  console.log('Wrote results/postgres-check.json');
}

main().then(() => process.exit(0)).catch(e => { console.error('FAILED:', e); process.exit(1); });
