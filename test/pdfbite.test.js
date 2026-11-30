'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createAppServer } = require('../server/app');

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

test('zero-npm static server serves all frontend and bundled vendor PDF assets', async () => {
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
      ['/vendor/pdf-lib.min.js', 'application/javascript'],
      ['/vendor/pdf.min.mjs', 'application/javascript'],
      ['/vendor/pdf.worker.min.mjs', 'application/javascript']
    ];

    for (const [route, expectedMime] of routes) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `Expected 200 for ${route}`);
      assert.ok((res.headers.get('content-type') || '').includes(expectedMime), `Wrong MIME for ${route}`);
    }
  });
});

test('project has zero npm dependencies and self-contained public/vendor folder', () => {
  const root = path.join(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  assert.ok(fs.existsSync(path.join(root, 'public', 'vendor', 'pdf-lib.min.js')));
  assert.ok(fs.existsSync(path.join(root, 'public', 'vendor', 'pdf.min.mjs')));
  assert.ok(fs.existsSync(path.join(root, 'public', 'vendor', 'pdf.worker.min.mjs')));
  assert.ok(!fs.existsSync(path.join(root, 'node_modules')), 'node_modules should not be required');
});

test('path traversal outside public/ is blocked', async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/..%2Fpackage.json`);
    assert.equal(res.status, 404);
  });
});
