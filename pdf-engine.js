// Local PDF.js + pdf-lib engine (100% static & offline, served from ./vendor/)
import * as pdfjsLib from './vendor/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;

const PDFLib = window.PDFLib;

export const MAX_PDF_BYTES = 100 * 1024 * 1024; // 100 MB safety cap
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024; // 25 MB safety cap
export const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export const FONT_CATALOG = [
  // Standard PDF Vector Fonts
  { id: 'Helvetica', label: 'Helvetica (PDF Sans)', css: 'Helvetica, Arial, sans-serif', group: 'Standard PDF', isStandard: true },
  { id: 'Times', label: 'Times New Roman (PDF Serif)', css: '"Times New Roman", Georgia, serif', group: 'Standard PDF', isStandard: true },
  { id: 'Courier', label: 'Courier New (PDF Mono)', css: '"Courier New", Courier, monospace', group: 'Standard PDF', isStandard: true },
  // Modern Sans
  { id: 'Plus Jakarta Sans', label: 'Plus Jakarta Sans', css: '"Plus Jakarta Sans", sans-serif', group: 'Modern Sans', isStandard: false },
  { id: 'Inter', label: 'Inter', css: '"Inter", sans-serif', group: 'Modern Sans', isStandard: false },
  { id: 'Space Grotesk', label: 'Space Grotesk', css: '"Space Grotesk", sans-serif', group: 'Modern Sans', isStandard: false },
  { id: 'Montserrat', label: 'Montserrat', css: '"Montserrat", sans-serif', group: 'Modern Sans', isStandard: false },
  // Editorial Serif
  { id: 'Playfair Display', label: 'Playfair Display', css: '"Playfair Display", Georgia, serif', group: 'Editorial Serif', isStandard: false },
  { id: 'Merriweather', label: 'Merriweather', css: '"Merriweather", Georgia, serif', group: 'Editorial Serif', isStandard: false },
  { id: 'Lora', label: 'Lora', css: '"Lora", Georgia, serif', group: 'Editorial Serif', isStandard: false },
  // Display, Mono & Script
  { id: 'Oswald', label: 'Oswald (Condensed)', css: '"Oswald", sans-serif', group: 'Display & Script', isStandard: false },
  { id: 'JetBrains Mono', label: 'JetBrains Mono', css: '"JetBrains Mono", monospace', group: 'Display & Script', isStandard: false },
  { id: 'Caveat', label: 'Caveat (Handwriting)', css: '"Caveat", cursive', group: 'Display & Script', isStandard: false },
  { id: 'Dancing Script', label: 'Dancing Script (Cursive)', css: '"Dancing Script", cursive', group: 'Display & Script', isStandard: false }
];

export function getFontMeta(fontFamily) {
  return FONT_CATALOG.find((f) => f.id === fontFamily) || FONT_CATALOG[0];
}

export function getFontCss(fontFamily) {
  return getFontMeta(fontFamily).css;
}

function renderWebFontTextToPng(obj) {
  const scale = 4; // Ultra-sharp 288 DPI raster for crisp custom web fonts in PDF
  const fontSize = Number(obj.fontSize) || 14;
  const lineHeight = fontSize * 1.24;
  const fontCss = getFontCss(obj.fontFamily);
  const fontWeight = obj.bold ? '700' : '400';
  const fontStyle = obj.italic ? 'italic' : 'normal';
  const rawLines = String(obj.text || '').split('\n');
  const align = obj.align || 'left';

  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  mCtx.font = `${fontStyle} ${fontWeight} ${fontSize}px ${fontCss}`;

  // Wrap lines cleanly if user resized box width explicitly
  const targetBoxW = Math.max(30, Number(obj.w) || 80);
  const wrappedLines = [];
  for (const raw of rawLines) {
    if (!raw) { wrappedLines.push(''); continue; }
    if (mCtx.measureText(raw).width + 8 <= targetBoxW || !obj.customWidth) {
      wrappedLines.push(raw);
      continue;
    }
    const words = raw.split(/\s+/);
    let cur = words[0] || '';
    for (let i = 1; i < words.length; i++) {
      const next = `${cur} ${words[i]}`;
      if (mCtx.measureText(next).width + 8 <= targetBoxW) {
        cur = next;
      } else {
        wrappedLines.push(cur);
        cur = words[i];
      }
    }
    wrappedLines.push(cur);
  }

  const maxLineW = Math.max(...wrappedLines.map((l) => mCtx.measureText(l).width), 10);
  const ptW = Math.max(targetBoxW, Math.ceil(maxLineW + 10));
  const ptH = Math.max(Math.ceil(wrappedLines.length * lineHeight + 6), Math.ceil(fontSize * 1.35));

  const c = document.createElement('canvas');
  c.width = Math.max(4, Math.ceil(ptW * scale));
  c.height = Math.max(4, Math.ceil(ptH * scale));
  const ctx = c.getContext('2d');
  ctx.scale(scale, scale);

  if (obj.bgFill && obj.bgFill !== 'transparent') {
    ctx.fillStyle = obj.bgFill;
    ctx.fillRect(0, 0, ptW, ptH);
  }

  ctx.font = `${fontStyle} ${fontWeight} ${fontSize}px ${fontCss}`;
  ctx.fillStyle = obj.color || '#141414';
  ctx.textBaseline = 'top';

  wrappedLines.forEach((line, idx) => {
    const lw = ctx.measureText(line).width;
    let x = 3;
    if (align === 'center') x = (ptW - lw) / 2;
    else if (align === 'right') x = ptW - lw - 3;
    const y = 2 + idx * lineHeight;
    ctx.fillText(line, x, y);
    if (obj.underline && line.trim()) {
      ctx.fillRect(x, y + fontSize * 1.04, lw, Math.max(1, fontSize * 0.07));
    }
  });

  return { dataUrl: c.toDataURL('image/png'), ptW, ptH };
}

export function isSafeImageDataUrl(value) {
  return typeof value === 'string' && /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/.test(value);
}

export function sanitizeExternalUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function validatePdfBytes(uint8Array) {
  if (!(uint8Array instanceof Uint8Array) || uint8Array.length < 5) {
    throw new Error('Invalid or empty PDF file.');
  }
  if (uint8Array.length > MAX_PDF_BYTES) {
    throw new Error('PDF exceeds the 100 MB browser safety limit.');
  }
  // Check for %PDF- magic header within the first 1024 bytes (per PDF spec)
  const head = new TextDecoder('ascii').decode(uint8Array.subarray(0, Math.min(1024, uint8Array.length)));
  if (!head.includes('%PDF-')) {
    throw new Error('File is not a valid PDF document (missing %PDF- header).');
  }
}

export function validateImageFile(file) {
  if (!file) throw new Error('No image selected.');
  if (!ALLOWED_IMAGE_MIMES.has(file.type)) {
    throw new Error('Only PNG, JPG, and WebP images are allowed (SVG blocked for security).');
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error('Image exceeds the 25 MB safety limit.');
  }
}

export function formatBytes(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function hexToRgbNorm(hex) {
  const clean = String(hex || '#141414').replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  return {
    r: ((num >> 16) & 255) / 255,
    g: ((num >> 8) & 255) / 255,
    b: (num & 255) / 255
  };
}

export function hexToPdfRgb(hex) {
  const { r, g, b } = hexToRgbNorm(hex);
  return PDFLib.rgb(r, g, b);
}

export function toWinAnsiSafe(text) {
  return String(text || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2013/g, '-')
    .replace(/\u2014/g, '--')
    .replace(/\u2026/g, '...')
    .replace(/\u2022/g, '*')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, '');
}

export async function createBlankPdfBytes(preset = 'A4') {
  const doc = await PDFLib.PDFDocument.create();
  const dims = preset === 'LETTER' ? [612, 792] : [595.28, 841.89];
  doc.addPage(dims);
  return await doc.save();
}

export async function generateSamplePdfBytes() {
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const pdfDoc = await PDFDocument.create();
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);

  const p1 = pdfDoc.addPage([595.28, 841.89]);
  const { width, height } = p1.getSize();

  p1.drawRectangle({ x: 36, y: height - 115, width: width - 72, height: 78, color: rgb(1, 0.85, 0.30), borderColor: rgb(0.08, 0.08, 0.08), borderWidth: 2 });
  p1.drawText('PDFBITE STUDIO — SERVICE AGREEMENT & INVOICE', { x: 54, y: height - 68, size: 17, font: fontBold, color: rgb(0.08, 0.08, 0.08) });
  p1.drawText('Document #PB-2026-0042  |  100% Static Local Sample PDF  |  Click any text to edit in-place', { x: 54, y: height - 92, size: 10, font: fontRegular, color: rgb(0.18, 0.18, 0.2) });

  p1.drawText('Client Details', { x: 42, y: height - 155, size: 13, font: fontBold, color: rgb(0.08, 0.08, 0.08) });
  p1.drawText('Customer Name: Acme Rail Express Sdn. Bhd.', { x: 42, y: height - 178, size: 11, font: fontRegular });
  p1.drawText('Project Title: Onboard Offline PDF Workflow Upgrade', { x: 42, y: height - 196, size: 11, font: fontRegular });
  p1.drawText('Contact Email: ops@railbite.local', { x: 42, y: height - 214, size: 11, font: fontRegular });
  p1.drawText('Due Date: December 15, 2026', { x: 350, y: height - 178, size: 11, font: fontRegular });
  p1.drawText('Status: DRAFT (Pending Signature)', { x: 350, y: height - 196, size: 11, font: fontBold, color: rgb(0.85, 0.25, 0.18) });

  p1.drawRectangle({ x: 42, y: height - 270, width: width - 84, height: 26, color: rgb(0.95, 0.93, 1), borderColor: rgb(0.08, 0.08, 0.08), borderWidth: 1.2 });
  p1.drawText('Item Description', { x: 52, y: height - 261, size: 10.5, font: fontBold });
  p1.drawText('Qty', { x: 360, y: height - 261, size: 10.5, font: fontBold });
  p1.drawText('Unit Price', { x: 415, y: height - 261, size: 10.5, font: fontBold });
  p1.drawText('Total', { x: 495, y: height - 261, size: 10.5, font: fontBold });

  const rows = [
    ['Local PDF Editor Engine & Offline Viewer', '1', 'RM 1,200.00', 'RM 1,200.00'],
    ['Interactive Forms, Signatures & Whiteout Suite', '1', 'RM 850.00', 'RM 850.00'],
    ['Page Organizer, Merge & Watermark Toolkit', '1', 'RM 450.00', 'RM 450.00']
  ];
  rows.forEach((row, idx) => {
    const y = height - 298 - idx * 28;
    p1.drawLine({ start: { x: 42, y: y - 8 }, end: { x: width - 42, y: y - 8 }, thickness: 0.7, color: rgb(0.82, 0.82, 0.85) });
    p1.drawText(row[0], { x: 52, y, size: 10.5, font: fontRegular });
    p1.drawText(row[1], { x: 366, y, size: 10.5, font: fontMono });
    p1.drawText(row[2], { x: 415, y, size: 10.5, font: fontMono });
    p1.drawText(row[3], { x: 495, y, size: 10.5, font: fontMono });
  });

  p1.drawText('Grand Total: RM 2,500.00', { x: 392, y: height - 398, size: 13, font: fontBold });

  p1.drawText('Try Editing This Sample Page:', { x: 42, y: height - 450, size: 13, font: fontBold });
  const tips = [
    '1. Select the TEXT tool and click "Acme Rail Express" above to edit existing PDF text in-place.',
    '2. Use FIND & REPLACE to swap "DRAFT" with "APPROVED" across every page instantly.',
    '3. Try WHITEOUT over confidential notes, HIGHLIGHT key clauses, or drop a SHAPE / LINK.',
    '4. Open SIGN to draw or type your signature and place it in the approval box below.',
    '5. Add FORM checkboxes or text inputs, then hit "Apply Changes" to download the real PDF.'
  ];
  tips.forEach((line, idx) => {
    p1.drawText(line, { x: 48, y: height - 474 - idx * 20, size: 10.2, font: fontRegular, color: rgb(0.22, 0.22, 0.25) });
  });

  p1.drawRectangle({ x: 42, y: 120, width: 240, height: 92, color: rgb(0.99, 0.99, 0.97), borderColor: rgb(0.08, 0.08, 0.08), borderWidth: 1.2 });
  p1.drawText('Authorized Signature:', { x: 52, y: 192, size: 10, font: fontBold });
  p1.drawLine({ start: { x: 54, y: 145 }, end: { x: 266, y: 145 }, thickness: 1, color: rgb(0.4, 0.4, 0.45) });
  p1.drawText('Sign here using the Sign tool', { x: 54, y: 130, size: 8.5, font: fontRegular, color: rgb(0.5, 0.5, 0.55) });

  p1.drawRectangle({ x: 312, y: 120, width: 240, height: 92, color: rgb(0.99, 0.99, 0.97), borderColor: rgb(0.08, 0.08, 0.08), borderWidth: 1.2 });
  p1.drawText('Approval Date & Stamp:', { x: 322, y: 192, size: 10, font: fontBold });
  p1.drawLine({ start: { x: 324, y: 145 }, end: { x: 536, y: 145 }, thickness: 1, color: rgb(0.4, 0.4, 0.45) });
  p1.drawText('Add a date or checkmark stamp', { x: 324, y: 130, size: 8.5, font: fontRegular, color: rgb(0.5, 0.5, 0.55) });

  p1.drawText('Page 1 of 2 — Generated 100% locally in your browser by PDFBite', { x: 165, y: 40, size: 9, font: fontRegular, color: rgb(0.45, 0.45, 0.5) });

  const p2 = pdfDoc.addPage([595.28, 841.89]);
  p2.drawRectangle({ x: 36, y: height - 95, width: width - 72, height: 54, color: rgb(0.29, 0.87, 0.50), borderColor: rgb(0.08, 0.08, 0.08), borderWidth: 2 });
  p2.drawText('PAGE 2 — TERMS, PRIVACY & PAGE ORGANIZER TEST', { x: 54, y: height - 74, size: 15, font: fontBold });

  p2.drawText('100% Local Processing Guarantee', { x: 42, y: height - 140, size: 13, font: fontBold });
  p2.drawText('All PDF rendering, text replacement, signing, merging, splitting, and exporting occur locally.', { x: 42, y: height - 164, size: 10.5, font: fontRegular });
  p2.drawText('No files are uploaded to third-party servers. Status: DRAFT copy for local verification.', { x: 42, y: height - 182, size: 10.5, font: fontRegular });

  p2.drawText('Confidential Notes (Try Whiteout Tool Here):', { x: 42, y: height - 230, size: 12, font: fontBold });
  p2.drawRectangle({ x: 42, y: height - 295, width: width - 84, height: 52, color: rgb(1, 0.91, 0.89), borderColor: rgb(0.08, 0.08, 0.08), borderWidth: 1 });
  p2.drawText('INTERNAL CODE: RAIL-9102-SECRET  |  BUDGET CAP: RM 99,000', { x: 54, y: height - 274, size: 11, font: fontMono });

  p2.drawText('Quick Form Checklist (Use Forms Tool to add Checkboxes):', { x: 42, y: height - 345, size: 12, font: fontBold });
  p2.drawText('[   ]  Reviewed invoice totals and local vault storage', { x: 52, y: height - 372, size: 11, font: fontRegular });
  p2.drawText('[   ]  Verified signature and whiteout redaction', { x: 52, y: height - 394, size: 11, font: fontRegular });
  p2.drawText('[   ]  Ready to export final PDF document', { x: 52, y: height - 416, size: 11, font: fontRegular });

  p2.drawText('Page 2 of 2 — Try rotating, duplicating, or reordering this page in Organize Pages', { x: 130, y: 40, size: 9, font: fontRegular, color: rgb(0.45, 0.45, 0.5) });

  return await pdfDoc.save();
}

export async function loadPdfJsDocument(uint8Array) {
  validatePdfBytes(uint8Array);
  // Clone bytes because pdf.js transfers the ArrayBuffer to its worker
  const copy = new Uint8Array(uint8Array);
  const loadingTask = pdfjsLib.getDocument({
    data: copy,
    isEvalSupported: false,
    enableScripting: false,
    cMapUrl: new URL('./vendor/cmaps/', import.meta.url).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('./vendor/standard_fonts/', import.meta.url).href
  });
  return await loadingTask.promise;
}

export async function renderPageToCanvas(pdfJsDoc, pageModel, canvas, scale = 1.15) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  if (pageModel.sourceIndex === null) {
    // Blank newly inserted page
    const isSwapped = pageModel.rotation === 90 || pageModel.rotation === 270;
    const ptW = isSwapped ? pageModel.baseHeight : pageModel.baseWidth;
    const ptH = isSwapped ? pageModel.baseWidth : pageModel.baseHeight;
    const cssW = Math.round(ptW * scale);
    const cssH = Math.round(ptH * scale);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, cssW, cssH);
    return { ptW, ptH, cssW, cssH, textItems: [] };
  }

  const pdfPage = await pdfJsDoc.getPage(pageModel.sourceIndex + 1);
  const effectiveRotation = ((pdfPage.rotate || 0) + (pageModel.rotation || 0)) % 360;
  const vp1 = pdfPage.getViewport({ scale: 1, rotation: effectiveRotation });
  const vp = pdfPage.getViewport({ scale, rotation: effectiveRotation });

  const cssW = Math.round(vp.width);
  const cssH = Math.round(vp.height);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cssW, cssH);

  await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;

  // Extract existing text items in 1.0x visual PDF points (top-left origin)
  const textContent = await pdfPage.getTextContent();
  const textItems = [];
  for (let i = 0; i < textContent.items.length; i++) {
    const item = textContent.items[i];
    if (!item.str || !item.str.trim()) continue;
    const tx = pdfjsLib.Util.transform(vp1.transform, item.transform);
    const fontHeight = Math.max(8, Math.hypot(tx[2], tx[3]) || Math.abs(item.height) || 12);
    const width = Math.max(8, (item.width || item.str.length * fontHeight * 0.52));
    const x = tx[4];
    const baselineY = tx[5];
    const y = baselineY - fontHeight * 0.85;
    textItems.push({
      id: `txt-${pageModel.uid}-${i}`,
      str: item.str,
      x,
      y,
      w: width,
      h: fontHeight * 1.18,
      fontSize: Math.round(fontHeight * 10) / 10,
      fontName: item.fontName || ''
    });
  }

  return {
    ptW: vp1.width,
    ptH: vp1.height,
    cssW,
    cssH,
    textItems
  };
}

function getStandardFontKey(fontFamily, bold, italic) {
  const f = (fontFamily || 'Helvetica').toLowerCase();
  if (f.includes('times') || f.includes('serif')) {
    if (bold && italic) return PDFLib.StandardFonts.TimesRomanBoldItalic;
    if (bold) return PDFLib.StandardFonts.TimesRomanBold;
    if (italic) return PDFLib.StandardFonts.TimesRomanItalic;
    return PDFLib.StandardFonts.TimesRoman;
  }
  if (f.includes('courier') || f.includes('mono')) {
    if (bold && italic) return PDFLib.StandardFonts.CourierBoldOblique;
    if (bold) return PDFLib.StandardFonts.CourierBold;
    if (italic) return PDFLib.StandardFonts.CourierOblique;
    return PDFLib.StandardFonts.Courier;
  }
  if (bold && italic) return PDFLib.StandardFonts.HelveticaBoldOblique;
  if (bold) return PDFLib.StandardFonts.HelveticaBold;
  if (italic) return PDFLib.StandardFonts.HelveticaOblique;
  return PDFLib.StandardFonts.Helvetica;
}

async function dataUrlToBytes(dataUrl) {
  if (!isSafeImageDataUrl(dataUrl)) {
    throw new Error('Blocked unsupported or unsafe image data URL.');
  }
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1).replace(/\s+/g, '');
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function normalizeImageToPngBytes(dataUrl) {
  if (!isSafeImageDataUrl(dataUrl)) {
    throw new Error('Blocked unsupported or unsafe image data URL.');
  }
  return await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth || img.width || 200;
      c.height = img.naturalHeight || img.height || 100;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      c.toBlob(async (blob) => {
        if (!blob) return reject(new Error('Image conversion failed.'));
        resolve(new Uint8Array(await blob.arrayBuffer()));
      }, 'image/png');
    };
    img.onerror = () => reject(new Error('Failed to load embedded image.'));
    img.src = dataUrl;
  });
}

function addLinkAnnotation(pdfDoc, outPage, rect, linkObj, outPages) {
  const { PDFName, PDFString, PDFArray } = PDFLib;
  const ctx = pdfDoc.context;
  let annotDict;

  if (linkObj.linkType === 'page') {
    const targetIdx = Math.max(0, Math.min(outPages.length - 1, (Number(linkObj.targetPage) || 1) - 1));
    const targetRef = outPages[targetIdx].ref;
    annotDict = ctx.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: rect,
      Border: [0, 0, 0],
      Dest: [targetRef, PDFName.of('Fit')]
    });
  } else {
    const safeUrl = sanitizeExternalUrl(linkObj.url);
    if (!safeUrl) return; // Silently skip unsafe/non-http(s)/mailto links
    annotDict = ctx.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: rect,
      Border: [0, 0, 0],
      A: {
        Type: 'Action',
        S: 'URI',
        URI: PDFString.of(safeUrl)
      }
    });
  }

  const annotRef = ctx.register(annotDict);
  let annots = outPage.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (!annots) {
    annots = ctx.obj([]);
    outPage.node.set(PDFName.of('Annots'), annots);
  }
  annots.push(annotRef);
}

/**
 * Compiles the source PDF + page operations (reorder, rotate, blank, duplicate, delete)
 * + all editor objects (text, whiteout, shapes, drawings, highlights, images, signatures,
 * clickable links, AcroForm inputs & checkboxes) into a real standards-compliant PDF Uint8Array.
 */
export async function compileEditedPdf(sourceBytes, pages, objectsByPage, options = {}) {
  const srcDoc = sourceBytes ? await PDFLib.PDFDocument.load(sourceBytes, { ignoreEncryption: true }) : null;
  const outDoc = await PDFLib.PDFDocument.create();
  const fontCache = new Map();
  const imgCache = new Map();

  async function getFont(fontFamily, bold, italic) {
    const key = getStandardFontKey(fontFamily, bold, italic);
    if (!fontCache.has(key)) {
      fontCache.set(key, await outDoc.embedFont(key));
    }
    return fontCache.get(key);
  }

  async function getEmbeddedImage(dataUrl) {
    if (imgCache.has(dataUrl)) return imgCache.get(dataUrl);
    let embedded;
    if (dataUrl.startsWith('data:image/jpeg') || dataUrl.startsWith('data:image/jpg')) {
      embedded = await outDoc.embedJpg(await dataUrlToBytes(dataUrl));
    } else if (dataUrl.startsWith('data:image/png')) {
      embedded = await outDoc.embedPng(await dataUrlToBytes(dataUrl));
    } else {
      embedded = await outDoc.embedPng(await normalizeImageToPngBytes(dataUrl));
    }
    imgCache.set(dataUrl, embedded);
    return embedded;
  }

  const outPages = [];

  // Pass 1: Create / copy / orient all pages in final order
  for (const p of pages) {
    let outPage;
    if (p.sourceIndex === null || !srcDoc) {
      const swapped = p.rotation === 90 || p.rotation === 270;
      const w = swapped ? p.baseHeight : p.baseWidth;
      const h = swapped ? p.baseWidth : p.baseHeight;
      outPage = outDoc.addPage([w, h]);
    } else {
      const srcPage = srcDoc.getPage(p.sourceIndex);
      const origRot = ((srcPage.getRotation().angle || 0) % 360 + 360) % 360;
      const effRot = (origRot + (p.rotation || 0)) % 360;
      const pageObjs = objectsByPage[p.uid] || [];

      if (effRot === 0) {
        const [copied] = await outDoc.copyPages(srcDoc, [p.sourceIndex]);
        outPage = outDoc.addPage(copied);
      } else if (pageObjs.length === 0) {
        const [copied] = await outDoc.copyPages(srcDoc, [p.sourceIndex]);
        copied.setRotation(PDFLib.degrees(effRot));
        outPage = outDoc.addPage(copied);
      } else {
        // Embed rotated page upright so user annotations align 1:1
        const { width: W, height: H } = srcPage.getSize();
        const embedded = await outDoc.embedPage(srcPage);
        if (effRot === 90) {
          outPage = outDoc.addPage([H, W]);
          outPage.drawPage(embedded, { x: 0, y: W, rotate: PDFLib.degrees(-90) });
        } else if (effRot === 180) {
          outPage = outDoc.addPage([W, H]);
          outPage.drawPage(embedded, { x: W, y: H, rotate: PDFLib.degrees(180) });
        } else {
          outPage = outDoc.addPage([H, W]);
          outPage.drawPage(embedded, { x: H, y: 0, rotate: PDFLib.degrees(90) });
        }
      }
    }
    outPages.push(outPage);
  }

  const form = outDoc.getForm();
  let formFieldCounter = 1;

  // Pass 2: Bake every overlay object onto its page
  for (let idx = 0; idx < pages.length; idx++) {
    const p = pages[idx];
    const outPage = outPages[idx];
    const { width: pageW, height: pageH } = outPage.getSize();
    const objs = objectsByPage[p.uid] || [];

    for (const obj of objs) {
      const opacity = obj.opacity !== undefined ? Number(obj.opacity) : 1;

      if (obj.type === 'whiteout') {
        const pdfY = pageH - obj.y - obj.h;
        outPage.drawRectangle({
          x: obj.x,
          y: pdfY,
          width: obj.w,
          height: obj.h,
          color: hexToPdfRgb(obj.fill || '#FFFFFF'),
          borderColor: obj.bordered ? hexToPdfRgb('#141414') : undefined,
          borderWidth: obj.bordered ? 1 : 0,
          opacity
        });
      } else if (obj.type === 'highlight') {
        const pdfY = pageH - obj.y - obj.h;
        outPage.drawRectangle({
          x: obj.x,
          y: pdfY,
          width: obj.w,
          height: obj.h,
          color: hexToPdfRgb(obj.color || '#FFD84D'),
          opacity: obj.opacity ?? 0.38
        });
      } else if (obj.type === 'strike' || obj.type === 'underline') {
        const yLine = obj.type === 'strike'
          ? pageH - (obj.y + obj.h * 0.5)
          : pageH - (obj.y + obj.h - 1.5);
        outPage.drawLine({
          start: { x: obj.x, y: yLine },
          end: { x: obj.x + obj.w, y: yLine },
          thickness: Number(obj.strokeWidth) || 2,
          color: hexToPdfRgb(obj.color || '#FF6B57'),
          opacity
        });
      } else if (obj.type === 'rect') {
        const pdfY = pageH - obj.y - obj.h;
        outPage.drawRectangle({
          x: obj.x,
          y: pdfY,
          width: obj.w,
          height: obj.h,
          color: obj.fill && obj.fill !== 'transparent' ? hexToPdfRgb(obj.fill) : undefined,
          borderColor: hexToPdfRgb(obj.stroke || '#141414'),
          borderWidth: Number(obj.strokeWidth) || 2,
          opacity
        });
      } else if (obj.type === 'ellipse') {
        outPage.drawEllipse({
          x: obj.x + obj.w / 2,
          y: pageH - (obj.y + obj.h / 2),
          xScale: obj.w / 2,
          yScale: obj.h / 2,
          color: obj.fill && obj.fill !== 'transparent' ? hexToPdfRgb(obj.fill) : undefined,
          borderColor: hexToPdfRgb(obj.stroke || '#141414'),
          borderWidth: Number(obj.strokeWidth) || 2,
          opacity
        });
      } else if (obj.type === 'line' || obj.type === 'arrow') {
        const sx = obj.x1;
        const sy = pageH - obj.y1;
        const ex = obj.x2;
        const ey = pageH - obj.y2;
        const color = hexToPdfRgb(obj.stroke || '#141414');
        const thickness = Number(obj.strokeWidth) || 2.5;
        outPage.drawLine({ start: { x: sx, y: sy }, end: { x: ex, y: ey }, thickness, color, opacity });

        if (obj.type === 'arrow') {
          const angle = Math.atan2(ey - sy, ex - sx);
          const headLen = Math.max(9, thickness * 4.2);
          const a1 = angle + Math.PI * 0.82;
          const a2 = angle - Math.PI * 0.82;
          outPage.drawLine({
            start: { x: ex, y: ey },
            end: { x: ex + Math.cos(a1) * headLen, y: ey + Math.sin(a1) * headLen },
            thickness,
            color,
            opacity
          });
          outPage.drawLine({
            start: { x: ex, y: ey },
            end: { x: ex + Math.cos(a2) * headLen, y: ey + Math.sin(a2) * headLen },
            thickness,
            color,
            opacity
          });
        }
      } else if (obj.type === 'draw' && Array.isArray(obj.points) && obj.points.length > 1) {
        const color = hexToPdfRgb(obj.color || '#141414');
        const thickness = Number(obj.strokeWidth) || 2.5;
        for (let i = 1; i < obj.points.length; i++) {
          const a = obj.points[i - 1];
          const b = obj.points[i];
          outPage.drawLine({
            start: { x: a.x, y: pageH - a.y },
            end: { x: b.x, y: pageH - b.y },
            thickness,
            color,
            opacity
          });
        }
      } else if (obj.type === 'text') {
        const fontSize = Number(obj.fontSize) || 14;
        const fontMeta = getFontMeta(obj.fontFamily);
        const lineHeight = fontSize * 1.24;
        const align = obj.align || 'left';

        // If user clicked existing PDF text and MOVED it, cover its original location cleanly
        if (obj.origBox) {
          outPage.drawRectangle({
            x: obj.origBox.x - 2,
            y: pageH - obj.origBox.y - obj.origBox.h - 1,
            width: obj.origBox.w + 4,
            height: obj.origBox.h + 2,
            color: hexToPdfRgb('#FFFFFF')
          });
        }

        const safeLines = toWinAnsiSafe(obj.text || '').split('\n');
        const hasNonWinAnsi = /[^\x09\x0A\x0D\x20-\xFF]/.test(String(obj.text || ''));

        if (fontMeta.isStandard && !hasNonWinAnsi) {
          const font = await getFont(obj.fontFamily, obj.bold, obj.italic);
          const boxW = Math.max(obj.w || 60, ...safeLines.map((ln) => font.widthOfTextAtSize(ln, fontSize) + 6));
          const boxH = Math.max(obj.h || fontSize * 1.35, safeLines.length * lineHeight + 4);

          if (obj.bgFill && obj.bgFill !== 'transparent') {
            outPage.drawRectangle({
              x: obj.x - 2,
              y: pageH - obj.y - boxH + 2,
              width: boxW + 4,
              height: boxH,
              color: hexToPdfRgb(obj.bgFill)
            });
          }

          const color = hexToPdfRgb(obj.color || '#141414');
          safeLines.forEach((line, lineIdx) => {
            if (!line) return;
            const lw = font.widthOfTextAtSize(line, fontSize);
            let drawX = obj.x + 2;
            if (align === 'center') drawX = obj.x + (boxW - lw) / 2;
            else if (align === 'right') drawX = obj.x + boxW - lw - 2;
            const drawY = pageH - obj.y - fontSize * 0.88 - lineIdx * lineHeight;
            outPage.drawText(line, {
              x: drawX,
              y: drawY,
              size: fontSize,
              font,
              color,
              opacity
            });
            if (obj.underline) {
              outPage.drawLine({
                start: { x: drawX, y: drawY - Math.max(1.2, fontSize * 0.1) },
                end: { x: drawX + lw, y: drawY - Math.max(1.2, fontSize * 0.1) },
                thickness: Math.max(0.8, fontSize * 0.065),
                color,
                opacity
              });
            }
          });
        } else {
          // Custom Web Font or full Unicode: draw invisible searchable text + ultra-sharp 4x PNG visual
          const fallbackFont = await getFont('Helvetica', obj.bold, obj.italic);
          safeLines.forEach((line, lineIdx) => {
            if (!line) return;
            outPage.drawText(line, {
              x: obj.x + 2,
              y: pageH - obj.y - fontSize * 0.88 - lineIdx * lineHeight,
              size: fontSize,
              font: fallbackFont,
              color: hexToPdfRgb(obj.color || '#141414'),
              opacity: 0
            });
          });
          const rendered = renderWebFontTextToPng(obj);
          const embedded = await getEmbeddedImage(rendered.dataUrl);
          outPage.drawImage(embedded, {
            x: obj.x,
            y: pageH - obj.y - rendered.ptH,
            width: rendered.ptW,
            height: rendered.ptH,
            opacity
          });
        }
      } else if (obj.type === 'note') {
        const pdfY = pageH - obj.y - obj.h;
        outPage.drawRectangle({
          x: obj.x,
          y: pdfY,
          width: obj.w,
          height: obj.h,
          color: hexToPdfRgb('#FFD84D'),
          borderColor: hexToPdfRgb('#141414'),
          borderWidth: 1.5
        });
        const font = await getFont('Helvetica', false, false);
        const safeText = toWinAnsiSafe(obj.text || 'Note');
        outPage.drawText(safeText.slice(0, 140), {
          x: obj.x + 6,
          y: pageH - obj.y - 14,
          size: 9.5,
          font,
          maxWidth: Math.max(20, obj.w - 12),
          lineHeight: 12,
          color: hexToPdfRgb('#141414')
        });
      } else if ((obj.type === 'image' || obj.type === 'signature') && obj.dataUrl) {
        const embedded = await getEmbeddedImage(obj.dataUrl);
        outPage.drawImage(embedded, {
          x: obj.x,
          y: pageH - obj.y - obj.h,
          width: obj.w,
          height: obj.h,
          opacity
        });
      } else if (obj.type === 'stamp') {
        const color = hexToPdfRgb(obj.color || '#141414');
        const cx = obj.x + obj.w / 2;
        const cy = pageH - (obj.y + obj.h / 2);
        const s = Math.min(obj.w, obj.h) * 0.38;
        if (obj.stampKind === 'check') {
          outPage.drawLine({ start: { x: cx - s, y: cy }, end: { x: cx - s * 0.25, y: cy - s * 0.75 }, thickness: 2.5, color });
          outPage.drawLine({ start: { x: cx - s * 0.25, y: cy - s * 0.75 }, end: { x: cx + s, y: cy + s * 0.85 }, thickness: 2.5, color });
        } else if (obj.stampKind === 'cross') {
          outPage.drawLine({ start: { x: cx - s, y: cy - s }, end: { x: cx + s, y: cy + s }, thickness: 2.5, color });
          outPage.drawLine({ start: { x: cx - s, y: cy + s }, end: { x: cx + s, y: cy - s }, thickness: 2.5, color });
        } else {
          outPage.drawCircle({ x: cx, y: cy, size: s * 0.75, color });
        }
      } else if (obj.type === 'badge_stamp') {
        const pdfY = pageH - obj.y - obj.h;
        const borderCol = hexToPdfRgb(obj.color || '#16A34A');
        const bgCol = obj.bgFill && obj.bgFill !== 'transparent' ? hexToPdfRgb(obj.bgFill) : undefined;
        outPage.drawRectangle({
          x: obj.x,
          y: pdfY,
          width: obj.w,
          height: obj.h,
          color: bgCol,
          borderColor: borderCol,
          borderWidth: 2.2,
          opacity
        });
        outPage.drawRectangle({
          x: obj.x + 3,
          y: pdfY + 3,
          width: Math.max(4, obj.w - 6),
          height: Math.max(4, obj.h - 6),
          borderColor: borderCol,
          borderWidth: 0.9,
          opacity
        });
        const label = toWinAnsiSafe(obj.label || 'APPROVED').toUpperCase();
        const font = await getFont('Helvetica', true, false);
        const maxFont = Math.min(24, Math.max(9, obj.h * 0.44));
        const textWAtMax = font.widthOfTextAtSize(label, maxFont) || 1;
        const fitSize = Math.min(maxFont, ((obj.w - 16) / textWAtMax) * maxFont);
        const finalSize = Math.max(8, fitSize);
        const finalW = font.widthOfTextAtSize(label, finalSize);
        outPage.drawText(label, {
          x: obj.x + (obj.w - finalW) / 2,
          y: pdfY + (obj.h - finalSize * 0.72) / 2,
          size: finalSize,
          font,
          color: borderCol,
          opacity
        });
      } else if (obj.type === 'form_text') {
        const fieldName = `${(obj.fieldName || 'field').replace(/[^a-zA-Z0-9_]/g, '_')}_${formFieldCounter++}`;
        const tf = form.createTextField(fieldName);
        if (obj.multiline) tf.enableMultiline();
        if (obj.value) tf.setText(toWinAnsiSafe(obj.value));
        tf.addToPage(outPage, {
          x: obj.x,
          y: pageH - obj.y - obj.h,
          width: obj.w,
          height: obj.h,
          borderWidth: 1,
          borderColor: hexToPdfRgb('#0284C7'),
          backgroundColor: hexToPdfRgb('#F0F9FF')
        });
      } else if (obj.type === 'form_checkbox') {
        const fieldName = `${(obj.fieldName || 'checkbox').replace(/[^a-zA-Z0-9_]/g, '_')}_${formFieldCounter++}`;
        const cb = form.createCheckBox(fieldName);
        cb.addToPage(outPage, {
          x: obj.x,
          y: pageH - obj.y - obj.h,
          width: obj.w,
          height: obj.h,
          borderWidth: 1.2,
          borderColor: hexToPdfRgb('#141414'),
          backgroundColor: hexToPdfRgb('#FFFFFF')
        });
        if (obj.checked) cb.check();
      } else if (obj.type === 'link') {
        const rect = [obj.x, pageH - obj.y - obj.h, obj.x + obj.w, pageH - obj.y];
        addLinkAnnotation(outDoc, outPage, rect, obj, outPages);
      }
    }
  }

  if (options.flattenForms) {
    try {
      form.flatten();
    } catch { /* ignore if no form fields */ }
  }

  if (options.stripMetadata) {
    outDoc.setTitle('');
    outDoc.setAuthor('');
    outDoc.setSubject('');
    outDoc.setKeywords([]);
    outDoc.setProducer('');
    outDoc.setCreator('');
  }

  return await outDoc.save();
}

// =========================================================
// TOOLKIT OPERATIONS (MERGE / SPLIT / IMG->PDF / WATERMARK)
// =========================================================

export async function mergePdfBuffers(buffers) {
  const merged = await PDFLib.PDFDocument.create();
  for (const buf of buffers) {
    const src = await PDFLib.PDFDocument.load(buf, { ignoreEncryption: true });
    const indices = src.getPageIndices();
    const copied = await merged.copyPages(src, indices);
    copied.forEach((p) => merged.addPage(p));
  }
  return await merged.save();
}

export function parsePageRanges(rangeStr, totalPages) {
  const result = [];
  const parts = String(rangeStr || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    const m = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      let a = Math.max(1, Math.min(totalPages, Number(m[1])));
      let b = Math.max(1, Math.min(totalPages, Number(m[2])));
      const step = a <= b ? 1 : -1;
      for (let i = a; step > 0 ? i <= b : i >= b; i += step) {
        result.push(i - 1);
      }
    } else if (/^\d+$/.test(part)) {
      const n = Number(part);
      if (n >= 1 && n <= totalPages) result.push(n - 1);
    }
  }
  return result;
}

export async function extractPdfPages(sourceBytes, zeroBasedIndices) {
  const src = await PDFLib.PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const out = await PDFLib.PDFDocument.create();
  const valid = zeroBasedIndices.filter((i) => i >= 0 && i < src.getPageCount());
  if (!valid.length) throw new Error('No valid pages selected for extraction.');
  const copied = await out.copyPages(src, valid);
  copied.forEach((p) => out.addPage(p));
  return await out.save();
}

export async function imagesToPdfBytes(imageItems, pageSize = 'A4', margin = 24) {
  const doc = await PDFLib.PDFDocument.create();
  const m = Math.max(0, Number(margin) || 0);

  for (const item of imageItems) {
    let embedded;
    if (item.dataUrl.startsWith('data:image/jpeg') || item.dataUrl.startsWith('data:image/jpg')) {
      embedded = await doc.embedJpg(await dataUrlToBytes(item.dataUrl));
    } else if (item.dataUrl.startsWith('data:image/png')) {
      embedded = await doc.embedPng(await dataUrlToBytes(item.dataUrl));
    } else {
      embedded = await doc.embedPng(await normalizeImageToPngBytes(item.dataUrl));
    }

    const iw = embedded.width;
    const ih = embedded.height;

    if (pageSize === 'FIT') {
      const page = doc.addPage([iw + m * 2, ih + m * 2]);
      page.drawImage(embedded, { x: m, y: m, width: iw, height: ih });
    } else {
      const [pw, ph] = pageSize === 'LETTER' ? [612, 792] : [595.28, 841.89];
      const page = doc.addPage([pw, ph]);
      const availW = pw - m * 2;
      const availH = ph - m * 2;
      const ratio = Math.min(availW / iw, availH / ih, 1);
      const dw = iw * ratio;
      const dh = ih * ratio;
      page.drawImage(embedded, {
        x: (pw - dw) / 2,
        y: (ph - dh) / 2,
        width: dw,
        height: dh
      });
    }
  }

  return await doc.save();
}

export async function applyWatermarkAndPageNumbers(sourceBytes, {
  watermarkText = '',
  opacity = 0.2,
  color = '#FF6B57',
  pageNumPos = 'bottom-center'
}) {
  const doc = await PDFLib.PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const fontBold = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const fontReg = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const pages = doc.getPages();
  const total = pages.length;
  const safeWm = toWinAnsiSafe(watermarkText).trim();
  const wmColor = hexToPdfRgb(color);
  const wmOpacity = Math.max(0.05, Math.min(0.85, Number(opacity) || 0.2));

  pages.forEach((page, i) => {
    const { width, height } = page.getSize();

    if (safeWm) {
      const size = Math.max(28, Math.min(64, Math.round(width / Math.max(8, safeWm.length * 0.72))));
      const textW = fontBold.widthOfTextAtSize(safeWm, size);
      page.drawText(safeWm, {
        x: (width - textW * 0.72) / 2,
        y: height * 0.42,
        size,
        font: fontBold,
        color: wmColor,
        opacity: wmOpacity,
        rotate: PDFLib.degrees(38)
      });
    }

    if (pageNumPos && pageNumPos !== 'none') {
      const label = pageNumPos === 'bottom-right'
        ? `${i + 1} / ${total}`
        : pageNumPos === 'top-right'
          ? `Page ${i + 1}`
          : `Page ${i + 1} of ${total}`;
      const size = 10;
      const lw = fontReg.widthOfTextAtSize(label, size);
      let x = (width - lw) / 2;
      let y = 20;
      if (pageNumPos === 'bottom-right') { x = width - lw - 28; y = 20; }
      if (pageNumPos === 'top-right') { x = width - lw - 28; y = height - 28; }
      page.drawText(label, { x, y, size, font: fontReg, color: PDFLib.rgb(0.25, 0.25, 0.28) });
    }
  });

  return await doc.save();
}

export async function readPdfMetadata(sourceBytes) {
  validatePdfBytes(sourceBytes);
  const doc = await PDFLib.PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  return {
    title: doc.getTitle() || '',
    author: doc.getAuthor() || '',
    subject: doc.getSubject() || '',
    creator: doc.getCreator() || '',
    producer: doc.getProducer() || '',
    pageCount: doc.getPageCount()
  };
}

export async function updatePdfMetadata(sourceBytes, { title = '', author = '', subject = '', stripAll = false } = {}) {
  validatePdfBytes(sourceBytes);
  const doc = await PDFLib.PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  if (stripAll) {
    doc.setTitle('');
    doc.setAuthor('');
    doc.setSubject('');
    doc.setKeywords([]);
    doc.setCreator('');
    doc.setProducer('');
  } else {
    doc.setTitle(toWinAnsiSafe(title));
    doc.setAuthor(toWinAnsiSafe(author));
    doc.setSubject(toWinAnsiSafe(subject));
  }
  return await doc.save();
}

export async function compressPdfBytes(sourceBytes, { scale = 1.4, quality = 0.72, onProgress } = {}) {
  validatePdfBytes(sourceBytes);
  const pdfJsDoc = await loadPdfJsDocument(sourceBytes);
  const outDoc = await PDFLib.PDFDocument.create();
  const q = Math.max(0.35, Math.min(0.95, Number(quality) || 0.72));
  const s = Math.max(0.8, Math.min(2.5, Number(scale) || 1.4));

  for (let p = 1; p <= pdfJsDoc.numPages; p++) {
    if (onProgress) onProgress(p, pdfJsDoc.numPages);
    const page = await pdfJsDoc.getPage(p);
    const vp1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: s });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;

    const jpgDataUrl = canvas.toDataURL('image/jpeg', q);
    const jpgBytes = await dataUrlToBytes(jpgDataUrl);
    const embedded = await outDoc.embedJpg(jpgBytes);
    const outPage = outDoc.addPage([vp1.width, vp1.height]);
    outPage.drawImage(embedded, { x: 0, y: 0, width: vp1.width, height: vp1.height });
  }

  return await outDoc.save({ useObjectStreams: true });
}

function rgbToHex(r, g, b) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `${clamp(r)}${clamp(g)}${clamp(b)}`.toUpperCase();
}

function sampleSpanColors(imgData, imgW, imgH, xPt, yPt, wPt, hPt, scale) {
  const data = imgData.data;
  const pxAt = (px, py) => {
    const cx = Math.max(0, Math.min(imgW - 1, Math.round(px)));
    const cy = Math.max(0, Math.min(imgH - 1, Math.round(py)));
    const idx = (cy * imgW + cx) * 4;
    return [data[idx], data[idx + 1], data[idx + 2]];
  };

  const x0 = xPt * scale;
  const y0 = yPt * scale;
  const x1 = (xPt + wPt) * scale;
  const y1 = (yPt + hPt) * scale;

  // Sample 8 points around the perimeter just outside glyphs to determine true background color
  const bgSamples = [
    pxAt(x0 - 2, y0 - 1), pxAt(x1 + 2, y0 - 1),
    pxAt(x0 - 2, y1 + 1), pxAt(x1 + 2, y1 + 1),
    pxAt((x0 + x1) / 2, y0 - 2), pxAt((x0 + x1) / 2, y1 + 2),
    pxAt(x0 - 3, (y0 + y1) / 2), pxAt(x1 + 3, (y0 + y1) / 2)
  ];
  const medianChan = (ch) => {
    const arr = bgSamples.map((s) => s[ch]).sort((a, b) => a - b);
    return arr[Math.floor(arr.length / 2)];
  };
  const bgR = medianChan(0);
  const bgG = medianChan(1);
  const bgB = medianChan(2);

  // Sample interior pixels to find the strongest ink contrast against background
  const stepX = Math.max(1, Math.floor((x1 - x0) / 28));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 14));
  const candidates = [];
  for (let py = Math.max(0, Math.floor(y0)); py <= Math.min(imgH - 1, Math.ceil(y1)); py += stepY) {
    for (let px = Math.max(0, Math.floor(x0)); px <= Math.min(imgW - 1, Math.ceil(x1)); px += stepX) {
      const idx = (py * imgW + px) * 4;
      const r = data[idx], g = data[idx + 1], b = data[idx + 2];
      const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
      if (dist > 38) {
        candidates.push({ r, g, b, dist });
      }
    }
  }

  let fgR = 20, fgG = 20, fgB = 20;
  if (candidates.length > 0) {
    candidates.sort((a, b) => b.dist - a.dist);
    const top = candidates.slice(0, Math.max(1, Math.min(12, Math.ceil(candidates.length * 0.25))));
    fgR = top.reduce((s, c) => s + c.r, 0) / top.length;
    fgG = top.reduce((s, c) => s + c.g, 0) / top.length;
    fgB = top.reduce((s, c) => s + c.b, 0) / top.length;
  } else {
    // Fallback contrast if text was very thin
    const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
    if (bgLum < 120) { fgR = 255; fgG = 255; fgB = 255; }
  }

  const isBgWhite = bgR > 244 && bgG > 244 && bgB > 244;
  return {
    colorHex: rgbToHex(fgR, fgG, fgB),
    bgHex: isBgWhite ? null : rgbToHex(bgR, bgG, bgB),
    rawBgCss: `rgb(${bgR},${bgG},${bgB})`
  };
}

function mapPdfFontFamily(fontName, styleFamily) {
  const combined = `${fontName || ''} ${styleFamily || ''}`.toLowerCase();
  if (/courier|mono|consolas|fixed|code/i.test(combined)) return 'Courier New';
  if (/times|serif|georgia|garamond|cambria|palatino|merriweather|lora/i.test(combined) && !/sans/i.test(combined)) {
    return 'Times New Roman';
  }
  return 'Arial';
}

async function extractEmbeddedImagesFromPage(pdfPage, vp1) {
  const images = [];
  try {
    const opList = await pdfPage.getOperatorList();
    const OPS = pdfjsLib.OPS;
    const mul = (m1, m2) => [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
    ];

    const stack = [];
    let ctm = [1, 0, 0, 1, 0, 0];

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];
      if (fn === OPS.save) {
        stack.push([...ctm]);
      } else if (fn === OPS.restore) {
        ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.transform && args && args.length === 6) {
        ctm = mul(ctm, args);
      } else if (fn === OPS.paintImageXObject && args && args[0]) {
        const objName = args[0];
        let imgObj = null;
        try {
          imgObj = pdfPage.objs.has(objName) ? pdfPage.objs.get(objName) : null;
        } catch {
          imgObj = null;
        }
        if (!imgObj || (!imgObj.bitmap && !imgObj.data)) continue;

        const m = pdfjsLib.Util.transform(vp1.transform, ctm);
        const w = Math.hypot(m[0], m[1]);
        const h = Math.hypot(m[2], m[3]);
        if (w < 20 || h < 20) continue;

        const corners = [
          [m[4], m[5]],
          [m[0] + m[4], m[1] + m[5]],
          [m[2] + m[4], m[3] + m[5]],
          [m[0] + m[2] + m[4], m[1] + m[3] + m[5]]
        ];
        const x = Math.min(...corners.map((c) => c[0]));
        const y = Math.min(...corners.map((c) => c[1]));

        const c = document.createElement('canvas');
        c.width = imgObj.width || imgObj.bitmap?.width || 100;
        c.height = imgObj.height || imgObj.bitmap?.height || 100;
        const ctx = c.getContext('2d');
        if (imgObj.bitmap) {
          ctx.drawImage(imgObj.bitmap, 0, 0);
        } else if (imgObj.data) {
          const rgba = new Uint8ClampedArray(c.width * c.height * 4);
          if (imgObj.data.length === c.width * c.height * 4) {
            rgba.set(imgObj.data);
          } else if (imgObj.data.length === c.width * c.height * 3) {
            for (let p = 0, q = 0; p < imgObj.data.length; p += 3, q += 4) {
              rgba[q] = imgObj.data[p];
              rgba[q + 1] = imgObj.data[p + 1];
              rgba[q + 2] = imgObj.data[p + 2];
              rgba[q + 3] = 255;
            }
          } else {
            continue;
          }
          ctx.putImageData(new ImageData(rgba, c.width, c.height), 0, 0);
        }

        const jpegBytes = await dataUrlToBytes(c.toDataURL('image/jpeg', 0.88));
        images.push({ x, y, w, h, pxW: c.width, pxH: c.height, jpegBytes });
      }
    }
  } catch {
    // Non-fatal: continue without embedded images
  }
  return images;
}

export async function extractPdfPagesForDocx(sourceBytes, { mode = 'flowing', onProgress } = {}) {
  validatePdfBytes(sourceBytes);
  const pdfJsDoc = await loadPdfJsDocument(sourceBytes);
  const pages = [];

  for (let p = 1; p <= pdfJsDoc.numPages; p++) {
    if (onProgress) onProgress(p, pdfJsDoc.numPages);
    const pdfPage = await pdfJsDoc.getPage(p);
    const vp1 = pdfPage.getViewport({ scale: 1 });
    const renderScale = mode === 'flowing' ? 1.5 : 2.0;
    const vp = pdfPage.getViewport({ scale: renderScale });

    // Render page once to sample exact ink colors, box shading, and generate exact-mode background
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);

    const textContent = await pdfPage.getTextContent();
    const styles = textContent.styles || {};
    const textItems = [];

    for (let i = 0; i < textContent.items.length; i++) {
      const item = textContent.items[i];
      if (!item.str || !item.str.trim()) continue;
      const tx = pdfjsLib.Util.transform(vp1.transform, item.transform);
      const fontHeight = Math.max(7.5, Math.hypot(tx[2], tx[3]) || Math.abs(item.height) || 11);
      const width = Math.max(5, item.width || item.str.length * fontHeight * 0.5);
      const x = tx[4];
      const y = tx[5] - fontHeight * 0.86;
      const h = fontHeight * 1.18;

      // Resolve real font metadata via styles + commonObjs if available
      const st = styles[item.fontName] || {};
      let resolvedName = item.fontName || '';
      try {
        if (pdfPage.commonObjs && pdfPage.commonObjs.has(item.fontName)) {
          const fo = pdfPage.commonObjs.get(item.fontName);
          if (fo && fo.name) resolvedName = `${resolvedName} ${fo.name}`;
        }
      } catch { /* ignore */ }

      const sampled = sampleSpanColors(imgData, canvas.width, canvas.height, x, y, width, h, renderScale);

      textItems.push({
        str: item.str,
        x,
        y,
        w: width,
        h,
        fontSize: Math.round(fontHeight * 10) / 10,
        fontName: resolvedName,
        fontFamily: mapPdfFontFamily(resolvedName, st.fontFamily),
        bold: /bold|black|heavy|demi|semi|medium/i.test(resolvedName),
        italic: /italic|oblique/i.test(resolvedName),
        colorHex: sampled.colorHex,
        bgHex: sampled.bgHex,
        rawBgCss: sampled.rawBgCss
      });
    }

    let imageJpegBytes = null;
    let bgImageJpegBytes = null;
    let embeddedImages = [];
    const imgPxW = canvas.width;
    const imgPxH = canvas.height;

    if (mode === 'visual') {
      imageJpegBytes = await dataUrlToBytes(canvas.toDataURL('image/jpeg', 0.88));
    } else if (mode === 'exact') {
      // Paint clean text-free background (preserves banners, borders, tables, lines & logos!)
      for (const ti of textItems) {
        ctx.fillStyle = ti.rawBgCss || '#FFFFFF';
        const padX = 2.0 * renderScale;
        const padY = 1.6 * renderScale;
        ctx.fillRect(
          Math.max(0, ti.x * renderScale - padX),
          Math.max(0, ti.y * renderScale - padY),
          ti.w * renderScale + padX * 2,
          ti.h * renderScale + padY * 2
        );
      }
      bgImageJpegBytes = await dataUrlToBytes(canvas.toDataURL('image/jpeg', 0.88));
    } else {
      embeddedImages = await extractEmbeddedImagesFromPage(pdfPage, vp1);
    }

    pages.push({
      pageNum: p,
      width: vp1.width,
      height: vp1.height,
      textItems,
      imageJpegBytes,
      bgImageJpegBytes,
      embeddedImages,
      imgPxW,
      imgPxH
    });
  }

  return pages;
}

export function triggerBlobDownload(bytes, filename, mime = 'application/pdf') {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'document.pdf';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
