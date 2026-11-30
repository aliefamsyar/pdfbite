'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createAppServer } = require('../server/app');

const ROOT = path.join(__dirname, '..');

async function withServer(fn) {
  const { server } = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('zero-npm static server serves all frontend and bundled vendor PDF assets with full security headers', async () => {
  await withServer(async (baseUrl) => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    const routes = [
      ['/', 'text/html'],
      ['/styles.css', 'text/css'],
      ['/app.js', 'application/javascript'],
      ['/pdf-engine.js', 'application/javascript'],
      ['/toolkit.js', 'application/javascript'],
      ['/sw.js', 'application/javascript'],
      ['/vendor/pdf-lib.min.js', 'application/javascript'],
      ['/vendor/pdf.min.mjs', 'application/javascript'],
      ['/vendor/pdf.worker.min.mjs', 'application/javascript']
    ];

    for (const [route, expectedMime] of routes) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `Expected 200 for ${route}`);
      assert.ok((res.headers.get('content-type') || '').includes(expectedMime), `Wrong MIME for ${route}`);
      assert.ok((res.headers.get('content-security-policy') || '').includes("script-src 'self'"), `Missing CSP on ${route}`);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
      assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
      assert.ok((res.headers.get('permissions-policy') || '').includes('camera=()'));
    }
  });
});

test('server blocks path traversal, dotfiles, and non-GET/HEAD methods', async () => {
  await withServer(async (baseUrl) => {
    assert.equal((await fetch(`${baseUrl}/..%2Fpackage.json`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/.nojekyll`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/`, { method: 'POST' })).status, 405);
    assert.equal((await fetch(`${baseUrl}/`, { method: 'DELETE' })).status, 405);
  });
});

test('frontend HTML, PDF engine, and Service Worker enforce hardening invariants', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.ok(html.includes('http-equiv="Content-Security-Policy"'));
  assert.ok(html.includes("script-src 'self'"));
  assert.ok(html.includes("connect-src 'self'"));
  assert.ok(html.includes("object-src 'none'"));
  assert.ok(html.includes('name="referrer" content="no-referrer"'));
  // Ensure no inline script bodies or inline event attributes
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, 'Found inline <script> in index.html');
  assert.equal(/\son(click|load|error|mouseover|focus)\s*=/i.test(html), false, 'Found inline event handler in index.html');

  const engine = fs.readFileSync(path.join(ROOT, 'public', 'pdf-engine.js'), 'utf8');
  assert.ok(engine.includes('isEvalSupported: false'));
  assert.ok(engine.includes('enableScripting: false'));
  assert.ok(engine.includes("head.includes('%PDF-')"));
  assert.ok(engine.includes("parsed.protocol === 'https:'"));

  const sw = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  assert.ok(sw.includes('reqUrl.origin !== self.location.origin'));
});

test('project has zero npm dependencies and self-contained public/vendor folder', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  assert.ok(fs.existsSync(path.join(ROOT, 'public', 'vendor', 'pdf-lib.min.js')));
  assert.ok(fs.existsSync(path.join(ROOT, 'public', 'vendor', 'pdf.min.mjs')));
  assert.ok(fs.existsSync(path.join(ROOT, 'public', 'vendor', 'pdf.worker.min.mjs')));
  assert.ok(!fs.existsSync(path.join(ROOT, 'node_modules')), 'node_modules should not be required');
});
