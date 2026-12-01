// 100% Static, Zero-npm iLovePDF-Grade OOXML (.docx) Engine
// Supports:
//   1. PDF -> Word (.docx):
//      - 'flowing': Smart layout reconstruction (Tables, Shaded Banners, Inline Bold/Italic/Color, Alignment, Margins, Embedded Images)
//      - 'exact':   Pixel-perfect editable Word Textboxes over clean text-free background graphics (Word + LibreOffice compatible)
//      - 'visual':  Full-page high-res visual snapshots inside Word
//   2. Word (.docx) -> PDF:
//      - Rich inline run formatting (mixed bold/italic/color/size per line), headings, alignment, lists, tables, images, page breaks

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

const PT_TO_TWIP = 20;
const PT_TO_EMU = 12700;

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

export function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(entry.name);
    const dataBytes = typeof entry.data === 'string' ? textEncoder.encode(entry.data) : new Uint8Array(entry.data);
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const lh = new Uint8Array(30 + nameBytes.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034B50, true);
    lhv.setUint16(4, 20, true);
    lhv.setUint16(6, 0x0800, true);
    lhv.setUint16(8, 0, true);
    lhv.setUint16(10, 0, true);
    lhv.setUint16(12, 0x5421, true);
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, size, true);
    lhv.setUint32(22, size, true);
    lhv.setUint16(26, nameBytes.length, true);
    lhv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, dataBytes);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014B50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint16(12, 0, true);
    cdv.setUint16(14, 0x5421, true);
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

export async function readZip(zipBytes) {
  const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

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
    if (method === 0) data = new Uint8Array(rawSlice);
    else if (method === 8) data = await inflateRawBytes(rawSlice);
    else continue;

    files.set(name, data);
  }

  return files;
}

// =========================================================
// XML & COLOR HELPERS
// =========================================================
function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function cleanHex6(hex, fallback = '141414') {
  const s = String(hex || '').replace('#', '').trim().toUpperCase();
  return /^[0-9A-F]{6}$/.test(s) ? s : fallback;
}

function colorsClose(hexA, hexB, threshold = 34) {
  if (!hexA && !hexB) return true;
  if (!hexA || !hexB) return false;
  const a = parseInt(cleanHex6(hexA, 'FFFFFF'), 16);
  const b = parseInt(cleanHex6(hexB, 'FFFFFF'), 16);
  const dr = ((a >> 16) & 255) - ((b >> 16) & 255);
  const dg = ((a >> 8) & 255) - ((b >> 8) & 255);
  const db = (a & 255) - (b & 255);
  return Math.hypot(dr, dg, db) <= threshold;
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
        <w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>
        <w:sz w:val="22"/>
        <w:szCs w:val="22"/>
        <w:color w:val="141414"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr><w:spacing w:before="0" w:after="60" w:line="264" w:lineRule="auto"/></w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="160" w:after="80"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="141414"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="140" w:after="60"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="141414"/></w:rPr>
  </w:style>
</w:styles>`;

// =========================================================
// LAYOUT ANALYZER FOR PDF -> WORD
// =========================================================
function normalizeSpan(item) {
  const fontName = item.fontName || '';
  const bold = item.bold !== undefined ? Boolean(item.bold) : /bold|black|heavy|demi|semi/i.test(fontName);
  const italic = item.italic !== undefined ? Boolean(item.italic) : /italic|oblique/i.test(fontName);
  const fontFamily = item.fontFamily || (/courier|mono/i.test(fontName) ? 'Courier New' : /times|serif/i.test(fontName) ? 'Times New Roman' : 'Arial');
  return {
    str: String(item.str || ''),
    x: Number(item.x) || 0,
    y: Number(item.y) || 0,
    w: Math.max(4, Number(item.w) || 10),
    h: Math.max(8, Number(item.h) || 12),
    fontSize: Math.max(7, Number(item.fontSize) || 11),
    fontFamily,
    bold,
    italic,
    colorHex: cleanHex6(item.colorHex, '141414'),
    bgHex: item.bgHex ? cleanHex6(item.bgHex, null) : null
  };
}

/**
 * Groups PDF text spans into horizontal visual lines, and splits each line into
 * distinct horizontal column segments whenever a wide gap separates items.
 */
function buildStructuredLines(rawItems) {
  const items = rawItems.map(normalizeSpan).filter((it) => it.str.trim().length > 0);
  if (!items.length) return [];

  const sorted = [...items].sort((a, b) => (Math.abs(a.y - b.y) > 3.5 ? a.y - b.y : a.x - b.x));
  const rawLines = [];

  for (const item of sorted) {
    const last = rawLines[rawLines.length - 1];
    const tol = Math.max(3.5, Math.min(item.fontSize, last ? last.fontSize : item.fontSize) * 0.52);
    if (last && Math.abs(item.y - last.y) <= tol) {
      last.items.push(item);
      last.fontSize = Math.max(last.fontSize, item.fontSize);
      last.y = Math.min(last.y, item.y);
      last.bottom = Math.max(last.bottom, item.y + item.h);
    } else {
      rawLines.push({
        y: item.y,
        bottom: item.y + item.h,
        fontSize: item.fontSize,
        items: [item]
      });
    }
  }

  return rawLines.map((rl) => {
    rl.items.sort((a, b) => a.x - b.x);

    // Split line into horizontal segments on wide gaps (column separator detection)
    const segments = [];
    for (const it of rl.items) {
      const prevSeg = segments[segments.length - 1];
      if (!prevSeg) {
        segments.push({
          x: it.x,
          right: it.x + it.w,
          y: it.y,
          bottom: it.y + it.h,
          fontSize: it.fontSize,
          bgHex: it.bgHex,
          runs: [it]
        });
      } else {
        const gap = it.x - prevSeg.right;
        const colThreshold = Math.max(15, Math.min(it.fontSize, prevSeg.fontSize) * 1.65);
        if (gap > colThreshold) {
          segments.push({
            x: it.x,
            right: it.x + it.w,
            y: it.y,
            bottom: it.y + it.h,
            fontSize: it.fontSize,
            bgHex: it.bgHex,
            runs: [it]
          });
        } else {
          // Join onto current segment, adding a space if needed
          const lastRun = prevSeg.runs[prevSeg.runs.length - 1];
          const needsSpace = gap > it.fontSize * 0.14 && !lastRun.str.endsWith(' ') && !it.str.startsWith(' ');
          const sameStyle =
            lastRun.bold === it.bold &&
            lastRun.italic === it.italic &&
            lastRun.fontFamily === it.fontFamily &&
            Math.abs(lastRun.fontSize - it.fontSize) < 0.8 &&
            colorsClose(lastRun.colorHex, it.colorHex, 20);

          if (sameStyle) {
            lastRun.str += (needsSpace ? ' ' : '') + it.str;
            lastRun.w = (it.x + it.w) - lastRun.x;
          } else {
            if (needsSpace) lastRun.str += ' ';
            prevSeg.runs.push({ ...it });
          }
          prevSeg.right = Math.max(prevSeg.right, it.x + it.w);
          prevSeg.bottom = Math.max(prevSeg.bottom, it.y + it.h);
          prevSeg.fontSize = Math.max(prevSeg.fontSize, it.fontSize);
          if (!prevSeg.bgHex && it.bgHex) prevSeg.bgHex = it.bgHex;
        }
      }
    }

    const x = segments[0]?.x || 0;
    const right = segments[segments.length - 1]?.right || 0;
    const bgVotes = segments.map((s) => s.bgHex).filter(Boolean);
    const bgHex = bgVotes.length === segments.length && bgVotes.length > 0 && bgVotes.every((c) => colorsClose(c, bgVotes[0], 30))
      ? bgVotes[0]
      : null;

    return {
      y: rl.y,
      bottom: rl.bottom,
      x,
      right,
      fontSize: rl.fontSize,
      bgHex,
      segments
    };
  });
}

function estimateBodyFontSize(lines) {
  const sizes = lines.map((l) => l.fontSize).sort((a, b) => a - b);
  if (!sizes.length) return 11;
  const freq = new Map();
  for (const sz of sizes) {
    const k = Math.round(sz);
    freq.set(k, (freq.get(k) || 0) + 1);
  }
  let mode = sizes[Math.floor((sizes.length - 1) / 2)];
  let best = 0;
  for (const [sz, cnt] of [...freq.entries()].sort((a, b) => a[0] - b[0])) {
    if (cnt > best) { best = cnt; mode = sz; }
  }
  return Math.min(mode, sizes[Math.floor((sizes.length - 1) / 2)] || 11);
}

function isNumericOrCurrency(text) {
  const t = String(text || '').trim();
  return /^([A-Z]{1,3}\s?|\$|€|£|¥)?[-+]?[\d,]+(\.\d+)?%?$/.test(t);
}

/**
 * Analyzes a page into high-level Word layout blocks:
 *   - 'banner'    (colored shaded box with title/text inside)
 *   - 'table'     (real multi-column Word table — bordered for data tables, clean borderless for 2-col layouts)
 *   - 'paragraph' (heading or body paragraph with inline runs, alignment, indent, and exact vertical gap)
 *   - 'image'     (real embedded PDF image placed at its vertical position)
 */
export function analyzePageLayout(pg) {
  const pageW = Number(pg.width) || 595.28;
  const pageH = Number(pg.height) || 841.89;
  const lines = buildStructuredLines(pg.textItems || []);

  if (!lines.length) {
    return {
      pageW,
      pageH,
      marginLeft: 48,
      marginRight: 48,
      marginTop: 48,
      marginBottom: 48,
      blocks: (pg.embeddedImages || []).map((img) => ({ type: 'image', y: img.y, img }))
    };
  }

  const bodySize = estimateBodyFontSize(lines);
  const minX = Math.min(...lines.map((l) => l.x));
  const maxR = Math.max(...lines.map((l) => l.right));
  const marginLeft = Math.max(28, Math.min(72, Math.floor(minX - 4)));
  const marginRight = Math.max(28, Math.min(72, Math.floor(pageW - maxR - 4)));
  const marginTop = Math.max(28, Math.min(64, Math.floor(Math.min(...lines.map((l) => l.y)) - 4)));
  const marginBottom = 36;
  const contentW = Math.max(200, pageW - marginLeft - marginRight);

  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 1. MULTI-COLUMN TABLE BLOCK (2+ consecutive multi-segment lines)
    if (line.segments.length >= 2) {
      let j = i;
      const tableLines = [];
      while (j < lines.length && lines[j].segments.length >= 2) {
        if (tableLines.length > 0) {
          const prev = tableLines[tableLines.length - 1];
          const vGap = lines[j].y - prev.bottom;
          // Break table if huge vertical gap OR radically different column count
          if (vGap > Math.max(38, bodySize * 3.4)) break;
          if (Math.abs(lines[j].segments.length - prev.segments.length) > 1 && tableLines.length >= 2) break;
        }
        tableLines.push(lines[j]);
        j++;
      }

      if (tableLines.length >= 2) {
        // Cluster column start X positions across all rows in this table
        const allSegXs = tableLines.flatMap((tl) => tl.segments.map((s) => s.x)).sort((a, b) => a - b);
        const colStarts = [];
        for (const sx of allSegXs) {
          const matchIdx = colStarts.findIndex((cx) => Math.abs(cx - sx) <= 26);
          if (matchIdx === -1) colStarts.push(sx);
        }
        colStarts.sort((a, b) => a - b);

        // Compute exact column widths in points summing to contentW
        const colWidthsPt = [];
        for (let c = 0; c < colStarts.length; c++) {
          const startX = c === 0 ? marginLeft : colStarts[c];
          const endX = c < colStarts.length - 1 ? colStarts[c + 1] : (pageW - marginRight);
          colWidthsPt.push(Math.max(34, endX - startX));
        }
        const sumW = colWidthsPt.reduce((a, b) => a + b, 0) || contentW;
        const normWidthsPt = colWidthsPt.map((w) => (w / sumW) * contentW);

        // Map each row's segments into the clustered columns
        const rows = tableLines.map((tl) => {
          const cells = Array.from({ length: colStarts.length }, () => ({ runs: [], align: 'left', bgHex: tl.bgHex }));
          for (const seg of tl.segments) {
            let bestCol = 0;
            let bestDist = Infinity;
            for (let c = 0; c < colStarts.length; c++) {
              const d = Math.abs(colStarts[c] - seg.x);
              if (d < bestDist) { bestDist = d; bestCol = c; }
            }
            const segText = seg.runs.map((r) => r.str).join('');
            const cell = cells[bestCol];
            if (cell.runs.length > 0) cell.runs.push({ ...seg.runs[0], str: ' ' });
            cell.runs.push(...seg.runs);
            if (seg.bgHex && !cell.bgHex) cell.bgHex = seg.bgHex;
            if (bestCol > 0 && isNumericOrCurrency(segText)) cell.align = 'right';
          }
          return { y: tl.y, bottom: tl.bottom, bgHex: tl.bgHex, cells };
        });

        const hasShadedHeader = Boolean(rows[0]?.bgHex);
        const isDataTable = colStarts.length >= 3 || hasShadedHeader;

        blocks.push({
          type: 'table',
          y: tableLines[0].y,
          bottom: tableLines[tableLines.length - 1].bottom,
          colWidthsPt: normWidthsPt,
          bordered: isDataTable,
          rows
        });
        i = j;
        continue;
      }
    }

    // 2. SHADED BANNER / CALLOUT BOX (consecutive single-segment lines with same non-white background)
    if (line.bgHex && line.segments.length === 1) {
      const boxBg = line.bgHex;
      const boxLines = [line];
      let j = i + 1;
      while (j < lines.length && lines[j].segments.length === 1 && colorsClose(lines[j].bgHex, boxBg, 32)) {
        const vGap = lines[j].y - boxLines[boxLines.length - 1].bottom;
        if (vGap > Math.max(24, line.fontSize * 2.1)) break;
        boxLines.push(lines[j]);
        j++;
      }

      blocks.push({
        type: 'banner',
        y: boxLines[0].y,
        bottom: boxLines[boxLines.length - 1].bottom,
        bgHex: boxBg,
        lines: boxLines.map((bl) => ({
          runs: bl.segments[0].runs,
          fontSize: bl.fontSize,
          align: detectLineAlign(bl, pageW, marginLeft, marginRight)
        }))
      });
      i = j;
      continue;
    }

    // 3. SINGLE-COLUMN HEADING OR FLOWING PARAGRAPH (or inline tab-separated 1-row pair)
    const segs = line.segments;
    const allRuns = [];
    segs.forEach((s, idx) => {
      if (idx > 0) allRuns.push({ ...s.runs[0], str: '\t', isTab: true });
      allRuns.push(...s.runs);
    });

    const isHeading1 = line.fontSize >= bodySize * 1.42 && segs.length === 1;
    const isHeading2 = !isHeading1 && line.fontSize >= bodySize * 1.15 && segs.length === 1 && allRuns.every((r) => r.bold);
    const style = isHeading1 ? 'Heading1' : isHeading2 ? 'Heading2' : 'Normal';
    const align = segs.length === 1 ? detectLineAlign(line, pageW, marginLeft, marginRight) : 'left';
    const indentPt = align === 'left' ? Math.max(0, line.x - marginLeft) : 0;
    const lineText = allRuns.map((r) => r.str).join('').trim();
    const startsList = /^([•\-–*]|\d+[.)]|\[[\sxX]?\])\s/.test(lineText);

    // Try merging with previous paragraph ONLY if both are normal left-aligned flowing body lines with same indent & tight spacing
    const prevBlock = blocks[blocks.length - 1];
    const vGap = prevBlock ? (line.y - prevBlock.bottom) : 999;
    const canMerge =
      prevBlock &&
      prevBlock.type === 'paragraph' &&
      prevBlock.style === 'Normal' &&
      style === 'Normal' &&
      prevBlock.align === 'left' &&
      align === 'left' &&
      !startsList &&
      !prevBlock.hasTab &&
      segs.length === 1 &&
      Math.abs(prevBlock.indentPt - indentPt) < 8 &&
      vGap > -2 &&
      vGap < line.fontSize * 1.15 &&
      // Only merge if previous line actually ran close to the right margin (wrapped prose!)
      (prevBlock.maxRight - marginLeft) > contentW * 0.72;

    if (canMerge) {
      const lastPrevRun = prevBlock.runs[prevBlock.runs.length - 1];
      if (lastPrevRun && !lastPrevRun.str.endsWith(' ')) lastPrevRun.str += ' ';
      prevBlock.runs.push(...allRuns);
      prevBlock.bottom = line.bottom;
      prevBlock.maxRight = Math.max(prevBlock.maxRight, line.right);
    } else {
      blocks.push({
        type: 'paragraph',
        y: line.y,
        bottom: line.bottom,
        maxRight: line.right,
        style,
        align,
        indentPt,
        hasTab: segs.length > 1,
        runs: allRuns
      });
    }
    i++;
  }

  // Merge embedded PDF images into vertical flow order
  for (const img of pg.embeddedImages || []) {
    blocks.push({ type: 'image', y: img.y, bottom: img.y + img.h, img });
  }
  blocks.sort((a, b) => a.y - b.y);

  return { pageW, pageH, marginLeft, marginRight, marginTop, marginBottom, contentW, blocks };
}

function detectLineAlign(line, pageW, marginLeft, marginRight) {
  const contentW = Math.max(100, pageW - marginLeft - marginRight);
  const lineW = line.right - line.x;
  const lineCenter = (line.x + line.right) / 2;
  const pageCenter = pageW / 2;
  if (lineW < contentW * 0.78 && Math.abs(lineCenter - pageCenter) <= 26 && line.x > marginLeft + 28) {
    return 'center';
  }
  if (line.x > marginLeft + contentW * 0.48 && (pageW - marginRight - line.right) <= 32) {
    return 'right';
  }
  return 'left';
}

function buildRunXml(run, { forceSizeHalfPt = null } = {}) {
  const sz = forceSizeHalfPt || Math.max(14, Math.min(96, Math.round((run.fontSize || 11) * 2)));
  const font = escapeXml(run.fontFamily || 'Arial');
  const col = cleanHex6(run.colorHex, '141414');
  const rPr = `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>${run.bold ? '<w:b/>' : ''}${run.italic ? '<w:i/>' : ''}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/><w:color w:val="${col}"/></w:rPr>`;
  if (run.isTab) return `<w:r>${rPr}<w:tab/></w:r>`;
  return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(run.str)}</w:t></w:r>`;
}

function buildInlineImageDrawingXml(rId, docPrId, name, cxEmu, cyEmu) {
  return `<w:drawing>
    <wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0">
      <wp:extent cx="${cxEmu}" cy="${cyEmu}"/>
      <wp:docPr id="${docPrId}" name="${escapeXml(name)}"/>
      <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
          <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
            <pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${escapeXml(name)}"/><pic:cNvPicPr/></pic:nvPicPr>
            <pic:blipFill>
              <a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${rId}"/>
              <a:stretch><a:fillRect/></a:stretch>
            </pic:blipFill>
            <pic:spPr>
              <a:xfrm><a:off x="0" y="0"/><a:ext cx="${cxEmu}" cy="${cyEmu}"/></a:xfrm>
              <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
            </pic:spPr>
          </pic:pic>
        </a:graphicData>
      </a:graphic>
    </wp:inline>
  </w:drawing>`;
}

function buildAnchoredBackgroundXml(rId, docPrId, name, cxEmu, cyEmu) {
  return `<w:drawing>
    <wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="100" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1">
      <wp:simplePos x="0" y="0"/>
      <wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH>
      <wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>
      <wp:extent cx="${cxEmu}" cy="${cyEmu}"/>
      <wp:effectExtent l="0" t="0" r="0" b="0"/>
      <wp:wrapNone/>
      <wp:docPr id="${docPrId}" name="${escapeXml(name)}"/>
      <wp:cNvGraphicFramePr/>
      <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
          <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
            <pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${escapeXml(name)}"/><pic:cNvPicPr/></pic:nvPicPr>
            <pic:blipFill>
              <a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${rId}"/>
              <a:stretch><a:fillRect/></a:stretch>
            </pic:blipFill>
            <pic:spPr>
              <a:xfrm><a:off x="0" y="0"/><a:ext cx="${cxEmu}" cy="${cyEmu}"/></a:xfrm>
              <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
            </pic:spPr>
          </pic:pic>
        </a:graphicData>
      </a:graphic>
    </wp:anchor>
  </w:drawing>`;
}

function buildAnchoredTextboxXml(docPrId, seg, pageW) {
  const xPt = Math.max(0, seg.x - 1);
  const yPt = Math.max(0, seg.y - 1.5);
  // Give slight extra width headroom (+14pt) so Word's font metrics never accidentally wrap a 1-line label
  const wPt = Math.min(pageW - xPt, Math.max(24, (seg.right - seg.x) + 16));
  const hPt = Math.max(seg.fontSize * 1.38, (seg.bottom - seg.y) + 4);

  const xEmu = Math.round(xPt * PT_TO_EMU);
  const yEmu = Math.round(yPt * PT_TO_EMU);
  const cxEmu = Math.max(9525, Math.round(wPt * PT_TO_EMU));
  const cyEmu = Math.max(9525, Math.round(hPt * PT_TO_EMU));

  const runsXml = seg.runs.map((r) => buildRunXml(r)).join('');
  const innerP = `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>${runsXml}</w:p>`;

  return `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
    <mc:Choice Requires="wps">
      <w:drawing>
        <wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${251658240 + docPrId}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">
          <wp:simplePos x="0" y="0"/>
          <wp:positionH relativeFrom="page"><wp:posOffset>${xEmu}</wp:posOffset></wp:positionH>
          <wp:positionV relativeFrom="page"><wp:posOffset>${yEmu}</wp:posOffset></wp:positionV>
          <wp:extent cx="${cxEmu}" cy="${cyEmu}"/>
          <wp:effectExtent l="0" t="0" r="0" b="0"/>
          <wp:wrapNone/>
          <wp:docPr id="${docPrId}" name="TextBox ${docPrId}"/>
          <wp:cNvGraphicFramePr/>
          <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
            <a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
              <wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">
                <wps:cNvSpPr txBox="1"/>
                <wps:spPr>
                  <a:xfrm><a:off x="0" y="0"/><a:ext cx="${cxEmu}" cy="${cyEmu}"/></a:xfrm>
                  <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
                  <a:noFill/>
                  <a:ln><a:noFill/></a:ln>
                </wps:spPr>
                <wps:txbx>
                  <w:txbxContent>${innerP}</w:txbxContent>
                </wps:txbx>
                <wps:bodyPr rot="0" wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t">
                  <a:spAutoFit/>
                </wps:bodyPr>
              </wps:wsp>
            </a:graphicData>
          </a:graphic>
        </wp:anchor>
      </w:drawing>
    </mc:Choice>
    <mc:Fallback>
      <w:pict>
        <v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="tb_${docPrId}" style="position:absolute;margin-left:${xPt.toFixed(1)}pt;margin-top:${yPt.toFixed(1)}pt;width:${wPt.toFixed(1)}pt;height:${hPt.toFixed(1)}pt;z-index:${10 + docPrId};mso-position-horizontal-relative:page;mso-position-vertical-relative:page" filled="f" stroked="f">
          <v:textbox inset="0,0,0,0"><w:txbxContent>${innerP}</w:txbxContent></v:textbox>
        </v:shape>
      </w:pict>
    </mc:Fallback>
  </mc:AlternateContent>`;
}

/**
 * Generates an iLovePDF-grade Microsoft Word .docx Uint8Array from extracted PDF pages.
 * @param {Array} extractedPages
 * @param {'flowing' | 'exact' | 'visual' | 'editable'} mode
 */
export function buildDocxFromPdfPages(extractedPages, mode = 'flowing') {
  const effectiveMode = mode === 'editable' ? 'flowing' : mode;
  const bodyChunks = [];
  const relItems = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
  ];
  const zipEntries = [];
  let hasJpg = false;
  let docPrCounter = 10;
  let mediaCounter = 1;

  const firstPg = extractedPages[0] || { width: 595.28, height: 841.89 };
  const pgWTwips = Math.round((Number(firstPg.width) || 595.28) * PT_TO_TWIP);
  const pgHTwips = Math.round((Number(firstPg.height) || 841.89) * PT_TO_TWIP);
  const orientAttr = pgWTwips > pgHTwips ? ' w:orient="landscape"' : '';

  let finalMargins = { top: 960, right: 960, bottom: 960, left: 960 };

  extractedPages.forEach((pg, pIdx) => {
    const pageW = Number(pg.width) || 595.28;
    const pageH = Number(pg.height) || 841.89;

    // ---------------------------------------------------------
    // MODE A: EXACT PIXEL-PERFECT EDITABLE TEXTBOXES
    // ---------------------------------------------------------
    if (effectiveMode === 'exact') {
      finalMargins = { top: 0, right: 0, bottom: 0, left: 0 };
      const runs = [];
      if (pIdx > 0) runs.push('<w:r><w:br w:type="page"/></w:r>');

      if (pg.bgImageJpegBytes) {
        hasJpg = true;
        const rId = `rIdImg${mediaCounter++}`;
        const mediaName = `bg_page${pIdx + 1}.jpeg`;
        zipEntries.push({ name: `word/media/${mediaName}`, data: pg.bgImageJpegBytes });
        relItems.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${mediaName}"/>`);
        const cx = Math.round(pageW * PT_TO_EMU);
        const cy = Math.round(pageH * PT_TO_EMU);
        runs.push(`<w:r>${buildAnchoredBackgroundXml(rId, docPrCounter++, mediaName, cx, cy)}</w:r>`);
      }

      const lines = buildStructuredLines(pg.textItems || []);
      for (const ln of lines) {
        for (const seg of ln.segments) {
          runs.push(`<w:r>${buildAnchoredTextboxXml(docPrCounter++, seg, pageW)}</w:r>`);
        }
      }

      bodyChunks.push(`<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>${runs.join('')}</w:p>`);
      return;
    }

    // ---------------------------------------------------------
    // MODE B: FULL-PAGE VISUAL SNAPSHOTS
    // ---------------------------------------------------------
    if (effectiveMode === 'visual' && pg.imageJpegBytes) {
      finalMargins = { top: 360, right: 360, bottom: 360, left: 360 };
      if (pIdx > 0) bodyChunks.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      hasJpg = true;
      const rId = `rIdImg${mediaCounter++}`;
      const mediaName = `page${pIdx + 1}.jpeg`;
      zipEntries.push({ name: `word/media/${mediaName}`, data: pg.imageJpegBytes });
      relItems.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${mediaName}"/>`);

      const maxW = Math.round((pageW - 36) * PT_TO_EMU);
      const maxH = Math.round((pageH - 36) * PT_TO_EMU);
      const aspect = (pg.imgPxW || pageW) / Math.max(1, pg.imgPxH || pageH);
      let cx = maxW;
      let cy = Math.round(cx / aspect);
      if (cy > maxH) { cy = maxH; cx = Math.round(cy * aspect); }

      bodyChunks.push(`<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0"/></w:pPr><w:r>${buildInlineImageDrawingXml(rId, docPrCounter++, mediaName, cx, cy)}</w:r></w:p>`);
      return;
    }

    // ---------------------------------------------------------
    // MODE C: SMART FLOWING DOCUMENT (TABLES + BANNERS + COLORS + IMAGES)
    // ---------------------------------------------------------
    if (pIdx > 0) bodyChunks.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    const layout = analyzePageLayout(pg);
    if (pIdx === 0) {
      finalMargins = {
        top: Math.round(layout.marginTop * PT_TO_TWIP),
        right: Math.round(layout.marginRight * PT_TO_TWIP),
        bottom: Math.round(layout.marginBottom * PT_TO_TWIP),
        left: Math.round(layout.marginLeft * PT_TO_TWIP)
      };
    }

    if (!layout.blocks.length) {
      bodyChunks.push('<w:p><w:r><w:t>[Blank or scanned page — try Exact Layout or Page Images mode]</w:t></w:r></w:p>');
      return;
    }

    let prevBottom = layout.marginTop;
    const totalContentTwips = Math.round((layout.contentW || 495) * PT_TO_TWIP);

    for (const blk of layout.blocks) {
      const gapPt = Math.max(0, Math.min(48, blk.y - prevBottom));
      const beforeTwips = Math.round(gapPt * PT_TO_TWIP);

      if (blk.type === 'banner') {
        const fill = cleanHex6(blk.bgHex, 'FFF7D6');
        const innerPs = blk.lines.map((ln, lIdx) => {
          const jc = ln.align !== 'left' ? `<w:jc w:val="${ln.align}"/>` : '';
          const sp = `<w:spacing w:before="${lIdx === 0 ? 0 : 40}" w:after="${lIdx === blk.lines.length - 1 ? 0 : 40}"/>`;
          return `<w:p><w:pPr>${jc}${sp}</w:pPr>${ln.runs.map((r) => buildRunXml(r)).join('')}</w:p>`;
        }).join('');

        bodyChunks.push(`
          <w:tbl>
            <w:tblPr>
              <w:tblW w:w="${totalContentTwips}" w:type="dxa"/>
              <w:tblBorders>
                <w:top w:val="single" w:sz="10" w:space="0" w:color="141414"/>
                <w:left w:val="single" w:sz="10" w:space="0" w:color="141414"/>
                <w:bottom w:val="single" w:sz="10" w:space="0" w:color="141414"/>
                <w:right w:val="single" w:sz="10" w:space="0" w:color="141414"/>
              </w:tblBorders>
              <w:tblCellMar>
                <w:top w:w="140" w:type="dxa"/><w:bottom w:w="140" w:type="dxa"/>
                <w:left w:w="180" w:type="dxa"/><w:right w:w="180" w:type="dxa"/>
              </w:tblCellMar>
            </w:tblPr>
            <w:tblGrid><w:gridCol w:w="${totalContentTwips}"/></w:tblGrid>
            <w:tr>
              <w:tc>
                <w:tcPr>
                  <w:tcW w:w="${totalContentTwips}" w:type="dxa"/>
                  <w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>
                </w:tcPr>
                ${innerPs}
              </w:tc>
            </w:tr>
          </w:tbl>`);
        // Tiny spacer paragraph after table so Word doesn't merge adjacent tables
        bodyChunks.push('<w:p><w:pPr><w:spacing w:before="0" w:after="60"/></w:pPr></w:p>');
        prevBottom = blk.bottom;
        continue;
      }

      if (blk.type === 'table') {
        const colTwips = blk.colWidthsPt.map((w) => Math.max(500, Math.round(w * PT_TO_TWIP)));
        const tblTotalTwips = colTwips.reduce((a, b) => a + b, 0);
        const gridXml = colTwips.map((cw) => `<w:gridCol w:w="${cw}"/>`).join('');
        const bordersXml = blk.bordered
          ? `<w:tblBorders>
              <w:top w:val="single" w:sz="6" w:space="0" w:color="3F3F46"/>
              <w:left w:val="single" w:sz="4" w:space="0" w:color="D4D4D8"/>
              <w:bottom w:val="single" w:sz="6" w:space="0" w:color="3F3F46"/>
              <w:right w:val="single" w:sz="4" w:space="0" w:color="D4D4D8"/>
              <w:insideH w:val="single" w:sz="4" w:space="0" w:color="D4D4D8"/>
              <w:insideV w:val="single" w:sz="4" w:space="0" w:color="E4E4E7"/>
            </w:tblBorders>`
          : `<w:tblBorders>
              <w:top w:val="none"/><w:left w:val="none"/><w:bottom w:val="none"/>
              <w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/>
            </w:tblBorders>`;

        const rowsXml = blk.rows.map((row) => {
          const tcs = row.cells.map((cell, cIdx) => {
            const shd = cell.bgHex ? `<w:shd w:val="clear" w:color="auto" w:fill="${cleanHex6(cell.bgHex, 'F4F4F5')}"/>` : '';
            const jc = cell.align !== 'left' ? `<w:jc w:val="${cell.align}"/>` : '';
            const runsXml = cell.runs.length ? cell.runs.map((r) => buildRunXml(r)).join('') : '<w:r><w:t></w:t></w:r>';
            return `<w:tc>
              <w:tcPr><w:tcW w:w="${colTwips[cIdx]}" w:type="dxa"/>${shd}</w:tcPr>
              <w:p><w:pPr>${jc}<w:spacing w:before="20" w:after="20"/></w:pPr>${runsXml}</w:p>
            </w:tc>`;
          }).join('');
          return `<w:tr>${tcs}</w:tr>`;
        }).join('');

        bodyChunks.push(`
          <w:tbl>
            <w:tblPr>
              <w:tblW w:w="${tblTotalTwips}" w:type="dxa"/>
              ${bordersXml}
              <w:tblCellMar>
                <w:top w:w="70" w:type="dxa"/><w:bottom w:w="70" w:type="dxa"/>
                <w:left w:w="90" w:type="dxa"/><w:right w:w="90" w:type="dxa"/>
              </w:tblCellMar>
            </w:tblPr>
            <w:tblGrid>${gridXml}</w:tblGrid>
            ${rowsXml}
          </w:tbl>`);
        bodyChunks.push('<w:p><w:pPr><w:spacing w:before="0" w:after="60"/></w:pPr></w:p>');
        prevBottom = blk.bottom;
        continue;
      }

      if (blk.type === 'image' && blk.img?.jpegBytes) {
        hasJpg = true;
        const rId = `rIdImg${mediaCounter++}`;
        const mediaName = `embed_${mediaCounter}.jpeg`;
        zipEntries.push({ name: `word/media/${mediaName}`, data: blk.img.jpegBytes });
        relItems.push(`<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${mediaName}"/>`);
        const maxW = Math.round((layout.contentW || 495) * PT_TO_EMU);
        const cx = Math.min(maxW, Math.max(9525, Math.round(blk.img.w * PT_TO_EMU)));
        const cy = Math.max(9525, Math.round(cx * (blk.img.h / Math.max(1, blk.img.w))));
        bodyChunks.push(`<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="${beforeTwips}" w:after="80"/></w:pPr><w:r>${buildInlineImageDrawingXml(rId, docPrCounter++, mediaName, cx, cy)}</w:r></w:p>`);
        prevBottom = blk.bottom;
        continue;
      }

      if (blk.type === 'paragraph') {
        const pStyle = blk.style !== 'Normal' ? `<w:pStyle w:val="${blk.style}"/>` : '';
        const jc = blk.align !== 'left' ? `<w:jc w:val="${blk.align}"/>` : '';
        const ind = blk.indentPt > 8 ? `<w:ind w:left="${Math.round(blk.indentPt * PT_TO_TWIP)}"/>` : '';
        const spacing = `<w:spacing w:before="${Math.min(600, beforeTwips)}" w:after="60"/>`;
        const runsXml = blk.runs.map((r) => buildRunXml(r)).join('');
        bodyChunks.push(`<w:p><w:pPr>${pStyle}${jc}${ind}${spacing}</w:pPr>${runsXml}</w:p>`);
        prevBottom = blk.bottom;
      }
    }
  });

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"
  xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"
  xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
  xmlns:v="urn:schemas-microsoft-com:vml"
  mc:Ignorable="wps">
  <w:body>
    ${bodyChunks.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="${pgWTwips}" w:h="${pgHTwips}"${orientAttr}/>
      <w:pgMar w:top="${finalMargins.top}" w:right="${finalMargins.right}" w:bottom="${finalMargins.bottom}" w:left="${finalMargins.left}" w:header="360" w:footer="360" w:gutter="0"/>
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
// 2. WORD (.docx) -> PARSED BLOCKS -> RICH PDF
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
          const tcPr = directChildrenByLocal(tc, 'tcPr')[0];
          const shdEl = tcPr ? directChildrenByLocal(tcPr, 'shd')[0] : null;
          const fillRaw = shdEl ? getWAttr(shdEl, 'fill') : null;
          const fillHex = fillRaw && /^[0-9A-Fa-f]{6}$/.test(fillRaw) && fillRaw.toUpperCase() !== 'FFFFFF' ? `#${fillRaw}` : null;
          const cellTexts = directChildrenByLocal(tc, 'p').map((pe) => extractParagraph(pe).text.trim()).filter(Boolean);
          cells.push({ text: cellTexts.join('\n'), fillHex });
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
 * Wraps styled inline runs into visual lines, preserving mixed bold/italic/color inside the same line!
 */
function wrapStyledRuns(runs, pickFont, baseSize, maxWidth, cleanText) {
  const tokens = [];
  for (const r of runs) {
    const cleaned = cleanText(r.text);
    const parts = cleaned.split(/(\n|\s+)/);
    for (const part of parts) {
      if (!part) continue;
      if (part === '\n') {
        tokens.push({ newline: true });
      } else {
        const font = pickFont(r.bold, r.italic);
        const size = r.fontSize || baseSize;
        tokens.push({
          text: part,
          isSpace: /^\s+$/.test(part),
          font,
          size,
          color: r.color || null,
          width: font.widthOfTextAtSize(part, size)
        });
      }
    }
  }

  const lines = [];
  let curLine = [];
  let curW = 0;

  for (const tok of tokens) {
    if (tok.newline) {
      lines.push({ items: curLine, width: curW });
      curLine = [];
      curW = 0;
      continue;
    }
    if (tok.isSpace && curLine.length === 0) continue;
    if (curW + tok.width > maxWidth && curLine.length > 0 && !tok.isSpace) {
      // Trim trailing space
      while (curLine.length && curLine[curLine.length - 1].isSpace) {
        curW -= curLine.pop().width;
      }
      lines.push({ items: curLine, width: curW });
      curLine = [tok];
      curW = tok.width;
    } else {
      curLine.push(tok);
      curW += tok.width;
    }
  }
  if (curLine.length) {
    while (curLine.length && curLine[curLine.length - 1].isSpace) curW -= curLine.pop().width;
    if (curLine.length) lines.push({ items: curLine, width: curW });
  }
  return lines;
}

export async function convertDocxToPdfBytes(docxBytes, { pageSize = 'A4', margin = 52, toWinAnsiSafe, hexToPdfRgb } = {}) {
  const PDFLib = window.PDFLib;
  const blocks = await parseDocxToBlocks(docxBytes);
  const doc = await PDFLib.PDFDocument.create();
  const fontReg = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const fontItalic = await doc.embedFont(PDFLib.StandardFonts.HelveticaOblique);
  const fontBI = await doc.embedFont(PDFLib.StandardFonts.HelveticaBoldOblique);

  const pickFont = (b, it) => (b && it ? fontBI : b ? fontBold : it ? fontItalic : fontReg);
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
      const cellPad = 6;
      const fSize = 9.5;
      for (let rIdx = 0; rIdx < blk.rows.length; rIdx++) {
        const row = blk.rows[rIdx];
        const cellLines = row.map((cell) => {
          const txt = typeof cell === 'string' ? cell : cell.text;
          return wrapWordsToLines(cleanText(txt), rIdx === 0 ? fontBold : fontReg, fSize, colW - cellPad * 2);
        });
        const maxLines = Math.max(...cellLines.map((cl) => cl.length), 1);
        const rowH = maxLines * (fSize * 1.38) + cellPad * 2;
        ensureSpace(rowH + 4);

        for (let cIdx = 0; cIdx < colCount; cIdx++) {
          const cx = m + cIdx * colW;
          const cellObj = row[cIdx];
          const fillHex = typeof cellObj === 'object' ? cellObj?.fillHex : null;
          const fillColor = fillHex && hexToPdfRgb
            ? hexToPdfRgb(fillHex)
            : (rIdx === 0 ? PDFLib.rgb(0.95, 0.94, 0.99) : undefined);

          page.drawRectangle({
            x: cx,
            y: cursorY - rowH,
            width: colW,
            height: rowH,
            color: fillColor,
            borderColor: PDFLib.rgb(0.25, 0.25, 0.28),
            borderWidth: 0.75
          });
          const lines = cellLines[cIdx] || [];
          const useFont = rIdx === 0 ? fontBold : fontReg;
          lines.forEach((ln, lIdx) => {
            page.drawText(ln, {
              x: cx + cellPad,
              y: cursorY - cellPad - fSize - lIdx * (fSize * 1.34),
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
      const baseSize = blk.level === 1 ? 18 : blk.level === 2 ? 14.5 : blk.level === 3 ? 12.5 : 11;
      const indent = blk.isList ? 16 : 0;
      const styledRuns = blk.runs.map((r) => ({
        ...r,
        bold: blk.level > 0 ? true : r.bold,
        fontSize: blk.level > 0 ? baseSize : (r.fontSize || baseSize)
      }));
      if (blk.isList && styledRuns.length) {
        styledRuns.unshift({ text: '* ', bold: true, italic: false, fontSize: baseSize, color: null });
      }

      const lines = wrapStyledRuns(styledRuns, pickFont, baseSize, contentW - indent, cleanText);
      const maxSize = Math.max(...styledRuns.map((r) => r.fontSize || baseSize), baseSize);
      const lineH = maxSize * 1.4;

      if (blk.level > 0) cursorY -= 6;
      for (const ln of lines) {
        ensureSpace(lineH);
        let drawX = m + indent;
        if (blk.align === 'center') drawX = m + (contentW - ln.width) / 2;
        else if (blk.align === 'right') drawX = pw - m - ln.width;

        for (const tok of ln.items) {
          const col = tok.color && hexToPdfRgb ? hexToPdfRgb(tok.color) : PDFLib.rgb(0.08, 0.08, 0.08);
          page.drawText(tok.text, {
            x: drawX,
            y: cursorY - maxSize,
            size: tok.size,
            font: tok.font,
            color: col
          });
          drawX += tok.width;
        }
        cursorY -= lineH;
      }
      cursorY -= blk.level > 0 ? 7 : 5;
    }
  }

  return { pdfBytes: await doc.save(), blockCount: blocks.length, pageCount: doc.getPageCount() };
}
