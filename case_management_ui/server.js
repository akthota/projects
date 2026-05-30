/**
 * Case Management UI – dev server
 * Serves index.html and proxies /api/* to the headless backend.
 *
 * Usage:  node server.js
 *   or:   PORT=8080 BACKEND=http://localhost:3000 node server.js
 */

const http  = require('http');
const https = require('https');
const fs    = require('fs');
const path  = require('path');
const url   = require('url');

const PORT    = process.env.PORT    || 8080;
const BACKEND = process.env.BACKEND || 'http://localhost:3000';

const parsedBackend = url.parse(BACKEND);
const isHttps       = parsedBackend.protocol === 'https:';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css',
  '.js':   'application/javascript',
  '.json': 'application/json',
  '.png':  'image/png',
  '.ico':  'image/x-icon',
  '.svg':  'image/svg+xml',
};

const server = http.createServer((req, res) => {
  // ── Proxy /api/* to the backend ──────────────────────────────────────────
  if (req.url.startsWith('/api/')) {
    const options = {
      hostname: parsedBackend.hostname,
      port:     parsedBackend.port || (isHttps ? 443 : 80),
      path:     req.url,
      method:   req.method,
      headers:  { ...req.headers, host: parsedBackend.host },
    };

    const transport = isHttps ? https : http;
    const proxy = transport.request(options, (backendRes) => {
      res.writeHead(backendRes.statusCode, backendRes.headers);
      backendRes.pipe(res);
    });

    proxy.on('error', (err) => {
      console.error('[proxy error]', err.message);
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: `Could not reach backend at ${BACKEND}. Is it running?`,
        detail: err.message,
      }));
    });

    req.pipe(proxy);
    return;
  }

  // ── Serve static files from this directory ───────────────────────────────
  let filePath = path.join(__dirname, req.url === '/' ? 'index.html' : req.url);

  // Prevent directory traversal
  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      // Fall back to index.html for SPA-style navigation
      fs.readFile(path.join(__dirname, 'index.html'), (err2, html) => {
        if (err2) { res.writeHead(404); res.end('Not found'); return; }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
      });
      return;
    }
    const ext  = path.extname(filePath);
    const mime = MIME[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime });
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log(`\n  Case Management UI`);
  console.log(`  ──────────────────────────────────`);
  console.log(`  UI:      http://localhost:${PORT}`);
  console.log(`  Backend: ${BACKEND}`);
  console.log(`\n  Open http://localhost:${PORT} in your browser.\n`);
});
