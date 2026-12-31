'use strict';
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const { chunkPages } = require('./chunker');
const { computeIdf, embed } = require('./embed');
const { extractPdfPages } = require('./pdf');
/** In-memory index persisted to data/index.json (gitignored). */
class Store {
  constructor({ dataDir, chunkSize = 900, overlap = 160 } = {}) {
    this.dataDir = dataDir; this.chunkSize = chunkSize; this.overlap = overlap;
    this.documents = []; this.chunks = []; this.idf = new Map();
    this.file = dataDir ? path.join(dataDir, 'index.json') : null;
    this.load();
  }
  load() {
    if (!this.file || !fs.existsSync(this.file)) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.documents = saved.documents || []; this.chunks = saved.chunks || [];
      this.reindexEmbeddings();
    } catch { /* corrupt index: start empty rather than crash */ this.documents = []; this.chunks = []; }
  }
  persist() {
    if (!this.file) return;
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ documents: this.documents, chunks: this.chunks }));
    fs.renameSync(tmp, this.file);
  }
  reindexEmbeddings() {
    this.idf = computeIdf(this.chunks.map(c => c.text));
    for (const c of this.chunks) c.embedding = embed(c.text, this.idf);
  }
  ingest({ name, buffer, sample = false, onProgress = () => {} }) {
    const ext = path.extname(name).toLowerCase();
    onProgress({ stage: 'parsing', name });
    let pages, kind;
    if (ext === '.pdf') { pages = extractPdfPages(buffer); kind = 'pdf'; }
    else if (ext === '.txt' || ext === '.md') { pages = [{ page: 1, text: buffer.toString('utf8') }]; kind = ext.slice(1); }
    else { const e = new Error(`Unsupported file type "${ext || '(none)'}". Upload .pdf, .txt or .md.`); e.status = 415; throw e; }
    const fullText = pages.map(p => p.text).join('\n');
    if (!fullText.trim()) { const e = new Error('No text could be extracted from this document.'); e.status = 422; throw e; }
    onProgress({ stage: 'chunking', name, pages: pages.length });
    const docId = crypto.randomUUID();
    const rawChunks = chunkPages(pages, { chunkSize: this.chunkSize, overlap: this.overlap });
    onProgress({ stage: 'embedding', name, chunks: rawChunks.length });
    const doc = {
      id: docId, name, kind, sample: !!sample, pages: pages.length,
      chars: fullText.length, chunkCount: rawChunks.length, uploadedAt: new Date().toISOString(),
    };
    const newChunks = rawChunks.map((c, i) => ({ id: `${docId}:${i}`, docId, docName: name, index: i, ...c, embedding: [] }));
    this.documents.push(doc); this.chunks.push(...newChunks);
    this.reindexEmbeddings();
    onProgress({ stage: 'indexing', name, chunks: newChunks.length });
    this.persist();
    onProgress({ stage: 'done', name, documentId: docId, chunks: newChunks.length });
    return doc;
  }
  removeDocument(id) {
    const before = this.documents.length;
    this.documents = this.documents.filter(d => d.id !== id);
    this.chunks = this.chunks.filter(c => c.docId !== id);
    if (this.documents.length === before) return false;
    this.reindexEmbeddings(); this.persist(); return true;
  }
  stats() {
    const tokens = this.chunks.reduce((s, c) => s + c.tokenCount, 0);
    return {
      documents: this.documents.length, chunks: this.chunks.length,
      totalTokens: tokens, avgChunkTokens: this.chunks.length ? Math.round(tokens / this.chunks.length) : 0,
      vocabulary: this.idf.size, embeddingDim: 384, chunkSize: this.chunkSize, chunkOverlap: this.overlap,
    };
  }
}
module.exports = { Store };
