'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let chunksCache = [];

async function api(path, opts) {
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
function renderStats(s) {
  $('stats').innerHTML = [['Documents', s.documents], ['Chunks', s.chunks], ['Tokens indexed', s.totalTokens], ['Vocabulary', s.vocabulary]]
    .map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
}
async function refresh() {
  const { documents, stats } = await api('/api/documents');
  renderStats(stats);
  $('documents').innerHTML = documents.length ? documents.map(d =>
    `<div class="doc"><strong>${esc(d.name)}</strong>${d.sample ? '<span class="sample-badge">SAMPLE</span>' : ''}
     <span class="meta">${esc(d.kind)} · ${d.pages} page(s) · ${d.chunkCount} chunks · ${d.chars} chars</span>
     <button type="button" data-del="${esc(d.id)}">Remove</button></div>`).join('')
    : '<p class="hint">No documents yet — load the sample corpus or upload your own.</p>';
  document.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
    await api(`/api/documents/${encodeURIComponent(b.dataset.del)}`, { method: 'DELETE' }); refresh();
  }));
  const { chunks } = await api('/api/chunks');
  chunksCache = chunks;
  $('chunks').innerHTML = chunks.length ? chunks.map(c =>
    `<article class="chunk"><span class="meta">${esc(c.docName)} · p.${c.page} · chars ${c.startOffset}–${c.endOffset} · ${c.tokenCount} tokens</span><p>${esc(c.text)}</p></article>`).join('')
    : '<p class="hint">Chunks will appear here after ingestion.</p>';
  $('verifyChunk').innerHTML = chunks.map(c =>
    `<option value="${esc(c.id)}">${esc(c.docName)} p.${c.page} #${c.index} — ${esc(c.text.slice(0, 60))}…</option>`).join('');
}
// SSE ingestion progress
const events = new EventSource('/api/events');
events.onmessage = e => {
  const ev = JSON.parse(e.data);
  if (ev.stage === 'connected') return;
  const li = document.createElement('li');
  li.textContent = `${ev.name || ''} — ${ev.stage}${ev.chunks ? ` (${ev.chunks} chunks)` : ''}`;
  $('progress').appendChild(li);
  if (ev.stage === 'done') refresh();
};
async function uploadFile(file) {
  const buf = await file.arrayBuffer();
  await api(`/api/documents?filename=${encodeURIComponent(file.name)}`, { method: 'POST', body: buf });
  await refresh();
}
const dz = $('dropzone');
dz.addEventListener('click', () => $('fileInput').click());
dz.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } });
['dragover', 'dragenter'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
dz.addEventListener('drop', async e => { for (const f of e.dataTransfer.files) { try { await uploadFile(f); } catch (err) { alert(err.message); } } });
$('fileInput').addEventListener('change', async e => { for (const f of e.target.files) { try { await uploadFile(f); } catch (err) { alert(err.message); } } });
$('sampleBtn').addEventListener('click', async () => { try { await api('/api/sample', { method: 'POST' }); await refresh(); } catch (err) { alert(err.message); } });

function resultItem(r, extra = '') {
  return `<li><span class="meta">#${r.rank} · score ${r.score} · ${esc(r.docName)} p.${r.page}${extra}</span>${esc(r.text.slice(0, 220))}${r.text.length > 220 ? '…' : ''}</li>`;
}
$('searchForm').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('searchInput').value.trim(); if (!q) return;
  const r = await api(`/api/search?q=${encodeURIComponent(q)}`);
  $('colBm25').innerHTML = r.bm25.map(x => resultItem(x)).join('') || '<li>No lexical matches.</li>';
  $('colVector').innerHTML = r.vector.map(x => resultItem(x)).join('') || '<li>No vector matches.</li>';
  $('colHybrid').innerHTML = r.hybrid.map(x => resultItem(x, ` · BM25 ${x.bm25Rank ?? '—'} / vec ${x.vectorRank ?? '—'}`)).join('') || '<li>No hybrid matches.</li>';
});

let lastCitations = [];
$('askForm').addEventListener('submit', async e => {
  e.preventDefault();
  const question = $('askInput').value.trim(); if (!question) return;
  $('answer').innerHTML = '<p class="hint">Retrieving…</p>';
  try {
    const r = await api('/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }) });
    lastCitations = r.citations;
    // Render answer with clickable [n] markers; all text escaped first.
    const html = esc(r.answer).replace(/\[(\d+)\]/g, (m, n) => `<button type="button" class="cite" data-cite="${n}" aria-label="Open source ${n}">[${n}]</button>`);
    $('answer').innerHTML = `<p class="answer-text">${html}</p>` + r.citations.map(c =>
      `<div class="citation"><span class="badge ${c.verified ? 'ok' : 'bad'}">${c.verified ? '✓ VERIFIED' : '✗ UNVERIFIED'}</span>
       <strong>${c.n ? `[${c.n}]` : '[no citation]'} ${esc(c.docName)}${c.page ? `, page ${c.page}` : ''}${c.inferred ? ' (source inferred by quote search)' : ''}</strong>
       <blockquote>“${esc(c.quote)}”</blockquote>
       <span class="hint">${esc(c.verification.method)} — ${esc(c.verification.reason)}</span></div>`).join('');
    document.querySelectorAll('[data-cite]').forEach(b => b.addEventListener('click', () => showSource(lastCitations[Number(b.dataset.cite) - 1])));
  } catch (err) { $('answer').innerHTML = `<p class="hint">${esc(err.message)}</p>`; }
});
async function showSource(citation) {
  if (!citation) return;
  const { chunk } = await api(`/api/chunks/${encodeURIComponent(citation.chunkId)}`);
  const idx = chunk.text.indexOf(citation.quote);
  const body = idx === -1 ? esc(chunk.text)
    : esc(chunk.text.slice(0, idx)) + '<mark>' + esc(citation.quote) + '</mark>' + esc(chunk.text.slice(idx + citation.quote.length));
  $('sourceViewer').innerHTML = `<div class="source"><strong>Source [${citation.n}] — ${esc(chunk.docName)}, page ${chunk.page}</strong>
    <p>${body}</p><p class="hint">Exact quoted text highlighted in the extracted chunk (page + text highlight; this parser does not produce PDF bounding boxes).</p></div>`;
  $('sourceViewer').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
$('verifyForm').addEventListener('submit', async e => {
  e.preventDefault();
  const r = await api('/api/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ quote: $('verifyQuote').value, chunkId: $('verifyChunk').value }) });
  $('verifyResult').innerHTML = `<p><span class="badge ${r.verified ? 'ok' : 'bad'}">${r.verified ? '✓ VERIFIED' : '✗ UNVERIFIED'}</span>
    <strong>${esc(r.method)}</strong> (score ${r.score}) — ${esc(r.reason)}</p>`;
});
refresh().catch(err => { $('documents').innerHTML = `<p class="hint">${esc(err.message)}</p>`; });
