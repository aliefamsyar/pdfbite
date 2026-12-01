'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');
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
      ['/docx-engine.js', 'application/javascript'],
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

test('DOCX engine builds iLovePDF-grade Flowing (tables+banners+colors) and Exact (editable textboxes) .docx + reads DEFLATE ZIPs', async () => {
  const docxMod = await import(pathToFileURL(path.join(ROOT, 'public', 'docx-engine.js')).href);
  const { buildDocxFromPdfPages, analyzePageLayout, readZip } = docxMod;

  const samplePages = [
    {
      pageNum: 1,
      width: 595.28,
      height: 841.89,
      bgImageJpegBytes: new Uint8Array([0xFF, 0xD8, 0xFF, 0xD9]),
      textItems: [
        // Colored yellow header banner
        { str: 'PDFBITE SERVICE INVOICE', x: 54, y: 52, w: 280, h: 20, fontSize: 17, fontName: 'Helvetica-Bold', bold: true, colorHex: '141414', bgHex: 'FFD84D' },
        // 4-column invoice table (header shaded lilac + 2 rows)
        { str: 'Item Description', x: 52, y: 260, w: 120, h: 13, fontSize: 10.5, bold: true, colorHex: '141414', bgHex: 'F3EEFF' },
        { str: 'Qty', x: 360, y: 260, w: 25, h: 13, fontSize: 10.5, bold: true, colorHex: '141414', bgHex: 'F3EEFF' },
        { str: 'Price', x: 420, y: 260, w: 45, h: 13, fontSize: 10.5, bold: true, colorHex: '141414', bgHex: 'F3EEFF' },
        { str: 'Total', x: 495, y: 260, w: 45, h: 13, fontSize: 10.5, bold: true, colorHex: '141414', bgHex: 'F3EEFF' },

        { str: 'Local PDF Engine', x: 52, y: 286, w: 130, h: 13, fontSize: 10.5, bold: false, colorHex: '141414' },
        { str: '1', x: 365, y: 286, w: 10, h: 13, fontSize: 10.5, bold: false, colorHex: '141414' },
        { str: 'RM 1,200.00', x: 415, y: 286, w: 60, h: 13, fontSize: 10.5, bold: false, colorHex: '141414' },
        { str: 'RM 1,200.00', x: 492, y: 286, w: 60, h: 13, fontSize: 10.5, bold: false, colorHex: '141414' },

        // Right-aligned total in red
        { str: 'Grand Total: RM 1,200.00', x: 385, y: 340, w: 165, h: 16, fontSize: 13, bold: true, colorHex: 'D9402E' }
      ]
    },
    {
      pageNum: 2,
      width: 595.28,
      height: 841.89,
      bgImageJpegBytes: new Uint8Array([0xFF, 0xD8, 0xFF, 0xD9]),
      textItems: [
        { str: 'Page Two Summary', x: 50, y: 70, w: 180, h: 18, fontSize: 15, bold: true, colorHex: '141414' }
      ]
    }
  ];

  // 1. Test Flowing Mode (Smart Banners + Multi-Column Tables + Colors)
  const layout1 = analyzePageLayout(samplePages[0]);
  assert.ok(layout1.blocks.some((b) => b.type === 'banner' && b.bgHex === 'FFD84D'), 'Expected yellow banner block');
  assert.ok(layout1.blocks.some((b) => b.type === 'table' && b.bordered && b.colWidthsPt.length === 4), 'Expected 4-col bordered invoice table');

  const flowingDocx = buildDocxFromPdfPages(samplePages, 'flowing');
  assert.equal(flowingDocx[0], 0x50);
  assert.equal(flowingDocx[1], 0x4B);
  const flowEntries = await readZip(flowingDocx);
  const flowXml = Buffer.from(flowEntries.get('word/document.xml')).toString('utf8');
  assert.ok(flowXml.includes('w:fill="FFD84D"'), 'Banner shading missing');
  assert.ok(flowXml.includes('<w:tbl>'), 'Word table missing');
  assert.ok(flowXml.includes('w:val="D9402E"'), 'Text ink color missing');
  assert.ok(flowXml.includes('<w:br w:type="page"/>'), 'Page break missing');

  // 2. Test Exact Editable Textboxes Mode (iLovePDF-style)
  const exactDocx = buildDocxFromPdfPages(samplePages, 'exact');
  const exactEntries = await readZip(exactDocx);
  assert.ok(exactEntries.has('word/media/bg_page1.jpeg'), 'Background image missing in exact mode');
  const exactXml = Buffer.from(exactEntries.get('word/document.xml')).toString('utf8');
  assert.ok(exactXml.includes('behindDoc="1"'), 'Behind-doc background anchor missing');
  assert.ok(exactXml.includes('<wps:wsp'), 'DrawingML editable textbox missing');
  assert.ok(exactXml.includes('<v:textbox'), 'VML fallback textbox for LibreOffice missing');
  assert.ok(exactXml.includes('PDFBITE SERVICE INVOICE'));
  assert.ok(exactXml.includes('w:val="D9402E"'));

  // 3. Test reading a DEFLATE-compressed ZIP entry (like Microsoft Word writes)
  const payload = Buffer.from('<w:document><w:body><w:p><w:r><w:t>Compressed Word Text</w:t></w:r></w:p></w:body></w:document>', 'utf8');
  const deflated = zlib.deflateRawSync(payload);
  const nameBuf = Buffer.from('word/document.xml', 'utf8');
  const lh = Buffer.alloc(30 + nameBuf.length);
  lh.writeUInt32LE(0x04034B50, 0);
  lh.writeUInt16LE(20, 4);
  lh.writeUInt16LE(8, 8);
  lh.writeUInt32LE(deflated.length, 18);
  lh.writeUInt32LE(payload.length, 22);
  lh.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(lh, 30);

  const cd = Buffer.alloc(46 + nameBuf.length);
  cd.writeUInt32LE(0x02014B50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(deflated.length, 20);
  cd.writeUInt32LE(payload.length, 24);
  cd.writeUInt16LE(nameBuf.length, 28);
  cd.writeUInt32LE(0, 42);
  nameBuf.copy(cd, 46);

  const cdOffset = lh.length + deflated.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054B50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  const deflatedZip = Buffer.concat([lh, deflated, cd, eocd]);
  const readBack = await readZip(new Uint8Array(deflatedZip));
  assert.ok(Buffer.from(readBack.get('word/document.xml')).toString('utf8').includes('Compressed Word Text'));
});

test('editor provides 14 fonts and movable text grip controls', () => {
  const engine = fs.readFileSync(path.join(ROOT, 'public', 'pdf-engine.js'), 'utf8');
  const matches = engine.match(/group:\s*'[^']+'/g) || [];
  assert.ok(matches.length >= 14, `Expected at least 14 fonts in FONT_CATALOG, found ${matches.length}`);

  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(appJs.includes('obj-drag-grip'));
  assert.ok(appJs.includes('enterTextEditMode'));
  assert.ok(appJs.includes('origBox'));
});
