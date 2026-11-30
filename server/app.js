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

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none';",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin'
};

function createAppServer({ publicDir = path.join(__dirname, '..', 'public') } = {}) {
  const resolvedPublic = path.resolve(publicDir);

  function sendJson(res, statusCode, body) {
    res.writeHead(statusCode, {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(body));
  }

  function serveFile(res, filePath, cacheControl = 'no-cache', headOnly = false) {
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const data = fs.readFileSync(filePath);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': mime,
      'Content-Length': data.length,
      'Cache-Control': cacheControl
    });
    res.end(headOnly ? undefined : data);
  }

  const server = http.createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { error: 'Method not allowed.' });
      }

      const parsedUrl = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = decodeURIComponent(parsedUrl.pathname);

      if (pathname.includes('\0')) {
        return sendJson(res, 400, { error: 'Invalid path.' });
      }

      if (pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          app: 'PDFBite Local Studio',
          mode: '100% Static · Zero npm · Hardened Offline Engine'
        });
      }

      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const segments = rel.split(/[\\/]+/);
      // Block hidden dotfiles (.nojekyll, .env, .git, etc.)
      if (segments.some((seg) => seg.startsWith('.'))) {
        return sendJson(res, 404, { error: 'Not found.' });
      }

      const candidate = path.resolve(resolvedPublic, rel);
      const isInsidePublic = candidate.startsWith(resolvedPublic + path.sep);
      if (isInsidePublic && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const isVendor = segments[0] === 'vendor';
        return serveFile(res, candidate, isVendor ? 'public, max-age=86400' : 'no-cache', req.method === 'HEAD');
      }

      return sendJson(res, 404, { error: 'Not found.' });
    } catch {
      return sendJson(res, 400, { error: 'Bad request.' });
    }
  });

  return { server, SECURITY_HEADERS };
}

module.exports = { createAppServer, SECURITY_HEADERS };
