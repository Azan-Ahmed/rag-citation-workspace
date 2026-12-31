'use strict';
const { createApp } = require('./app');
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || '127.0.0.1';
const { server } = createApp();
server.listen(port, host, () => console.log(`RAG Citation Workspace: http://${host}:${port} (demo mode, no API key needed)`));
