'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2'
};

function createAppServer({ publicDir = path.join(__dirname, '..', 'public') } = {}) {
  const resolvedPublic = path.resolve(publicDir);

  function sendJson(res, statusCode, body) {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(body));
  }

  function serveFile(res, filePath, cacheControl = 'no-cache') {
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const data = fs.readFileSync(filePath);
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': cacheControl
    });
    res.end(data);
  }

  const server = http.createServer((req, res) => {
    try {
      const parsedUrl = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = decodeURIComponent(parsedUrl.pathname);

      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          app: 'PDFBite Local Studio',
          mode: '100% Static · Zero npm · Offline Engine'
        });
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const candidate = path.resolve(resolvedPublic, rel);
        if (candidate.startsWith(resolvedPublic) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          const isVendor = rel.startsWith('vendor/') || rel.startsWith('vendor\\');
          return serveFile(res, candidate, isVendor ? 'public, max-age=86400' : 'no-cache');
        }
      }

      return sendJson(res, 404, { error: `Not found: ${pathname}` });
    } catch (err) {
      return sendJson(res, 500, { error: err.message || 'Internal server error.' });
    }
  });

  return { server };
}

module.exports = { createAppServer };
