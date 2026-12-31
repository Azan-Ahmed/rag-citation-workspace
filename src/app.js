'use strict';
const http = require('node:http'); const fs = require('node:fs'); const path = require('node:path');
const { Store } = require('./store');
const { hybridSearch } = require('./retrieval');
const { verifyQuote, composeExtractiveAnswer } = require('./citations');
const { llmAnswer, postCheckLlmAnswer } = require('./providers');

const PUBLIC = path.join(__dirname, '..', 'public');
const SAMPLES = path.join(__dirname, '..', 'samples');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

function createApp(opts = {}) {
  const maxUpload = opts.maxUploadBytes || Number(process.env.MAX_UPLOAD_BYTES || 5 * 1024 * 1024);
  const store = opts.store || new Store({
    dataDir: opts.dataDir !== undefined ? opts.dataDir : path.join(__dirname, '..', 'data'),
    chunkSize: Number(process.env.CHUNK_SIZE || 900), overlap: Number(process.env.CHUNK_OVERLAP || 160),
  });
  const sseClients = new Set();
  const broadcast = event => { const line = `data: ${JSON.stringify(event)}\n\n`; for (const res of sseClients) res.write(line); };

  function sendJson(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  }
  function fail(res, err) { sendJson(res, err.status || 500, { error: err.message || 'Internal error' }); }
  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const parts = []; let size = 0;
      req.on('data', c => { size += c.length; if (size > limit) { const e = new Error(`Upload exceeds ${limit} byte limit`); e.status = 413; reject(e); req.destroy(); } else parts.push(c); });
      req.on('end', () => resolve(Buffer.concat(parts)));
      req.on('error', reject);
    });
  }
  async function readJson(req) {
    const buf = await readBody(req, 64 * 1024);
    try { return JSON.parse(buf.toString('utf8') || '{}'); }
    catch { const e = new Error('Request body must be valid JSON'); e.status = 400; throw e; }
  }
  /** Minimal single-file multipart parser (field name "file"). */
  function parseMultipart(buf, contentType) {
    const m = /boundary=(.+)$/.exec(contentType || ''); if (!m) return null;
    const boundary = Buffer.from('--' + m[1].trim().replace(/^"|"$/g, ''));
    let idx = buf.indexOf(boundary); if (idx === -1) return null;
    while (idx !== -1) {
      const headerEnd = buf.indexOf('\r\n\r\n', idx); if (headerEnd === -1) return null;
      const headers = buf.subarray(idx, headerEnd).toString('latin1');
      const dataStart = headerEnd + 4;
      const next = buf.indexOf(boundary, dataStart); if (next === -1) return null;
      const nameMatch = /filename="([^"]*)"/.exec(headers);
      if (nameMatch && nameMatch[1]) {
        let end = next; if (buf[end - 2] === 13 && buf[end - 1] === 10) end -= 2;
        return { filename: nameMatch[1], data: buf.subarray(dataStart, end) };
      }
      idx = next;
    }
    return null;
  }
  const publicChunk = c => ({ id: c.id, docId: c.docId, docName: c.docName, index: c.index, page: c.page, text: c.text, startOffset: c.startOffset, endOffset: c.endOffset, tokenCount: c.tokenCount });
  const publicResult = r => ({ ...publicChunk(r.chunk), rank: r.rank, score: Math.round(r.score * 10000) / 10000, ...(r.bm25Rank !== undefined ? { bm25Rank: r.bm25Rank, vectorRank: r.vectorRank } : {}) });

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:");
    try {
      if (p === '/api/health') return sendJson(res, 200, { ok: true, ...store.stats() });
      if (p === '/api/events' && req.method === 'GET') {
        // SSE chosen over WebSocket/polling: progress is one-way server->client,
        // works over plain HTTP with zero dependencies, auto-reconnects natively.
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify({ stage: 'connected' })}\n\n`);
        sseClients.add(res); req.on('close', () => sseClients.delete(res)); return;
      }
      if (p === '/api/documents' && req.method === 'GET') return sendJson(res, 200, { documents: store.documents, stats: store.stats() });
      if (p === '/api/documents' && req.method === 'POST') {
        const buf = await readBody(req, maxUpload);
        let filename, data;
        if ((req.headers['content-type'] || '').startsWith('multipart/form-data')) {
          const parsed = parseMultipart(buf, req.headers['content-type']);
          if (!parsed) { const e = new Error('No file part found in multipart body'); e.status = 400; throw e; }
          filename = parsed.filename; data = parsed.data;
        } else {
          filename = url.searchParams.get('filename') || req.headers['x-filename'];
          data = buf;
        }
        if (!filename) { const e = new Error('Missing filename (use ?filename=name.pdf or multipart upload)'); e.status = 400; throw e; }
        filename = path.basename(String(filename)).slice(0, 120);
        if (!data.length) { const e = new Error('Uploaded file is empty'); e.status = 400; throw e; }
        const doc = store.ingest({ name: filename, buffer: data, onProgress: broadcast });
        return sendJson(res, 201, { document: doc, stats: store.stats() });
      }
      if (p === '/api/sample' && req.method === 'POST') {
        const files = fs.readdirSync(SAMPLES).filter(f => /\.(md|txt|pdf)$/i.test(f)).sort();
        const added = [];
        for (const f of files) {
          if (store.documents.some(d => d.name === f && d.sample)) continue;
          added.push(store.ingest({ name: f, buffer: fs.readFileSync(path.join(SAMPLES, f)), sample: true, onProgress: broadcast }));
        }
        return sendJson(res, 201, { added, stats: store.stats(), note: 'Sample corpus is fictional sample data, labelled as such.' });
      }
      const delMatch = p.match(/^\/api\/documents\/([\w-]+)$/);
      if (delMatch && req.method === 'DELETE') {
        if (!store.removeDocument(delMatch[1])) return sendJson(res, 404, { error: 'Document not found' });
        return sendJson(res, 200, { ok: true, stats: store.stats() });
      }
      if (p === '/api/chunks' && req.method === 'GET') {
        const docId = url.searchParams.get('docId');
        const list = store.chunks.filter(c => !docId || c.docId === docId).slice(0, 500).map(publicChunk);
        return sendJson(res, 200, { chunks: list, total: store.chunks.length });
      }
      const chunkMatch = p.match(/^\/api\/chunks\/(.+)$/);
      if (chunkMatch && req.method === 'GET') {
        const c = store.chunks.find(x => x.id === decodeURIComponent(chunkMatch[1]));
        if (!c) return sendJson(res, 404, { error: 'Chunk not found' });
        return sendJson(res, 200, { chunk: publicChunk(c) });
      }
      if (p === '/api/search' && req.method === 'GET') {
        const q = (url.searchParams.get('q') || '').trim();
        if (!q) return sendJson(res, 400, { error: 'Query parameter q is required' });
        const topK = Math.min(Math.max(Number(url.searchParams.get('topK') || 8), 1), 25);
        const r = hybridSearch(store.chunks, q, store.idf, { topK });
        return sendJson(res, 200, { query: q, bm25: r.bm25.map(publicResult), vector: r.vector.map(publicResult), hybrid: r.hybrid.map(publicResult) });
      }
      if (p === '/api/ask' && req.method === 'POST') {
        const body = await readJson(req);
        const question = String(body.question || '').trim();
        if (!question) return sendJson(res, 400, { error: 'question is required' });
        if (question.length > 1000) return sendJson(res, 400, { error: 'question too long (max 1000 chars)' });
        const mode = body.mode === 'llm' ? 'llm' : 'demo';
        const { hybrid } = hybridSearch(store.chunks, question, store.idf, { topK: 6 });
        if (mode === 'llm') {
          const answer = await llmAnswer({ question, contexts: hybrid });
          const check = postCheckLlmAnswer(answer, hybrid, verifyQuote);
          return sendJson(res, 200, { mode, answer, citations: check.citations, grounded: check.grounded, problems: check.problems, sources: hybrid.map(publicResult) });
        }
        const composed = composeExtractiveAnswer(question, hybrid);
        return sendJson(res, 200, { mode, ...composed, sources: hybrid.map(publicResult) });
      }
      if (p === '/api/verify' && req.method === 'POST') {
        const body = await readJson(req);
        const quote = String(body.quote || '');
        if (!quote.trim()) return sendJson(res, 400, { error: 'quote is required' });
        let sourceText = body.sourceText;
        if (body.chunkId) {
          const c = store.chunks.find(x => x.id === body.chunkId);
          if (!c) return sendJson(res, 404, { error: 'Chunk not found' });
          sourceText = c.text;
        }
        if (typeof sourceText !== 'string') return sendJson(res, 400, { error: 'Provide chunkId or sourceText' });
        return sendJson(res, 200, verifyQuote(quote, sourceText));
      }
      if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'Unknown API route' });
      // static
      const file = p === '/' ? 'index.html' : p.slice(1);
      if (!/^[\w.-]+$/.test(file)) return sendJson(res, 404, { error: 'Not found' });
      const full = path.join(PUBLIC, file);
      if (!fs.existsSync(full)) return sendJson(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      return res.end(fs.readFileSync(full));
    } catch (err) { return fail(res, err); }
  }
  const server = http.createServer((req, res) => { handle(req, res); });
  return { server, store };
}
module.exports = { createApp };
