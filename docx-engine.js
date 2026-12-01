// 100% Static, Zero-npm OOXML (.docx) Engine for PDF <-> Word conversion
// Uses browser-native CompressionStream / DecompressionStream ('deflate-raw') + DOMParser + pdf-lib

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

// =========================================================
// CRC-32 & MINIMAL ZIP WRITER / READER (NO DEPENDENCIES)
// =========================================================
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/**
 * Builds a valid ZIP archive (STORE method = 0, universally compatible with Word, LibreOffice, Google Docs).
 * @param {Array<{ name: string, data: Uint8Array | string }>} entries
 * @returns {Uint8Array}
 */
export function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(entry.name);
    const dataBytes = typeof entry.data === 'string' ? textEncoder.encode(entry.data) : new Uint8Array(entry.data);
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    // Local file header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034B50, true); // Local header signature
    lhv.setUint16(4, 20, true);         // Version needed
    lhv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
    lhv.setUint16(8, 0, true);          // Method: STORE
    lhv.setUint16(10, 0, true);         // Mod time
    lhv.setUint16(12, 0x5421, true);    // Mod date
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, size, true);
    lhv.setUint32(22, size, true);
    lhv.setUint16(26, nameBytes.length, true);
    lhv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, dataBytes);

    // Central directory header (46 bytes + name)
    const cd = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014B50, true); // Central dir signature
    cdv.setUint16(4, 20, true);         // Version made by
    cdv.setUint16(6, 20, true);         // Version needed
    cdv.setUint16(8, 0x0800, true);     // UTF-8 flag
    cdv.setUint16(10, 0, true);         // Method: STORE
    cdv.setUint16(12, 0, true);         // Mod time
    cdv.setUint16(14, 0x5421, true);    // Mod date
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, size, true);
    cdv.setUint32(24, size, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    centralParts.push(cd);
    offset += lh.length + dataBytes.length;
  }

  const centralOffset = offset;
  let centralSize = 0;
  for (const cp of centralParts) centralSize += cp.length;

  // End of Central Directory (22 bytes)
  const eocd = new Uint8Array(22);
  const eov = new DataView(eocd.buffer);
  eov.setUint32(0, 0x06054B50, true);
  eov.setUint16(4, 0, true);
  eov.setUint16(6, 0, true);
  eov.setUint16(8, entries.length, true);
  eov.setUint16(10, entries.length, true);
  eov.setUint32(12, centralSize, true);
  eov.setUint32(16, centralOffset, true);
  eov.setUint16(20, 0, true);

  const totalLen = centralOffset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const part of localParts) { out.set(part, cursor); cursor += part.length; }
  for (const part of centralParts) { out.set(part, cursor); cursor += part.length; }
  out.set(eocd, cursor);
  return out;
}

async function inflateRawBytes(compressed) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser lacks DecompressionStream needed to read compressed .docx files.');
  }
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

/**
 * Reads entries from a ZIP/.docx buffer (supports STORE=0 and DEFLATE=8).
 * Includes zip-bomb / max uncompressed guard (80 MB total).
 */
export async function readZip(zipBytes) {
  const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate EOCD signature 0x06054B50 near end
  let eocdPos = -1;
  const searchStart = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= searchStart; i--) {
    if (view.getUint32(i, true) === 0x06054B50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error('Invalid .docx file (not a valid ZIP archive). Legacy binary .doc files must be saved as .docx first.');
  }

  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  if (totalEntries > 2000) throw new Error('DOCX archive has too many entries.');

  const files = new Map();
  let pos = cdOffset;
  let totalUncompressed = 0;
  const MAX_UNCOMPRESSED = 80 * 1024 * 1024;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014B50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);

    const name = textDecoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    // Skip directories and unsafe traversal paths
    if (name.endsWith('/') || name.includes('..') || name.startsWith('/')) continue;

    totalUncompressed += uncompSize;
    if (totalUncompressed > MAX_UNCOMPRESSED) {
      throw new Error('DOCX archive exceeds the 80 MB uncompressed safety limit.');
    }

    if (localOffset + 30 > bytes.length) continue;
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) {
      data = new Uint8Array(rawSlice);
    } else if (method === 8) {
      data = await inflateRawBytes(rawSlice);
    } else {
      continue;
    }
    files.set(name, data);
  }

  return files;
}

// =========================================================
// XML HELPERS
// =========================================================
function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    // Strip illegal XML 1.0 control characters
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function buildDocxContentTypes(hasPng, hasJpg) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${hasPng ? '<Default Extension="png" ContentType="image/png"/>' : ''}
  ${hasJpg ? '<Default Extension="jpeg" ContentType="image/jpeg"/>' : ''}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;
}

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const DOC_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>
        <w:sz w:val="22"/>
        <w:color w:val="141414"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="34"/><w:color w:val="141414"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="180" w:after="80"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="28"/><w:color w:val="27272A"/></w:rPr>
  </w:style>
</w:styles>`;

// =========================================================
// 1. PDF -> WORD (.docx) CONVERTER
// =========================================================
function groupTextItemsIntoLines(items) {
  if (!items.length) return [];
  const sorted = [...items].sort((a, b) => (Math.abs(a.y - b.y) > 4 ? a.y - b.y : a.x - b.x));
  const lines = [];
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    const tol = Math.max(4, Math.min(item.fontSize, last ? last.fontSize : item.fontSize) * 0.55);
    if (last && Math.abs(item.y - last.y) <= tol) {
      last.items.push(item);
      last.fontSize = Math.max(last.fontSize, item.fontSize);
    } else {
      lines.push({ y: item.y, fontSize: item.fontSize, items: [item] });
    }
  }
  return lines.map((line) => {
    line.items.sort((a, b) => a.x - b.x);
    let text = '';
    let prevRight = null;
    let boldCount = 0;
    let italicCount = 0;
    for (const it of line.items) {
      if (prevRight !== null) {
        const gap = it.x - prevRight;
        if (gap > it.fontSize * 1.4) text += '\t';
        else if (gap > it.fontSize * 0.18 && !text.endsWith(' ') && !it.str.startsWith(' ')) text += ' ';
      }
      text += it.str;
      prevRight = it.x + it.w;
      if (/bold|black|heavy|demi/i.test(it.fontName || '')) boldCount++;
      if (/italic|oblique/i.test(it.fontName || '')) italicCount++;
    }
    return {
      y: line.y,
      x: line.items[0]?.x || 0,
      fontSize: line.fontSize,
      bold: boldCount > line.items.length / 2,
      italic: italicCount > line.items.length / 2,
      text: text.trim()
    };
  }).filter((l) => l.text.length > 0);
}

/**
 * Generates a valid Microsoft Word .docx Uint8Array from extracted PDF pages.
 * @param {Array<{ pageNum: number, width: number, height: number, textItems: Array, imageJpegBytes?: Uint8Array, imgPxW?: number, imgPxH?: number }>} extractedPages
 * @param {'editable' | 'visual'} mode
 */
export function buildDocxFromPdfPages(extractedPages, mode = 'editable') {
  const bodyChunks = [];
  const relItems = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
  ];
  const zipEntries = [];
  let hasJpg = false;

  extractedPages.forEach((pg, pIdx) => {
    if (pIdx > 0) {
      bodyChunks.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    }

    if (mode === 'visual' && pg.imageJpegBytes) {
      hasJpg = true;
      const rId = `rIdImg${pIdx + 1}`;
      const mediaPath = `word/media/page${pIdx + 1}.jpeg`;
      zipEntries.push({ name: mediaPath, data: pg.imageJpegBytes });
      relItems.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/page${pIdx + 1}.jpeg"/>`);

      // Fit inside printable width (6.5 inches = 5943600 EMU) keeping aspect ratio
      const maxW = 5943600;
      const maxH = 8686800;
      const aspect = (pg.imgPxW || 595) / Math.max(1, pg.imgPxH || 842);
      let cx = maxW;
      let cy = Math.round(cx / aspect);
      if (cy > maxH) {
        cy = maxH;
        cx = Math.round(cy * aspect);
      }
      bodyChunks.push(`
        <w:p>
          <w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0"/></w:pPr>
          <w:r>
            <w:drawing>
              <wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
                <wp:extent cx="${cx}" cy="${cy}"/>
                <wp:docPr id="${pIdx + 1}" name="Page ${pIdx + 1}"/>
                <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
                  <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                    <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
                      <pic:nvPicPr><pic:cNvPr id="${pIdx + 1}" name="page${pIdx + 1}.jpeg"/><pic:cNvPicPr/></pic:nvPicPr>
                      <pic:blipFill>
                        <a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${rId}"/>
                        <a:stretch><a:fillRect/></a:stretch>
                      </pic:blipFill>
                      <pic:spPr>
                        <a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
                        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
                      </pic:spPr>
                    </pic:pic>
                  </a:graphicData>
                </a:graphic>
              </wp:inline>
            </w:drawing>
          </w:r>
        </w:p>`);
      return;
    }

    // Editable text + structure reconstruction
    const lines = groupTextItemsIntoLines(pg.textItems || []);
    if (!lines.length) {
      bodyChunks.push('<w:p><w:r><w:t>[Blank or scanned page — try Exact Visual Layout mode to embed scanned pages]</w:t></w:r></w:p>');
      return;
    }

    const sizes = lines.map((l) => l.fontSize).sort((a, b) => a - b);
    const freq = new Map();
    for (const sz of sizes) {
      const k = Math.round(sz);
      freq.set(k, (freq.get(k) || 0) + 1);
    }
    let bodySize = sizes[Math.floor((sizes.length - 1) / 2)] || 11;
    let bestCount = 0;
    for (const [sz, cnt] of [...freq.entries()].sort((a, b) => a[0] - b[0])) {
      if (cnt > bestCount) {
        bestCount = cnt;
        bodySize = sz;
      }
    }
    const medianSize = Math.min(bodySize, sizes[Math.floor((sizes.length - 1) / 2)] || 11);

    // Group adjacent body lines into paragraphs
    const blocks = [];
    for (const ln of lines) {
      const isHeading1 = ln.fontSize >= medianSize * 1.42;
      const isHeading2 = !isHeading1 && ln.fontSize >= medianSize * 1.18 && ln.bold;
      const style = isHeading1 ? 'Heading1' : isHeading2 ? 'Heading2' : 'Normal';
      const prev = blocks[blocks.length - 1];
      const gap = prev ? (ln.y - prev.lastY) : 999;
      const startsList = /^([•\-–*]|\d+[.)]|\[[\sxX]?\])\s/.test(ln.text);
      const hasTabs = ln.text.includes('\t');

      if (
        prev &&
        style === 'Normal' &&
        prev.style === 'Normal' &&
        !startsList &&
        !hasTabs &&
        !prev.hasTabs &&
        gap > 0 &&
        gap < ln.fontSize * 1.75
      ) {
        prev.text += ' ' + ln.text;
        prev.lastY = ln.y;
      } else {
        blocks.push({
          style,
          text: ln.text,
          fontSize: ln.fontSize,
          bold: ln.bold,
          italic: ln.italic,
          lastY: ln.y,
          hasTabs
        });
      }
    }

    for (const blk of blocks) {
      const szHalfPt = Math.max(16, Math.min(72, Math.round(blk.fontSize * 2)));
      const pStyleXml = blk.style !== 'Normal' ? `<w:pPr><w:pStyle w:val="${blk.style}"/></w:pPr>` : '';
      const rPrXml = blk.style === 'Normal'
        ? `<w:rPr>${blk.bold ? '<w:b/>' : ''}${blk.italic ? '<w:i/>' : ''}<w:sz w:val="${szHalfPt}"/></w:rPr>`
        : '';
      const segments = blk.text.split('\t');
      const runXml = segments.map((seg, idx) =>
        `${idx > 0 ? '<w:tab/>' : ''}<w:t xml:space="preserve">${escapeXml(seg)}</w:t>`
      ).join('');
      bodyChunks.push(`<w:p>${pStyleXml}<w:r>${rPrXml}${runXml}</w:r></w:p>`);
    }
  });

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${bodyChunks.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${relItems.join('\n  ')}
</Relationships>`;

  zipEntries.unshift(
    { name: '[Content_Types].xml', data: buildDocxContentTypes(false, hasJpg) },
    { name: '_rels/.rels', data: ROOT_RELS },
    { name: 'word/_rels/document.xml.rels', data: docRels },
    { name: 'word/styles.xml', data: DOC_STYLES },
    { name: 'word/document.xml', data: documentXml }
  );

  return buildZip(zipEntries);
}

// =========================================================
// 2. WORD (.docx) -> PARSED BLOCKS -> REAL PDF
// =========================================================
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function localName(node) {
  return node?.localName || (node?.nodeName || '').split(':').pop();
}

function directChildrenByLocal(el, name) {
  const out = [];
  if (!el || !el.childNodes) return out;
  for (let i = 0; i < el.childNodes.length; i++) {
    const ch = el.childNodes[i];
    if (ch.nodeType === 1 && localName(ch) === name) out.push(ch);
  }
  return out;
}

function firstDescendantByLocal(el, name) {
  if (!el) return null;
  const all = el.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    if (localName(all[i]) === name) return all[i];
  }
  return null;
}

function getWAttr(el, attrName) {
  if (!el) return null;
  return el.getAttributeNS(W_NS, attrName) || el.getAttribute(`w:${attrName}`) || el.getAttribute(attrName);
}

/**
 * Parses a .docx buffer locally into structured blocks (paragraphs, headings, lists, tables, images, page breaks).
 */
export async function parseDocxToBlocks(docxBytes) {
  const files = await readZip(docxBytes);
  const docXmlBytes = files.get('word/document.xml');
  if (!docXmlBytes) {
    throw new Error('Missing word/document.xml — file is not a valid Word .docx document.');
  }

  const parser = new DOMParser();
  const docXml = parser.parseFromString(textDecoder.decode(docXmlBytes), 'application/xml');
  if (docXml.getElementsByTagName('parsererror').length) {
    throw new Error('Malformed XML inside .docx document.');
  }

  // Map image relationships rId -> media bytes
  const relMap = new Map();
  const relsBytes = files.get('word/_rels/document.xml.rels');
  if (relsBytes) {
    const relsDoc = parser.parseFromString(textDecoder.decode(relsBytes), 'application/xml');
    const relEls = relsDoc.getElementsByTagName('*');
    for (let i = 0; i < relEls.length; i++) {
      if (localName(relEls[i]) === 'Relationship') {
        const id = relEls[i].getAttribute('Id');
        const target = relEls[i].getAttribute('Target');
        if (id && target) {
          const norm = target.startsWith('/') ? target.slice(1) : `word/${target.replace(/^\.\//, '')}`;
          relMap.set(id, norm);
        }
      }
    }
  }

  const body = firstDescendantByLocal(docXml, 'body');
  if (!body) throw new Error('No document body found in .docx.');

  const blocks = [];

  function extractParagraph(pEl) {
    const pPr = directChildrenByLocal(pEl, 'pPr')[0];
    const pStyleEl = pPr ? directChildrenByLocal(pPr, 'pStyle')[0] : null;
    const styleVal = (getWAttr(pStyleEl, 'val') || '').toLowerCase();
    const jcEl = pPr ? directChildrenByLocal(pPr, 'jc')[0] : null;
    const align = (getWAttr(jcEl, 'val') || 'left').toLowerCase();
    const isList = Boolean(pPr && directChildrenByLocal(pPr, 'numPr').length);

    let level = 0;
    if (styleVal.includes('title') || styleVal === 'heading1' || styleVal === '1') level = 1;
    else if (styleVal === 'heading2' || styleVal === '2') level = 2;
    else if (styleVal === 'heading3' || styleVal === '3') level = 3;

    const runs = [];
    let hasPageBreak = false;
    const embeddedImages = [];

    const walkNodes = (parent) => {
      for (let i = 0; i < parent.childNodes.length; i++) {
        const node = parent.childNodes[i];
        if (node.nodeType !== 1) continue;
        const ln = localName(node);
        if (ln === 'hyperlink' || ln === 'sdt' || ln === 'sdtContent') {
          walkNodes(node);
        } else if (ln === 'r') {
          const rPr = directChildrenByLocal(node, 'rPr')[0];
          const bEl = rPr ? directChildrenByLocal(rPr, 'b')[0] : null;
          const iEl = rPr ? directChildrenByLocal(rPr, 'i')[0] : null;
          const szEl = rPr ? directChildrenByLocal(rPr, 'sz')[0] : null;
          const colEl = rPr ? directChildrenByLocal(rPr, 'color')[0] : null;
          const bold = Boolean(bEl && getWAttr(bEl, 'val') !== '0' && getWAttr(bEl, 'val') !== 'false');
          const italic = Boolean(iEl && getWAttr(iEl, 'val') !== '0' && getWAttr(iEl, 'val') !== 'false');
          const fontSize = szEl ? Math.max(8, Math.min(48, Number(getWAttr(szEl, 'val')) / 2)) : null;
          const hexRaw = colEl ? getWAttr(colEl, 'val') : null;
          const color = hexRaw && /^[0-9A-Fa-f]{6}$/.test(hexRaw) ? `#${hexRaw}` : null;

          let chunk = '';
          for (let j = 0; j < node.childNodes.length; j++) {
            const c = node.childNodes[j];
            if (c.nodeType !== 1) continue;
            const cln = localName(c);
            if (cln === 't') chunk += c.textContent || '';
            else if (cln === 'tab') chunk += '    ';
            else if (cln === 'br') {
              if (getWAttr(c, 'type') === 'page') hasPageBreak = true;
              else chunk += '\n';
            } else if (cln === 'drawing' || cln === 'pict') {
              const blip = firstDescendantByLocal(c, 'blip');
              const rId = blip?.getAttribute('r:embed') || blip?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'embed');
              if (rId && relMap.has(rId)) {
                const mediaPath = relMap.get(rId);
                const imgBytes = files.get(mediaPath);
                if (imgBytes) {
                  const ext = mediaPath.split('.').pop().toLowerCase();
                  if (['png', 'jpg', 'jpeg'].includes(ext)) {
                    embeddedImages.push({ bytes: imgBytes, ext });
                  }
                }
              }
            }
          }
          if (chunk) runs.push({ text: chunk, bold, italic, fontSize, color });
        }
      }
    };

    walkNodes(pEl);
    const fullText = runs.map((r) => r.text).join('');
    return { type: 'paragraph', level, align, isList, runs, text: fullText, hasPageBreak, embeddedImages };
  }

  for (let i = 0; i < body.childNodes.length; i++) {
    const child = body.childNodes[i];
    if (child.nodeType !== 1) continue;
    const ln = localName(child);
    if (ln === 'p') {
      const p = extractParagraph(child);
      if (p.hasPageBreak) blocks.push({ type: 'pagebreak' });
      if (p.text.trim()) blocks.push(p);
      for (const img of p.embeddedImages) {
        blocks.push({ type: 'image', bytes: img.bytes, ext: img.ext });
      }
    } else if (ln === 'tbl') {
      const rows = [];
      for (const tr of directChildrenByLocal(child, 'tr')) {
        const cells = [];
        for (const tc of directChildrenByLocal(tr, 'tc')) {
          const cellTexts = directChildrenByLocal(tc, 'p').map((pe) => extractParagraph(pe).text.trim()).filter(Boolean);
          cells.push(cellTexts.join(' '));
        }
        if (cells.length) rows.push(cells);
      }
      if (rows.length) blocks.push({ type: 'table', rows });
    }
  }

  return blocks;
}

function wrapWordsToLines(text, font, fontSize, maxWidth) {
  const out = [];
  for (const rawLine of String(text || '').split('\n')) {
    const words = rawLine.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(''); continue; }
    let line = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${line} ${words[i]}`;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        line = candidate;
      } else {
        out.push(line);
        line = words[i];
      }
    }
    out.push(line);
  }
  return out;
}

/**
 * Converts a .docx Uint8Array locally into a clean, multi-page PDF Uint8Array using pdf-lib.
 */
export async function convertDocxToPdfBytes(docxBytes, { pageSize = 'A4', margin = 52, toWinAnsiSafe, hexToPdfRgb } = {}) {
  const PDFLib = window.PDFLib;
  const blocks = await parseDocxToBlocks(docxBytes);
  const doc = await PDFLib.PDFDocument.create();
  const fontReg = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const fontItalic = await doc.embedFont(PDFLib.StandardFonts.HelveticaOblique);
  const fontBI = await doc.embedFont(PDFLib.StandardFonts.HelveticaBoldOblique);

  const [pw, ph] = pageSize === 'LETTER' ? [612, 792] : [595.28, 841.89];
  const m = Math.max(24, Number(margin) || 52);
  const contentW = pw - m * 2;
  const cleanText = (s) => (toWinAnsiSafe ? toWinAnsiSafe(s) : String(s || '').replace(/[^\x20-\xFF\n]/g, ''));

  let page = doc.addPage([pw, ph]);
  let cursorY = ph - m;

  const ensureSpace = (needed) => {
    if (cursorY - needed < m) {
      page = doc.addPage([pw, ph]);
      cursorY = ph - m;
    }
  };

  for (const blk of blocks) {
    if (blk.type === 'pagebreak') {
      page = doc.addPage([pw, ph]);
      cursorY = ph - m;
      continue;
    }

    if (blk.type === 'image') {
      try {
        const embedded = blk.ext === 'png'
          ? await doc.embedPng(blk.bytes)
          : await doc.embedJpg(blk.bytes);
        const ratio = Math.min(contentW / embedded.width, (ph - m * 2) * 0.55 / embedded.height, 1);
        const iw = embedded.width * ratio;
        const ih = embedded.height * ratio;
        ensureSpace(ih + 14);
        page.drawImage(embedded, { x: m + (contentW - iw) / 2, y: cursorY - ih, width: iw, height: ih });
        cursorY -= ih + 14;
      } catch { /* skip unreadable image */ }
      continue;
    }

    if (blk.type === 'table') {
      const colCount = Math.max(...blk.rows.map((r) => r.length), 1);
      const colW = contentW / colCount;
      const cellPad = 5;
      const fSize = 9.5;
      for (let rIdx = 0; rIdx < blk.rows.length; rIdx++) {
        const row = blk.rows[rIdx];
        const cellLines = row.map((cell) => wrapWordsToLines(cleanText(cell), rIdx === 0 ? fontBold : fontReg, fSize, colW - cellPad * 2));
        const maxLines = Math.max(...cellLines.map((cl) => cl.length), 1);
        const rowH = maxLines * (fSize * 1.35) + cellPad * 2;
        ensureSpace(rowH + 4);

        for (let cIdx = 0; cIdx < colCount; cIdx++) {
          const cx = m + cIdx * colW;
          page.drawRectangle({
            x: cx,
            y: cursorY - rowH,
            width: colW,
            height: rowH,
            color: rIdx === 0 ? PDFLib.rgb(0.95, 0.94, 0.99) : undefined,
            borderColor: PDFLib.rgb(0.25, 0.25, 0.28),
            borderWidth: 0.75
          });
          const lines = cellLines[cIdx] || [];
          const useFont = rIdx === 0 ? fontBold : fontReg;
          lines.forEach((ln, lIdx) => {
            page.drawText(ln, {
              x: cx + cellPad,
              y: cursorY - cellPad - fSize - lIdx * (fSize * 1.32),
              size: fSize,
              font: useFont,
              color: PDFLib.rgb(0.08, 0.08, 0.08)
            });
          });
        }
        cursorY -= rowH;
      }
      cursorY -= 10;
      continue;
    }

    if (blk.type === 'paragraph') {
      const firstRun = blk.runs[0] || {};
      const isBold = blk.level > 0 || (blk.runs.length > 0 && blk.runs.every((r) => r.bold));
      const isItalic = blk.runs.length > 0 && blk.runs.every((r) => r.italic);
      const font = isBold && isItalic ? fontBI : isBold ? fontBold : isItalic ? fontItalic : fontReg;
      const baseSize = blk.level === 1 ? 18 : blk.level === 2 ? 14.5 : blk.level === 3 ? 12.5 : (firstRun.fontSize || 11);
      const lineH = baseSize * 1.38;
      const indent = blk.isList ? 16 : 0;
      const prefix = blk.isList ? '* ' : '';
      const rawText = cleanText(`${prefix}${blk.text}`);
      const lines = wrapWordsToLines(rawText, font, baseSize, contentW - indent);
      const color = firstRun.color && hexToPdfRgb ? hexToPdfRgb(firstRun.color) : PDFLib.rgb(0.08, 0.08, 0.08);

      if (blk.level > 0) cursorY -= 6;
      for (const ln of lines) {
        ensureSpace(lineH);
        const tw = font.widthOfTextAtSize(ln, baseSize);
        let drawX = m + indent;
        if (blk.align === 'center') drawX = m + (contentW - tw) / 2;
        else if (blk.align === 'right') drawX = pw - m - tw;
        page.drawText(ln, { x: drawX, y: cursorY - baseSize, size: baseSize, font, color });
        cursorY -= lineH;
      }
      cursorY -= blk.level > 0 ? 7 : 6;
    }
  }

  return { pdfBytes: await doc.save(), blockCount: blocks.length, pageCount: doc.getPageCount() };
}
