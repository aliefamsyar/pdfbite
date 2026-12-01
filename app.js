import {
  createBlankPdfBytes,
  generateSamplePdfBytes,
  loadPdfJsDocument,
  renderPageToCanvas,
  compileEditedPdf,
  extractPdfPages,
  triggerBlobDownload,
  formatBytes,
  isSafeImageDataUrl,
  sanitizeExternalUrl,
  validatePdfBytes,
  validateImageFile,
  FONT_CATALOG,
  getFontCss
} from './pdf-engine.js';
import { initToolkitAndVault } from './toolkit.js';

const $ = (id) => document.getElementById(id);

// =========================================================
// APPLICATION STATE
// =========================================================
const state = {
  view: 'editor',
  filename: 'document.pdf',
  sourceBytes: null, // Uint8Array
  pdfJsDoc: null,
  zoom: 1.15,
  showThumbs: true,
  activePageUid: null,

  // Pages array: [{ uid, sourceIndex (0-based or null for blank), baseWidth, baseHeight, rotation (0|90|180|270), ptW, ptH, textItems }]
  pages: [],
  // Map of pageUid -> array of overlay objects
  objectsByPage: {},
  // Selected overlay object { pageUid, objId }
  selected: null,
  editingTextId: null,

  // Undo/redo stacks of serialized { pagesMeta, objectsByPage }
  history: [],
  historyIndex: -1,

  // Tool & contextual options
  activeTool: 'select',
  toolOpts: {
    fontFamily: 'Helvetica',
    fontSize: 14,
    bold: false,
    italic: false,
    underline: false,
    align: 'left',
    textColor: '#141414',
    textBg: 'transparent',

    formKind: 'text', // text | textarea | checkbox | check | cross | dot
    annotateMode: 'highlight', // highlight | strike | underline | draw | note
    annotateColor: '#FFD84D',
    annotateWidth: 3,

    shapeType: 'rect', // rect | ellipse | line | arrow
    shapeStroke: '#141414',
    shapeFill: 'transparent',
    shapeWidth: 2.5,

    whiteoutFill: '#FFFFFF',
    whiteoutBorder: false,

    stampPreset: 'APPROVED', // APPROVED | CONFIDENTIAL | DRAFT | PAID | DATE | CUSTOM
    stampCustomText: 'VERIFIED'
  },

  // Find & Replace state
  findMatches: [], // [{ pageUid, item }]
  findActiveIdx: 0,

  // Pending export bytes
  compiledBytes: null,
  editingLinkRef: null, // { pageUid, objId }

  // Organize page selection
  orgSelectedUids: new Set(),

  // Signature Studio state
  signMode: 'draw',
  signInkColor: '#141414',
  signTypeFont: "'Dancing Script', cursive",
  signUploadDataUrl: null,
  savedSignatures: loadSavedSignatures()
};

let uidCounter = 1;
const nextUid = (prefix = 'id') => `${prefix}-${Date.now().toString(36)}-${uidCounter++}`;

// =========================================================
// TOAST & VIEW NAVIGATION
// =========================================================
let toastTimer = null;
function showToast(msg, tone = 'info') {
  const el = $('toastBanner');
  el.textContent = msg;
  el.className = `pop-toast${tone === 'error' ? ' error' : tone === 'success' ? ' success' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3400);
}

function switchView(viewName) {
  state.view = viewName;
  document.querySelectorAll('.role-tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.view === viewName);
  });
  $('screenEditor').classList.toggle('hidden', viewName !== 'editor');
  $('screenOrganize').classList.toggle('hidden', viewName !== 'organize');
  $('screenToolkit').classList.toggle('hidden', viewName !== 'toolkit');
  $('screenVault').classList.toggle('hidden', viewName !== 'vault');

  if (viewName === 'organize') renderOrganizeGrid();
  if (viewName === 'vault') toolkitApi.refreshVault();
}

document.querySelectorAll('.role-tab').forEach((tab) => {
  tab.addEventListener('click', () => switchView(tab.dataset.view));
});

// =========================================================
// TOOLKIT & VAULT INITIALIZATION
// =========================================================
const toolkitApi = initToolkitAndVault({
  showToast,
  getActivePdfBytes: async () => {
    if (!state.pages.length) return null;
    return await compileEditedPdf(state.sourceBytes, state.pages, state.objectsByPage);
  },
  getActiveFilename: () => state.filename || 'document.pdf',
  openPdfInEditor: async (bytes, name) => {
    await loadPdfIntoEditor(bytes, name);
    switchView('editor');
  }
});

// =========================================================
// UNDO / REDO HISTORY
// =========================================================
function getTotalEditCount() {
  let count = 0;
  for (const uid of Object.keys(state.objectsByPage)) {
    count += (state.objectsByPage[uid] || []).length;
  }
  return count;
}

function captureSnapshot() {
  return JSON.stringify({
    pages: state.pages.map((p) => ({
      uid: p.uid,
      sourceIndex: p.sourceIndex,
      baseWidth: p.baseWidth,
      baseHeight: p.baseHeight,
      rotation: p.rotation
    })),
    objectsByPage: state.objectsByPage
  });
}

function pushHistory() {
  const snap = captureSnapshot();
  if (state.history[state.historyIndex] === snap) {
    updateBadges();
    return;
  }
  state.history = state.history.slice(0, state.historyIndex + 1);
  state.history.push(snap);
  if (state.history.length > 60) state.history.shift();
  state.historyIndex = state.history.length - 1;
  updateBadges();
}

async function restoreHistory(index) {
  if (index < 0 || index >= state.history.length) return;
  state.historyIndex = index;
  const parsed = JSON.parse(state.history[index]);
  const prevPageOrder = state.pages.map((p) => `${p.uid}:${p.rotation}`).join('|');
  const nextPageOrder = parsed.pages.map((p) => `${p.uid}:${p.rotation}`).join('|');

  state.objectsByPage = parsed.objectsByPage || {};
  state.selected = null;

  if (prevPageOrder !== nextPageOrder) {
    const oldMap = new Map(state.pages.map((p) => [p.uid, p]));
    state.pages = parsed.pages.map((p) => ({
      ...p,
      ptW: oldMap.get(p.uid)?.ptW || p.baseWidth,
      ptH: oldMap.get(p.uid)?.ptH || p.baseHeight,
      textItems: oldMap.get(p.uid)?.textItems || []
    }));
    await renderAllPages();
  } else {
    renderAllOverlays();
  }
  renderSubbar();
  updateBadges();
}

function updateBadges() {
  const edits = getTotalEditCount();
  const pageCount = state.pages.length;

  $('navEditBadge').textContent = String(edits);
  $('navEditBadge').classList.toggle('hidden', edits === 0);

  $('navPageBadge').textContent = String(pageCount);
  $('navPageBadge').classList.toggle('hidden', pageCount === 0);

  $('applyEditCount').textContent = String(edits);
  $('applyDocTitle').textContent = state.filename;
  $('applyStatusSub').textContent = `${pageCount} page${pageCount === 1 ? '' : 's'} · ${edits} edit${edits === 1 ? '' : 's'} ready`;

  $('btnUndo').disabled = state.historyIndex <= 0;
  $('btnRedo').disabled = state.historyIndex >= state.history.length - 1;
}

// =========================================================
// LOAD PDF INTO EDITOR
// =========================================================
async function loadPdfIntoEditor(uint8Array, filename = 'document.pdf', initialTool = null) {
  try {
    state.sourceBytes = new Uint8Array(uint8Array);
    state.filename = filename.toLowerCase().endsWith('.pdf') ? filename : `${filename}.pdf`;
    $('inpDocFilename').value = state.filename;

    state.pdfJsDoc = await loadPdfJsDocument(state.sourceBytes);
    state.pages = [];
    state.objectsByPage = {};
    state.selected = null;
    state.history = [];
    state.historyIndex = -1;
    state.orgSelectedUids.clear();

    for (let i = 0; i < state.pdfJsDoc.numPages; i++) {
      const pdfPage = await state.pdfJsDoc.getPage(i + 1);
      const vp1 = pdfPage.getViewport({ scale: 1 });
      const uid = nextUid('pg');
      state.pages.push({
        uid,
        sourceIndex: i,
        baseWidth: vp1.width,
        baseHeight: vp1.height,
        rotation: 0,
        ptW: vp1.width,
        ptH: vp1.height,
        textItems: []
      });
      state.objectsByPage[uid] = [];
    }

    state.activePageUid = state.pages[0]?.uid || null;

    $('editorLanding').classList.add('hidden');
    $('editorWorkspace').classList.remove('hidden');

    if (initialTool) {
      setActiveTool(initialTool);
    } else {
      renderSubbar();
    }

    await renderAllPages();
    pushHistory();
    showToast(`Loaded ${state.filename} (${state.pages.length} page${state.pages.length === 1 ? '' : 's'})`, 'success');
  } catch (err) {
    showToast(`Could not load PDF: ${err.message}`, 'error');
  }
}

async function openFileObject(file, initialTool = null) {
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    validatePdfBytes(bytes);
    await loadPdfIntoEditor(bytes, file.name, initialTool);
  } catch (err) {
    showToast(err.message || 'Invalid PDF file.', 'error');
  }
}

// =========================================================
// RENDER ALL PAGES + THUMBNAILS + TEXT LAYERS + OVERLAYS
// =========================================================
async function renderAllPages() {
  const stack = $('pagesStack');
  stack.innerHTML = '';

  for (let idx = 0; idx < state.pages.length; idx++) {
    const pageModel = state.pages[idx];
    const shell = document.createElement('div');
    shell.className = 'pdf-page-shell';
    shell.dataset.pageUid = pageModel.uid;

    // Sejda-style Page Control Header
    const ctrlBar = document.createElement('div');
    ctrlBar.className = 'page-ctrl-bar';
    ctrlBar.innerHTML = `
      <div class="page-ctrl-label">
        <span class="pill-sticker bg-yellow">Page ${idx + 1} / ${state.pages.length}</span>
        ${pageModel.rotation ? `<span class="pill-sticker bg-lilac-soft">${pageModel.rotation}°</span>` : ''}
      </div>
      <div class="page-ctrl-btns">
        <button type="button" class="page-mini-btn" data-p-act="rotL" title="Rotate 90° Left">↺</button>
        <button type="button" class="page-mini-btn" data-p-act="rotR" title="Rotate 90° Right">↻</button>
        <button type="button" class="page-mini-btn" data-p-act="addBelow" title="Insert Blank Page Below">＋ Blank</button>
        <button type="button" class="page-mini-btn" data-p-act="dup" title="Duplicate Page">⧉</button>
        <button type="button" class="page-mini-btn" data-p-act="up" title="Move Page Up" ${idx === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="page-mini-btn" data-p-act="down" title="Move Page Down" ${idx === state.pages.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="page-mini-btn danger" data-p-act="del" title="Delete Page" ${state.pages.length <= 1 ? 'disabled' : ''}>🗑</button>
      </div>
    `;

    ctrlBar.querySelectorAll('[data-p-act]').forEach((btn) => {
      btn.addEventListener('click', () => handlePageAction(pageModel.uid, btn.dataset.pAct));
    });

    // Stage Container
    const stage = document.createElement('div');
    stage.className = `pdf-page-stage tool-${state.activeTool}`;
    stage.dataset.pageUid = pageModel.uid;

    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-render-canvas';

    const textLayer = document.createElement('div');
    textLayer.className = 'pdf-text-layer';

    const drawSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    drawSvg.setAttribute('class', 'pdf-draw-svg');

    const overlayLayer = document.createElement('div');
    overlayLayer.className = 'pdf-overlay-layer';

    stage.append(canvas, textLayer, drawSvg, overlayLayer);
    shell.append(ctrlBar, stage);
    stack.appendChild(shell);

    const rendered = await renderPageToCanvas(state.pdfJsDoc, pageModel, canvas, state.zoom);
    pageModel.ptW = rendered.ptW;
    pageModel.ptH = rendered.ptH;
    pageModel.textItems = rendered.textItems;

    stage.style.width = `${rendered.cssW}px`;
    stage.style.height = `${rendered.cssH}px`;
    drawSvg.setAttribute('viewBox', `0 0 ${pageModel.ptW} ${pageModel.ptH}`);

    buildExistingTextLayer(textLayer, pageModel);
    bindStagePointerEvents(stage, pageModel, drawSvg);
    renderPageOverlays(pageModel.uid);
  }

  updateStageCursors();
  await renderThumbRail();
  attachPageScrollObserver();
  if (!$('findReplaceBar').classList.contains('hidden')) {
    runFindSearch();
  }
  updateBadges();
}

function buildExistingTextLayer(textLayer, pageModel) {
  textLayer.innerHTML = '';
  const z = state.zoom;
  for (const item of pageModel.textItems) {
    const span = document.createElement('div');
    span.className = 'pdf-existing-span';
    span.dataset.itemId = item.id;
    span.title = `Click to edit: "${item.str}"`;
    span.style.left = `${item.x * z}px`;
    span.style.top = `${item.y * z}px`;
    span.style.width = `${Math.max(12, item.w * z)}px`;
    span.style.height = `${Math.max(12, item.h * z)}px`;

    span.addEventListener('pointerdown', (e) => {
      if (state.activeTool !== 'text') return;
      e.stopPropagation();
      state.activePageUid = pageModel.uid;
      // Convert clicked existing PDF text span into a movable & editable in-place object
      const boxX = Math.max(0, item.x - 1);
      const boxY = Math.max(0, item.y - 1);
      const boxW = Math.max(40, item.w + 8);
      const boxH = Math.max(16, item.h + 2);
      const obj = {
        id: nextUid('obj'),
        type: 'text',
        x: boxX,
        y: boxY,
        w: boxW,
        h: boxH,
        origBox: { x: boxX, y: boxY, w: boxW, h: boxH },
        text: item.str,
        fontFamily: inferFontFamily(item.fontName),
        fontSize: Math.max(8, Math.min(72, Math.round(item.fontSize))),
        bold: /bold/i.test(item.fontName || ''),
        italic: /italic|oblique/i.test(item.fontName || ''),
        underline: false,
        align: 'left',
        color: '#141414',
        bgFill: '#FFFFFF',
        replacedOriginal: true
      };
      addObject(pageModel.uid, obj, true);
    });

    textLayer.appendChild(span);
  }
}

function inferFontFamily(pdfFontName) {
  if (/courier|mono/i.test(pdfFontName)) return 'Courier';
  if (/times|serif|georgia/i.test(pdfFontName)) return 'Times';
  return 'Helvetica';
}

async function renderThumbRail() {
  const list = $('thumbList');
  list.innerHTML = '';
  for (let i = 0; i < state.pages.length; i++) {
    const p = state.pages[i];
    const item = document.createElement('div');
    item.className = `thumb-item${p.uid === state.activePageUid ? ' active' : ''}`;
    const c = document.createElement('canvas');
    const lbl = document.createElement('span');
    lbl.textContent = `Page ${i + 1}`;
    item.append(c, lbl);
    item.addEventListener('click', () => {
      state.activePageUid = p.uid;
      const targetShell = document.querySelector(`.pdf-page-shell[data-page-uid="${p.uid}"]`);
      targetShell?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      document.querySelectorAll('.thumb-item').forEach((el) => el.classList.remove('active'));
      item.classList.add('active');
    });
    list.appendChild(item);
    await renderPageToCanvas(state.pdfJsDoc, p, c, 0.24);
  }
}

// =========================================================
// PAGE ACTIONS (ROTATE, BLANK, DUPLICATE, MOVE, DELETE)
// =========================================================
async function handlePageAction(pageUid, action) {
  const idx = state.pages.findIndex((p) => p.uid === pageUid);
  if (idx === -1) return;
  const page = state.pages[idx];

  if (action === 'rotL') {
    page.rotation = (page.rotation + 270) % 360;
  } else if (action === 'rotR') {
    page.rotation = (page.rotation + 90) % 360;
  } else if (action === 'addBelow') {
    const blankUid = nextUid('pg');
    state.pages.splice(idx + 1, 0, {
      uid: blankUid,
      sourceIndex: null,
      baseWidth: page.baseWidth || 595.28,
      baseHeight: page.baseHeight || 841.89,
      rotation: 0,
      ptW: page.baseWidth || 595.28,
      ptH: page.baseHeight || 841.89,
      textItems: []
    });
    state.objectsByPage[blankUid] = [];
  } else if (action === 'dup') {
    const dupUid = nextUid('pg');
    state.pages.splice(idx + 1, 0, {
      ...page,
      uid: dupUid,
      textItems: []
    });
    const clonedObjs = JSON.parse(JSON.stringify(state.objectsByPage[pageUid] || [])).map((o) => ({
      ...o,
      id: nextUid('obj')
    }));
    state.objectsByPage[dupUid] = clonedObjs;
  } else if (action === 'up' && idx > 0) {
    [state.pages[idx - 1], state.pages[idx]] = [state.pages[idx], state.pages[idx - 1]];
  } else if (action === 'down' && idx < state.pages.length - 1) {
    [state.pages[idx + 1], state.pages[idx]] = [state.pages[idx], state.pages[idx + 1]];
  } else if (action === 'del' && state.pages.length > 1) {
    state.pages.splice(idx, 1);
    delete state.objectsByPage[pageUid];
    state.orgSelectedUids.delete(pageUid);
    if (state.selected?.pageUid === pageUid) state.selected = null;
  }

  await renderAllPages();
  if (state.view === 'organize') await renderOrganizeGrid();
  pushHistory();
}

// =========================================================
// STAGE POINTER INTERACTIONS (DRAW / PLACE / DRAG)
// =========================================================
function getStageCoordsPt(stage, e) {
  const rect = stage.getBoundingClientRect();
  return {
    x: Math.max(0, (e.clientX - rect.left) / state.zoom),
    y: Math.max(0, (e.clientY - rect.top) / state.zoom)
  };
}

function bindStagePointerEvents(stage, pageModel, drawSvg) {
  stage.addEventListener('pointerdown', (e) => {
    // Ignore clicks on existing overlay objects
    if (e.target.closest('.pdf-obj')) return;

    state.activePageUid = pageModel.uid;
    const tool = state.activeTool;

    if (tool === 'select') {
      selectObject(null);
      return;
    }

    const start = getStageCoordsPt(stage, e);

    // TEXT TOOL: click empty space -> place new text box
    if (tool === 'text') {
      const obj = {
        id: nextUid('obj'),
        type: 'text',
        x: start.x,
        y: Math.max(0, start.y - state.toolOpts.fontSize * 0.5),
        w: 160,
        h: Math.max(22, state.toolOpts.fontSize * 1.4),
        text: 'Type here...',
        fontFamily: state.toolOpts.fontFamily,
        fontSize: state.toolOpts.fontSize,
        bold: state.toolOpts.bold,
        italic: state.toolOpts.italic,
        underline: state.toolOpts.underline,
        align: state.toolOpts.align,
        color: state.toolOpts.textColor,
        bgFill: state.toolOpts.textBg
      };
      addObject(pageModel.uid, obj, true);
      return;
    }

    // APPROVAL & DATE STAMPS
    if (tool === 'stamps') {
      const preset = state.toolOpts.stampPreset;
      const today = new Date().toISOString().slice(0, 10);
      const presets = {
        APPROVED: { label: 'APPROVED', color: '#15803D', bgFill: '#E8FCEF' },
        CONFIDENTIAL: { label: 'CONFIDENTIAL', color: '#DC2626', bgFill: '#FFE8E4' },
        DRAFT: { label: 'DRAFT', color: '#B45309', bgFill: '#FFF7D6' },
        PAID: { label: 'PAID', color: '#0369A1', bgFill: '#E6FAFD' },
        DATE: { label: today, color: '#141414', bgFill: '#FFFDF7' },
        CUSTOM: { label: (state.toolOpts.stampCustomText || 'VERIFIED').trim().slice(0, 24) || 'VERIFIED', color: '#6D28D9', bgFill: '#F3EEFF' }
      };
      const cfg = presets[preset] || presets.APPROVED;
      const w = Math.max(115, Math.min(220, cfg.label.length * 13 + 30));
      const h = 42;
      addObject(pageModel.uid, {
        id: nextUid('obj'),
        type: 'badge_stamp',
        label: cfg.label,
        color: cfg.color,
        bgFill: cfg.bgFill,
        x: Math.max(0, start.x - w / 2),
        y: Math.max(0, start.y - h / 2),
        w,
        h,
        opacity: 0.92
      });
      return;
    }

    // FORMS QUICK STAMPS (checkmark / cross / dot)
    if (tool === 'forms' && ['check', 'cross', 'dot'].includes(state.toolOpts.formKind)) {
      const size = 22;
      addObject(pageModel.uid, {
        id: nextUid('obj'),
        type: 'stamp',
        stampKind: state.toolOpts.formKind,
        x: Math.max(0, start.x - size / 2),
        y: Math.max(0, start.y - size / 2),
        w: size,
        h: size,
        color: '#141414'
      });
      return;
    }

    // ANNOTATE STICKY NOTE
    if (tool === 'annotate' && state.toolOpts.annotateMode === 'note') {
      addObject(pageModel.uid, {
        id: nextUid('obj'),
        type: 'note',
        x: start.x,
        y: start.y,
        w: 150,
        h: 72,
        text: 'Review note...'
      }, true);
      return;
    }

    // FREEHAND PEN DRAWING
    if (tool === 'annotate' && state.toolOpts.annotateMode === 'draw') {
      e.preventDefault();
      const points = [start];
      const preview = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      preview.setAttribute('fill', 'none');
      preview.setAttribute('stroke', state.toolOpts.annotateColor);
      preview.setAttribute('stroke-width', String(state.toolOpts.annotateWidth));
      preview.setAttribute('stroke-linecap', 'round');
      preview.setAttribute('stroke-linejoin', 'round');
      preview.setAttribute('points', `${start.x},${start.y}`);
      drawSvg.appendChild(preview);

      const onMove = (mv) => {
        const pt = getStageCoordsPt(stage, mv);
        points.push(pt);
        preview.setAttribute('points', points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '));
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        preview.remove();
        if (points.length > 1) {
          addObject(pageModel.uid, {
            id: nextUid('obj'),
            type: 'draw',
            points,
            color: state.toolOpts.annotateColor,
            strokeWidth: state.toolOpts.annotateWidth,
            opacity: 1
          });
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      return;
    }

    // DRAG-TO-DRAW TOOLS: whiteout, links, forms (text/textarea/checkbox), annotate (highlight/strike/underline), shapes
    const isLineLike = tool === 'shapes' && (state.toolOpts.shapeType === 'line' || state.toolOpts.shapeType === 'arrow');
    const isDragTool = ['whiteout', 'links', 'forms', 'annotate', 'shapes'].includes(tool);
    if (!isDragTool) return;

    e.preventDefault();
    let previewEl;
    if (isLineLike) {
      previewEl = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      previewEl.setAttribute('x1', String(start.x));
      previewEl.setAttribute('y1', String(start.y));
      previewEl.setAttribute('x2', String(start.x));
      previewEl.setAttribute('y2', String(start.y));
      previewEl.setAttribute('stroke', state.toolOpts.shapeStroke);
      previewEl.setAttribute('stroke-width', String(state.toolOpts.shapeWidth));
      previewEl.setAttribute('stroke-dasharray', '4 3');
      drawSvg.appendChild(previewEl);
    } else {
      previewEl = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      previewEl.setAttribute('x', String(start.x));
      previewEl.setAttribute('y', String(start.y));
      previewEl.setAttribute('width', '0');
      previewEl.setAttribute('height', '0');
      previewEl.setAttribute('fill', tool === 'whiteout' ? 'rgba(255,255,255,0.85)' : 'rgba(255,216,77,0.35)');
      previewEl.setAttribute('stroke', '#141414');
      previewEl.setAttribute('stroke-width', '1.5');
      previewEl.setAttribute('stroke-dasharray', '4 3');
      drawSvg.appendChild(previewEl);
    }

    let lastPt = start;
    const onMove = (mv) => {
      lastPt = getStageCoordsPt(stage, mv);
      if (isLineLike) {
        previewEl.setAttribute('x2', String(lastPt.x));
        previewEl.setAttribute('y2', String(lastPt.y));
      } else {
        const rx = Math.min(start.x, lastPt.x);
        const ry = Math.min(start.y, lastPt.y);
        const rw = Math.abs(lastPt.x - start.x);
        const rh = Math.abs(lastPt.y - start.y);
        previewEl.setAttribute('x', String(rx));
        previewEl.setAttribute('y', String(ry));
        previewEl.setAttribute('width', String(rw));
        previewEl.setAttribute('height', String(rh));
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      previewEl.remove();

      const dx = Math.abs(lastPt.x - start.x);
      const dy = Math.abs(lastPt.y - start.y);
      const tinyClick = dx < 8 && dy < 8;

      if (isLineLike) {
        if (tinyClick) return;
        addObject(pageModel.uid, {
          id: nextUid('obj'),
          type: state.toolOpts.shapeType,
          x1: start.x,
          y1: start.y,
          x2: lastPt.x,
          y2: lastPt.y,
          stroke: state.toolOpts.shapeStroke,
          strokeWidth: state.toolOpts.shapeWidth
        });
        return;
      }

      let x = Math.min(start.x, lastPt.x);
      let y = Math.min(start.y, lastPt.y);
      let w = dx;
      let h = dy;

      if (tool === 'forms') {
        const kind = state.toolOpts.formKind;
        if (kind === 'checkbox') {
          const sz = tinyClick ? 18 : Math.max(14, Math.min(w, h));
          addObject(pageModel.uid, {
            id: nextUid('obj'),
            type: 'form_checkbox',
            x, y, w: sz, h: sz,
            checked: true,
            fieldName: 'checkbox'
          });
        } else {
          if (tinyClick) { w = 170; h = kind === 'textarea' ? 60 : 24; }
          addObject(pageModel.uid, {
            id: nextUid('obj'),
            type: 'form_text',
            multiline: kind === 'textarea',
            x, y, w: Math.max(40, w), h: Math.max(18, h),
            value: '',
            fieldName: kind === 'textarea' ? 'notes' : 'text_field'
          });
        }
        return;
      }

      if (tinyClick) {
        if (tool === 'whiteout') { w = 120; h = 24; }
        else if (tool === 'links') { w = 130; h = 26; }
        else if (tool === 'shapes') { w = 110; h = 70; }
        else if (tool === 'annotate') { w = 140; h = 18; }
      }

      if (tool === 'whiteout') {
        addObject(pageModel.uid, {
          id: nextUid('obj'),
          type: 'whiteout',
          x, y, w, h,
          fill: state.toolOpts.whiteoutFill,
          bordered: state.toolOpts.whiteoutBorder
        });
      } else if (tool === 'links') {
        const linkObj = {
          id: nextUid('obj'),
          type: 'link',
          x, y, w, h,
          linkType: 'url',
          url: 'https://example.com',
          targetPage: 1
        };
        addObject(pageModel.uid, linkObj);
        openLinkModal(pageModel.uid, linkObj.id);
      } else if (tool === 'shapes') {
        addObject(pageModel.uid, {
          id: nextUid('obj'),
          type: state.toolOpts.shapeType,
          x, y, w, h,
          stroke: state.toolOpts.shapeStroke,
          fill: state.toolOpts.shapeFill,
          strokeWidth: state.toolOpts.shapeWidth
        });
      } else if (tool === 'annotate') {
        const mode = state.toolOpts.annotateMode;
        addObject(pageModel.uid, {
          id: nextUid('obj'),
          type: mode, // highlight | strike | underline
          x, y, w, h: Math.max(12, h),
          color: state.toolOpts.annotateColor,
          strokeWidth: state.toolOpts.annotateWidth,
          opacity: mode === 'highlight' ? 0.38 : 1
        });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
}

// =========================================================
// OBJECT CRUD + OVERLAY RENDERING
// =========================================================
function addObject(pageUid, obj, autoFocus = false) {
  if (!state.objectsByPage[pageUid]) state.objectsByPage[pageUid] = [];
  state.objectsByPage[pageUid].push(obj);
  state.selected = { pageUid, objId: obj.id };
  state.editingTextId = autoFocus && (obj.type === 'text' || obj.type === 'note') ? obj.id : null;
  renderPageOverlays(pageUid);
  renderSubbar();
  pushHistory();

  if (autoFocus) {
    focusEditableObject(obj.id, true);
  }
}

function focusEditableObject(objId, selectAll = false) {
  requestAnimationFrame(() => {
    const el = document.querySelector(`.pdf-obj[data-obj-id="${objId}"] [contenteditable="true"]`);
    if (el) {
      el.focus();
      if (selectAll) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  });
}

function enterTextEditMode(pageUid, objId, selectAll = false) {
  state.selected = { pageUid, objId };
  state.editingTextId = objId;
  renderPageOverlays(pageUid);
  renderSubbar();
  focusEditableObject(objId, selectAll);
}

function getSelectedObject() {
  if (!state.selected) return null;
  const list = state.objectsByPage[state.selected.pageUid] || [];
  return list.find((o) => o.id === state.selected.objId) || null;
}

function selectObject(ref) {
  const prevEdit = state.editingTextId;
  state.selected = ref;
  if (!ref || ref.objId !== prevEdit) {
    state.editingTextId = null;
    if (prevEdit) renderAllOverlays();
  }
  document.querySelectorAll('.pdf-obj.selected').forEach((el) => el.classList.remove('selected'));
  if (ref) {
    const el = document.querySelector(`.pdf-obj[data-obj-id="${ref.objId}"]`);
    el?.classList.add('selected');
  }
  renderSubbar();
}

function deleteObject(pageUid, objId) {
  const list = state.objectsByPage[pageUid] || [];
  state.objectsByPage[pageUid] = list.filter((o) => o.id !== objId);
  if (state.selected?.objId === objId) state.selected = null;
  renderPageOverlays(pageUid);
  renderSubbar();
  pushHistory();
}

function renderAllOverlays() {
  for (const p of state.pages) {
    renderPageOverlays(p.uid);
  }
}

function renderPageOverlays(pageUid) {
  const stage = document.querySelector(`.pdf-page-stage[data-page-uid="${pageUid}"]`);
  if (!stage) return;
  const overlayLayer = stage.querySelector('.pdf-overlay-layer');
  const drawSvg = stage.querySelector('.pdf-draw-svg');
  const objs = state.objectsByPage[pageUid] || [];
  const z = state.zoom;

  overlayLayer.innerHTML = '';
  drawSvg.innerHTML = '';

  // SVG arrowhead defs
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  drawSvg.appendChild(defs);

  for (const obj of objs) {
    // Vector-only objects rendered in SVG (plus interactive bounding hit box in DOM!)
    if (obj.type === 'draw') {
      const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      poly.setAttribute('fill', 'none');
      poly.setAttribute('stroke', obj.color || '#141414');
      poly.setAttribute('stroke-width', String(obj.strokeWidth || 2.5));
      poly.setAttribute('stroke-linecap', 'round');
      poly.setAttribute('stroke-linejoin', 'round');
      poly.setAttribute('points', obj.points.map((pt) => `${pt.x},${pt.y}`).join(' '));
      drawSvg.appendChild(poly);

      // Compute bounding box for selection/deletion
      const xs = obj.points.map((pt) => pt.x);
      const ys = obj.points.map((pt) => pt.y);
      const bx = Math.min(...xs) - 4;
      const by = Math.min(...ys) - 4;
      const bw = Math.max(14, Math.max(...xs) - bx + 4);
      const bh = Math.max(14, Math.max(...ys) - by + 4);
      const wrap = createOverlayWrapper(pageUid, obj, bx, by, bw, bh, false);
      overlayLayer.appendChild(wrap);
      continue;
    }

    if (obj.type === 'line' || obj.type === 'arrow') {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', String(obj.x1));
      line.setAttribute('y1', String(obj.y1));
      line.setAttribute('x2', String(obj.x2));
      line.setAttribute('y2', String(obj.y2));
      line.setAttribute('stroke', obj.stroke || '#141414');
      line.setAttribute('stroke-width', String(obj.strokeWidth || 2.5));
      line.setAttribute('stroke-linecap', 'round');
      drawSvg.appendChild(line);

      if (obj.type === 'arrow') {
        const angle = Math.atan2(obj.y2 - obj.y1, obj.x2 - obj.x1);
        const headLen = Math.max(9, (obj.strokeWidth || 2.5) * 4.2);
        const a1 = angle + Math.PI * 0.82;
        const a2 = angle - Math.PI * 0.82;
        const head = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
        head.setAttribute('fill', 'none');
        head.setAttribute('stroke', obj.stroke || '#141414');
        head.setAttribute('stroke-width', String(obj.strokeWidth || 2.5));
        head.setAttribute('stroke-linecap', 'round');
        head.setAttribute('points', `${obj.x2 + Math.cos(a1) * headLen},${obj.y2 + Math.sin(a1) * headLen} ${obj.x2},${obj.y2} ${obj.x2 + Math.cos(a2) * headLen},${obj.y2 + Math.sin(a2) * headLen}`);
        drawSvg.appendChild(head);
      }

      const bx = Math.min(obj.x1, obj.x2) - 6;
      const by = Math.min(obj.y1, obj.y2) - 6;
      const bw = Math.max(16, Math.abs(obj.x2 - obj.x1) + 12);
      const bh = Math.max(16, Math.abs(obj.y2 - obj.y1) + 12);
      const wrap = createOverlayWrapper(pageUid, obj, bx, by, bw, bh, false);
      overlayLayer.appendChild(wrap);
      continue;
    }

    const wrap = createOverlayWrapper(pageUid, obj, obj.x, obj.y, obj.w, obj.h, true);

    if (obj.type === 'text') {
      // If replacing existing PDF text, show whiteout mask at original location so moving text lifts it cleanly
      if (obj.origBox) {
        const ghost = document.createElement('div');
        ghost.className = 'orig-whiteout-ghost';
        ghost.style.left = `${(obj.origBox.x - 1) * z}px`;
        ghost.style.top = `${(obj.origBox.y - 1) * z}px`;
        ghost.style.width = `${(obj.origBox.w + 3) * z}px`;
        ghost.style.height = `${(obj.origBox.h + 2) * z}px`;
        overlayLayer.appendChild(ghost);
      }

      const isEditing = state.editingTextId === obj.id;
      if (obj.customWidth) {
        wrap.style.width = `${Math.max(40, (obj.w || 120) * z)}px`;
      } else {
        wrap.style.width = 'auto';
        wrap.style.minWidth = `${Math.max(36, (obj.w || 60) * z)}px`;
      }
      wrap.style.height = 'auto';

      const ed = document.createElement('div');
      ed.className = `obj-text-editor ${isEditing ? 'editing-active' : 'drag-ready'}`;
      ed.contentEditable = isEditing ? 'true' : 'false';
      ed.spellcheck = false;
      ed.textContent = obj.text || '';
      ed.style.fontFamily = getFontCss(obj.fontFamily);
      ed.style.fontSize = `${(obj.fontSize || 14) * z}px`;
      ed.style.fontWeight = obj.bold ? '700' : '400';
      ed.style.fontStyle = obj.italic ? 'italic' : 'normal';
      ed.style.textDecoration = obj.underline ? 'underline' : 'none';
      ed.style.textAlign = obj.align || 'left';
      ed.style.color = obj.color || '#141414';
      ed.style.opacity = String(obj.opacity ?? 1);
      ed.style.background = obj.bgFill && obj.bgFill !== 'transparent' ? obj.bgFill : 'transparent';

      // Double-click enters inline typing mode; single-click+drag bubbles to wrapper and MOVES smoothly!
      ed.addEventListener('dblclick', (ev) => {
        ev.stopPropagation();
        enterTextEditMode(pageUid, obj.id, false);
      });

      if (isEditing) {
        ed.addEventListener('pointerdown', (ev) => {
          ev.stopPropagation();
        });
        ed.addEventListener('input', () => {
          obj.text = ed.innerText;
          if (!obj.customWidth) obj.w = Math.max(36, ed.offsetWidth / state.zoom);
          obj.h = Math.max(16, ed.offsetHeight / state.zoom);
        });
        ed.addEventListener('blur', () => {
          if (state.editingTextId === obj.id) {
            state.editingTextId = null;
            pushHistory();
            renderPageOverlays(pageUid);
          }
        });
      }
      wrap.appendChild(ed);
    } else if (obj.type === 'whiteout') {
      const box = document.createElement('div');
      box.style.width = '100%';
      box.style.height = '100%';
      box.style.background = obj.fill || '#FFFFFF';
      box.style.border = obj.bordered ? '1.5px solid #141414' : '1px dashed rgba(20,20,20,0.22)';
      wrap.appendChild(box);
    } else if (obj.type === 'highlight') {
      const box = document.createElement('div');
      box.style.width = '100%';
      box.style.height = '100%';
      box.style.background = obj.color || '#FFD84D';
      box.style.opacity = String(obj.opacity ?? 0.38);
      box.style.mixBlendMode = 'multiply';
      wrap.appendChild(box);
    } else if (obj.type === 'strike' || obj.type === 'underline') {
      const line = document.createElement('div');
      line.style.position = 'absolute';
      line.style.left = '0';
      line.style.right = '0';
      line.style.height = `${Math.max(2, (obj.strokeWidth || 2) * z)}px`;
      line.style.background = obj.color || '#FF6B57';
      line.style.top = obj.type === 'strike' ? '50%' : 'calc(100% - 3px)';
      wrap.appendChild(line);
    } else if (obj.type === 'rect' || obj.type === 'ellipse') {
      const box = document.createElement('div');
      box.style.width = '100%';
      box.style.height = '100%';
      box.style.border = `${(obj.strokeWidth || 2) * z}px solid ${obj.stroke || '#141414'}`;
      box.style.background = obj.fill && obj.fill !== 'transparent' ? obj.fill : 'transparent';
      if (obj.type === 'ellipse') box.style.borderRadius = '50%';
      wrap.appendChild(box);
    } else if (obj.type === 'image' || obj.type === 'signature') {
      const img = document.createElement('img');
      img.className = 'obj-img-el';
      img.src = obj.dataUrl;
      img.style.opacity = String(obj.opacity ?? 1);
      wrap.appendChild(img);
    } else if (obj.type === 'stamp') {
      const st = document.createElement('div');
      st.style.width = '100%';
      st.style.height = '100%';
      st.style.display = 'grid';
      st.style.placeItems = 'center';
      st.style.fontWeight = '900';
      st.style.color = obj.color || '#141414';
      st.style.fontSize = `${Math.max(12, Math.min(obj.w, obj.h) * z * 0.85)}px`;
      st.textContent = obj.stampKind === 'check' ? '✓' : obj.stampKind === 'cross' ? '✕' : '●';
      wrap.appendChild(st);
    } else if (obj.type === 'badge_stamp') {
      const outer = document.createElement('div');
      outer.className = 'obj-badge-stamp';
      outer.style.color = obj.color || '#15803D';
      outer.style.borderColor = obj.color || '#15803D';
      outer.style.background = obj.bgFill && obj.bgFill !== 'transparent' ? obj.bgFill : 'transparent';
      outer.style.opacity = String(obj.opacity ?? 0.92);
      const inner = document.createElement('div');
      inner.className = 'obj-badge-stamp-inner';
      inner.style.fontSize = `${Math.max(9, Math.min(obj.h * z * 0.44, (obj.w * z * 1.15) / Math.max(4, (obj.label || 'STAMP').length)))}px`;
      inner.textContent = obj.label || 'APPROVED';
      outer.appendChild(inner);
      wrap.appendChild(outer);
    } else if (obj.type === 'form_text') {
      const inp = document.createElement(obj.multiline ? 'textarea' : 'input');
      inp.className = 'obj-form-field';
      if (!obj.multiline) inp.type = 'text';
      inp.value = obj.value || '';
      inp.placeholder = obj.multiline ? 'Multiline field...' : 'Fillable text...';
      inp.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        selectObject({ pageUid, objId: obj.id });
      });
      inp.addEventListener('input', () => { obj.value = inp.value; });
      inp.addEventListener('blur', () => pushHistory());
      wrap.appendChild(inp);
    } else if (obj.type === 'form_checkbox') {
      const box = document.createElement('div');
      box.className = 'obj-checkbox-wrap';
      box.style.fontSize = `${Math.max(11, obj.h * z * 0.72)}px`;
      box.textContent = obj.checked ? '✓' : '';
      box.addEventListener('click', (ev) => {
        ev.stopPropagation();
        obj.checked = !obj.checked;
        box.textContent = obj.checked ? '✓' : '';
        pushHistory();
      });
      wrap.appendChild(box);
    } else if (obj.type === 'note') {
      const isEditing = state.editingTextId === obj.id;
      const note = document.createElement('div');
      note.className = `obj-note-badge ${isEditing ? 'editing-active' : 'drag-ready'}`;
      note.contentEditable = isEditing ? 'true' : 'false';
      note.textContent = obj.text || 'Note';
      note.addEventListener('dblclick', (ev) => {
        ev.stopPropagation();
        enterTextEditMode(pageUid, obj.id, false);
      });
      if (isEditing) {
        note.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        note.addEventListener('input', () => { obj.text = note.innerText; });
        note.addEventListener('blur', () => {
          if (state.editingTextId === obj.id) {
            state.editingTextId = null;
            pushHistory();
            renderPageOverlays(pageUid);
          }
        });
      }
      wrap.appendChild(note);
    } else if (obj.type === 'link') {
      const box = document.createElement('div');
      box.className = 'obj-link-box';
      const tag = document.createElement('span');
      tag.className = 'obj-link-tag';
      tag.textContent = obj.linkType === 'page' ? `↳ Page ${obj.targetPage}` : `🔗 ${obj.url}`;
      box.appendChild(tag);
      box.addEventListener('dblclick', (ev) => {
        ev.stopPropagation();
        openLinkModal(pageUid, obj.id);
      });
      wrap.appendChild(box);
    }

    overlayLayer.appendChild(wrap);
  }
}

function createOverlayWrapper(pageUid, obj, x, y, w, h, resizable) {
  const z = state.zoom;
  const wrap = document.createElement('div');
  wrap.className = `pdf-obj${state.selected?.objId === obj.id ? ' selected' : ''}`;
  wrap.dataset.objId = obj.id;
  wrap.style.left = `${x * z}px`;
  wrap.style.top = `${y * z}px`;
  wrap.style.width = `${Math.max(10, w * z)}px`;
  wrap.style.height = `${Math.max(10, h * z)}px`;

  // Delete button pill
  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'obj-delete-pill';
  delBtn.textContent = '✕';
  delBtn.title = 'Delete item';
  delBtn.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    deleteObject(pageUid, obj.id);
  });
  wrap.appendChild(delBtn);

  // Visible Move Grip Bar for Text, Notes, and Form Fields (always draggable even while editing!)
  if (obj.type === 'text' || obj.type === 'note' || obj.type === 'form_text') {
    const grip = document.createElement('div');
    grip.className = 'obj-drag-grip';
    grip.title = 'Drag to move anywhere on page';
    const gripText = document.createElement('span');
    gripText.textContent = '⠿ Move';
    grip.appendChild(gripText);

    if (obj.type === 'text' || obj.type === 'note') {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'obj-edit-mini';
      editBtn.textContent = state.editingTextId === obj.id ? '✓ Done' : '✎ Edit';
      editBtn.title = 'Toggle inline text editing (or double-click text)';
      editBtn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        if (state.editingTextId === obj.id) {
          state.editingTextId = null;
          pushHistory();
          renderPageOverlays(pageUid);
        } else {
          enterTextEditMode(pageUid, obj.id, false);
        }
      });
      grip.appendChild(editBtn);
    }
    wrap.appendChild(grip);
  }

  // Drag-to-move (works on grip bar OR anywhere on non-editing objects!)
  wrap.addEventListener('pointerdown', (e) => {
    if (
      e.target.classList.contains('obj-resize-handle') ||
      e.target.classList.contains('obj-delete-pill') ||
      e.target.classList.contains('obj-edit-mini')
    ) return;

    const onGrip = Boolean(e.target.closest('.obj-drag-grip'));
    e.stopPropagation();

    if (!onGrip && (e.target.isContentEditable || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
      selectObject({ pageUid, objId: obj.id });
      return;
    }

    if (onGrip && state.editingTextId === obj.id) {
      state.editingTextId = null;
    }
    selectObject({ pageUid, objId: obj.id });
    e.preventDefault();

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const orig = JSON.parse(JSON.stringify(obj));
    let moved = false;

    const onMove = (mv) => {
      const dxPt = (mv.clientX - startClientX) / state.zoom;
      const dyPt = (mv.clientY - startClientY) / state.zoom;
      if (Math.abs(dxPt) > 1 || Math.abs(dyPt) > 1) moved = true;

      if (obj.type === 'draw') {
        obj.points = orig.points.map((pt) => ({ x: pt.x + dxPt, y: pt.y + dyPt }));
      } else if (obj.type === 'line' || obj.type === 'arrow') {
        obj.x1 = orig.x1 + dxPt;
        obj.y1 = orig.y1 + dyPt;
        obj.x2 = orig.x2 + dxPt;
        obj.y2 = orig.y2 + dyPt;
      } else {
        obj.x = Math.max(0, orig.x + dxPt);
        obj.y = Math.max(0, orig.y + dyPt);
      }
      renderPageOverlays(pageUid);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (moved) pushHistory();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  // Resize handle (also enables smooth width resizing for text boxes!)
  if (resizable) {
    const handle = document.createElement('div');
    handle.className = 'obj-resize-handle';
    handle.title = obj.type === 'text' ? 'Drag to resize text box width' : 'Drag to resize';
    handle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const origW = obj.w || 120;
      const origH = obj.h || 24;
      const keepAspect = obj.type === 'image' || obj.type === 'signature';
      const aspect = origW / Math.max(1, origH);

      const onMove = (mv) => {
        const dw = (mv.clientX - startX) / state.zoom;
        const dh = (mv.clientY - startY) / state.zoom;
        obj.w = Math.max(32, origW + dw);
        if (obj.type === 'text') {
          obj.customWidth = true;
        } else {
          obj.h = keepAspect ? Math.max(14, obj.w / aspect) : Math.max(12, origH + dh);
        }
        renderPageOverlays(pageUid);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        pushHistory();
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
    wrap.appendChild(handle);
  }

  return wrap;
}

// =========================================================
// TOOLBAR & CONTEXTUAL SUBBAR
// =========================================================
function updateStageCursors() {
  const t = state.activeTool;
  document.querySelectorAll('.pdf-page-stage').forEach((st) => {
    st.className = `pdf-page-stage tool-${t}`;
    if (t === 'text') st.classList.add('cursor-text');
    else if (['whiteout', 'links', 'forms', 'annotate', 'shapes', 'stamps'].includes(t)) st.classList.add('cursor-crosshair');
  });
}

function setActiveTool(tool) {
  if (tool === 'images') {
    if (!state.pages.length) return showToast('Open a PDF first to insert images.', 'error');
    $('inpInsertImage').click();
    return;
  }
  if (tool === 'sign') {
    if (!state.pages.length) return showToast('Open a PDF first to sign it.', 'error');
    openSignModal();
    return;
  }
  if (tool === 'find') {
    $('findReplaceBar').classList.toggle('hidden');
    if (!$('findReplaceBar').classList.contains('hidden')) {
      $('inpFindText').focus();
      runFindSearch();
    }
    return;
  }

  state.activeTool = tool;
  document.querySelectorAll('#toolButtonBar .tool-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  });
  updateStageCursors();
  renderSubbar();
}

document.querySelectorAll('#toolButtonBar .tool-btn').forEach((btn) => {
  btn.addEventListener('click', () => setActiveTool(btn.dataset.tool));
});

function renderSubbar() {
  const bar = $('toolSubbar');
  const selObj = getSelectedObject();
  const tool = state.activeTool;

  // Contextual properties when a text object is selected OR text tool is active
  if (tool === 'text' || selObj?.type === 'text') {
    const target = selObj?.type === 'text' ? selObj : null;
    const fontFamily = target ? target.fontFamily : state.toolOpts.fontFamily;
    const fontSize = target ? target.fontSize : state.toolOpts.fontSize;
    const bold = target ? target.bold : state.toolOpts.bold;
    const italic = target ? target.italic : state.toolOpts.italic;
    const underline = target ? Boolean(target.underline) : Boolean(state.toolOpts.underline);
    const align = target ? (target.align || 'left') : (state.toolOpts.align || 'left');
    const color = target ? target.color : state.toolOpts.textColor;
    const bgFill = target ? target.bgFill : state.toolOpts.textBg;

    // Build grouped 14-font <select> options
    const groups = [...new Set(FONT_CATALOG.map((f) => f.group))];
    const fontOptionsHtml = groups.map((g) => {
      const opts = FONT_CATALOG.filter((f) => f.group === g)
        .map((f) => `<option value="${f.id}" ${fontFamily === f.id ? 'selected' : ''}>${f.label}</option>`)
        .join('');
      return `<optgroup label="${g}">${opts}</optgroup>`;
    }).join('');

    bar.innerHTML = `
      <span class="subbar-label">${target ? 'Selected Text (Drag to move · Double-click to type)' : 'Text Tool · Click existing text or empty page'}</span>
      <select id="subFontFam" class="pop-select" style="width:195px;padding:4px 8px;" title="Choose from 14 fonts">
        ${fontOptionsHtml}
      </select>
      <input id="subFontSize" type="number" min="8" max="96" value="${fontSize}" style="width:62px;padding:4px 7px;" title="Font size (8-96 pt)" />
      <button type="button" id="subBold" class="sub-pill${bold ? ' active' : ''}" title="Bold"><b>B</b></button>
      <button type="button" id="subItalic" class="sub-pill${italic ? ' active' : ''}" title="Italic"><i>I</i></button>
      <button type="button" id="subUnderline" class="sub-pill${underline ? ' active' : ''}" title="Underline"><u>U</u></button>
      <button type="button" class="sub-pill${align === 'left' ? ' active' : ''}" data-talign="left" title="Align Left">⬅</button>
      <button type="button" class="sub-pill${align === 'center' ? ' active' : ''}" data-talign="center" title="Align Center">⬌</button>
      <button type="button" class="sub-pill${align === 'right' ? ' active' : ''}" data-talign="right" title="Align Right">➡</button>
      <input id="subTextColor" type="color" value="${color}" class="pop-color-inp" style="width:34px;height:28px;" title="Text Color" />
      <button type="button" id="subTextBg" class="sub-pill${bgFill !== 'transparent' ? ' active' : ''}" title="Toggle white opaque backdrop">⬜ White BG</button>
      ${target ? '<span class="subbar-sep"></span><button type="button" id="subEditTextBtn" class="pop-btn pop-btn-sm pop-btn-yellow">✎ Edit</button><button type="button" id="subDupText" class="pop-btn pop-btn-sm">⧉</button><button type="button" id="subDeleteSel" class="pop-btn pop-btn-sm pop-btn-coral">🗑</button>' : ''}
    `;

    $('subFontFam').style.fontFamily = getFontCss(fontFamily);

    const applyProp = (fn) => {
      if (target) {
        fn(target);
        renderPageOverlays(state.selected.pageUid);
        pushHistory();
      } else {
        fn(state.toolOpts);
      }
      renderSubbar();
    };

    $('subFontFam').onchange = (e) => applyProp((o) => { o.fontFamily = e.target.value; });
    $('subFontSize').onchange = (e) => applyProp((o) => { o.fontSize = Math.max(8, Math.min(96, Number(e.target.value) || 14)); });
    $('subBold').onclick = () => applyProp((o) => { o.bold = !o.bold; });
    $('subItalic').onclick = () => applyProp((o) => { o.italic = !o.italic; });
    $('subUnderline').onclick = () => applyProp((o) => { o.underline = !o.underline; });
    bar.querySelectorAll('[data-talign]').forEach((b) => {
      b.onclick = () => applyProp((o) => { o.align = b.dataset.talign; });
    });
    $('subTextColor').oninput = (e) => applyProp((o) => { if (target) o.color = e.target.value; else o.textColor = e.target.value; });
    $('subTextBg').onclick = () => applyProp((o) => {
      if (target) o.bgFill = o.bgFill === 'transparent' ? '#FFFFFF' : 'transparent';
      else o.textBg = o.textBg === 'transparent' ? '#FFFFFF' : 'transparent';
    });
    if ($('subEditTextBtn')) $('subEditTextBtn').onclick = () => enterTextEditMode(state.selected.pageUid, target.id, false);
    if ($('subDupText')) $('subDupText').onclick = () => {
      const copy = JSON.parse(JSON.stringify(target));
      copy.id = nextUid('obj');
      delete copy.origBox;
      copy.x += 16;
      copy.y += 16;
      addObject(state.selected.pageUid, copy, false);
    };
    if ($('subDeleteSel')) $('subDeleteSel').onclick = () => deleteObject(state.selected.pageUid, target.id);
    return;
  }

  if (tool === 'forms') {
    const k = state.toolOpts.formKind;
    bar.innerHTML = `
      <span class="subbar-label">Forms · Click or drag on page</span>
      <button type="button" class="sub-pill${k === 'text' ? ' active' : ''}" data-fk="text">▭ Text Input</button>
      <button type="button" class="sub-pill${k === 'textarea' ? ' active' : ''}" data-fk="textarea">▤ Textarea</button>
      <button type="button" class="sub-pill${k === 'checkbox' ? ' active' : ''}" data-fk="checkbox">☑ Checkbox</button>
      <span class="subbar-sep"></span>
      <button type="button" class="sub-pill${k === 'check' ? ' active' : ''}" data-fk="check">✓ Checkmark</button>
      <button type="button" class="sub-pill${k === 'cross' ? ' active' : ''}" data-fk="cross">✕ Cross</button>
      <button type="button" class="sub-pill${k === 'dot' ? ' active' : ''}" data-fk="dot">● Bullet</button>
    `;
    bar.querySelectorAll('[data-fk]').forEach((b) => {
      b.onclick = () => { state.toolOpts.formKind = b.dataset.fk; renderSubbar(); };
    });
    return;
  }

  if (tool === 'annotate') {
    const m = state.toolOpts.annotateMode;
    const c = state.toolOpts.annotateColor;
    const colors = ['#FFD84D', '#4ADE80', '#FF6B57', '#67E8F9', '#C4B5FD', '#141414'];
    bar.innerHTML = `
      <span class="subbar-label">Annotate · Drag on page</span>
      <button type="button" class="sub-pill${m === 'highlight' ? ' active' : ''}" data-am="highlight">🖍️ Highlight</button>
      <button type="button" class="sub-pill${m === 'strike' ? ' active' : ''}" data-am="strike">S̶ Strike</button>
      <button type="button" class="sub-pill${m === 'underline' ? ' active' : ''}" data-am="underline">U̲ Underline</button>
      <button type="button" class="sub-pill${m === 'draw' ? ' active' : ''}" data-am="draw">✒️ Freehand Pen</button>
      <button type="button" class="sub-pill${m === 'note' ? ' active' : ''}" data-am="note">📝 Sticky Note</button>
      <span class="subbar-sep"></span>
      <div class="color-swatches">
        ${colors.map((hex) => `<button type="button" class="swatch${c === hex ? ' active' : ''}" data-ac="${hex}" style="background:${hex}"></button>`).join('')}
      </div>
      <label style="display:flex;align-items:center;gap:5px;font-size:11.5px;">Width
        <input id="subAnnW" type="number" min="1" max="14" value="${state.toolOpts.annotateWidth}" style="width:52px;padding:3px 6px;" />
      </label>
    `;
    bar.querySelectorAll('[data-am]').forEach((b) => {
      b.onclick = () => { state.toolOpts.annotateMode = b.dataset.am; renderSubbar(); };
    });
    bar.querySelectorAll('[data-ac]').forEach((b) => {
      b.onclick = () => { state.toolOpts.annotateColor = b.dataset.ac; renderSubbar(); };
    });
    $('subAnnW').onchange = (e) => { state.toolOpts.annotateWidth = Math.max(1, Math.min(14, Number(e.target.value) || 3)); };
    return;
  }

  if (tool === 'shapes') {
    const st = state.toolOpts.shapeType;
    bar.innerHTML = `
      <span class="subbar-label">Shapes · Drag on page</span>
      <button type="button" class="sub-pill${st === 'rect' ? ' active' : ''}" data-st="rect">▭ Rectangle</button>
      <button type="button" class="sub-pill${st === 'ellipse' ? ' active' : ''}" data-st="ellipse">◯ Ellipse</button>
      <button type="button" class="sub-pill${st === 'line' ? ' active' : ''}" data-st="line">╱ Line</button>
      <button type="button" class="sub-pill${st === 'arrow' ? ' active' : ''}" data-st="arrow">↗ Arrow</button>
      <span class="subbar-sep"></span>
      <label style="display:flex;align-items:center;gap:5px;font-size:11.5px;">Stroke
        <input id="subShStroke" type="color" value="${state.toolOpts.shapeStroke}" class="pop-color-inp" style="width:32px;height:26px;" />
      </label>
      <button type="button" id="subShFillToggle" class="sub-pill${state.toolOpts.shapeFill !== 'transparent' ? ' active' : ''}">Fill</button>
      <input id="subShFill" type="color" value="${state.toolOpts.shapeFill === 'transparent' ? '#FFD84D' : state.toolOpts.shapeFill}" class="pop-color-inp" style="width:32px;height:26px;" />
      <label style="display:flex;align-items:center;gap:5px;font-size:11.5px;">Width
        <input id="subShW" type="number" min="1" max="12" value="${state.toolOpts.shapeWidth}" style="width:50px;padding:3px 6px;" />
      </label>
    `;
    bar.querySelectorAll('[data-st]').forEach((b) => {
      b.onclick = () => { state.toolOpts.shapeType = b.dataset.st; renderSubbar(); };
    });
    $('subShStroke').oninput = (e) => { state.toolOpts.shapeStroke = e.target.value; };
    $('subShFillToggle').onclick = () => {
      state.toolOpts.shapeFill = state.toolOpts.shapeFill === 'transparent' ? $('subShFill').value : 'transparent';
      renderSubbar();
    };
    $('subShFill').oninput = (e) => {
      state.toolOpts.shapeFill = e.target.value;
      $('subShFillToggle').classList.add('active');
    };
    $('subShW').onchange = (e) => { state.toolOpts.shapeWidth = Math.max(1, Math.min(12, Number(e.target.value) || 2.5)); };
    return;
  }

  if (tool === 'whiteout') {
    const wf = state.toolOpts.whiteoutFill;
    bar.innerHTML = `
      <span class="subbar-label">Whiteout / Redact · Drag over content to hide</span>
      <button type="button" class="sub-pill${wf === '#FFFFFF' ? ' active' : ''}" data-wf="#FFFFFF">⬜ Pure White</button>
      <button type="button" class="sub-pill${wf === '#FFFDF7' ? ' active' : ''}" data-wf="#FFFDF7">📄 Warm Cream</button>
      <button type="button" class="sub-pill${wf === '#141414' ? ' active' : ''}" data-wf="#141414">⬛ Black Redact</button>
      <button type="button" id="subWoBorder" class="sub-pill${state.toolOpts.whiteoutBorder ? ' active' : ''}">Outline Border</button>
    `;
    bar.querySelectorAll('[data-wf]').forEach((b) => {
      b.onclick = () => { state.toolOpts.whiteoutFill = b.dataset.wf; renderSubbar(); };
    });
    $('subWoBorder').onclick = () => { state.toolOpts.whiteoutBorder = !state.toolOpts.whiteoutBorder; renderSubbar(); };
    return;
  }

  if (tool === 'stamps') {
    const sp = state.toolOpts.stampPreset;
    const today = new Date().toISOString().slice(0, 10);
    bar.innerHTML = `
      <span class="subbar-label">Stamps · Click anywhere on page to place</span>
      <button type="button" class="sub-pill${sp === 'APPROVED' ? ' active' : ''}" data-sp="APPROVED">✅ APPROVED</button>
      <button type="button" class="sub-pill${sp === 'CONFIDENTIAL' ? ' active' : ''}" data-sp="CONFIDENTIAL">🔴 CONFIDENTIAL</button>
      <button type="button" class="sub-pill${sp === 'DRAFT' ? ' active' : ''}" data-sp="DRAFT">🟡 DRAFT</button>
      <button type="button" class="sub-pill${sp === 'PAID' ? ' active' : ''}" data-sp="PAID">💳 PAID</button>
      <button type="button" class="sub-pill${sp === 'DATE' ? ' active' : ''}" data-sp="DATE">📅 ${today}</button>
      <button type="button" class="sub-pill${sp === 'CUSTOM' ? ' active' : ''}" data-sp="CUSTOM">🏷️ Custom</button>
      <input type="text" id="subStampCustom" maxlength="24" style="width:130px;padding:4px 8px;" placeholder="Custom stamp" />
    `;
    $('subStampCustom').value = state.toolOpts.stampCustomText || 'VERIFIED';
    bar.querySelectorAll('[data-sp]').forEach((b) => {
      b.onclick = () => { state.toolOpts.stampPreset = b.dataset.sp; renderSubbar(); };
    });
    $('subStampCustom').oninput = (e) => {
      state.toolOpts.stampCustomText = e.target.value;
      state.toolOpts.stampPreset = 'CUSTOM';
    };
    return;
  }

  if (tool === 'links') {
    bar.innerHTML = `
      <span class="subbar-label">Links Tool · Drag a box over any text or area to attach an external URL or Page Jump (double-click any link to edit)</span>
    `;
    return;
  }

  // Default Select tool subbar
  if (selObj) {
    const curOpacityPct = Math.round((selObj.opacity ?? 1) * 100);
    bar.innerHTML = `
      <span class="subbar-label">Selected: <strong id="subSelType"></strong></span>
      ${selObj.type === 'link' ? '<button type="button" id="subEditLink" class="pop-btn pop-btn-sm pop-btn-yellow">🔗 Edit Target</button>' : ''}
      <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;">Opacity
        <input type="range" id="subOpacity" min="20" max="100" value="${curOpacityPct}" style="width:76px;accent-color:var(--ink);" />
        <span id="subOpacityVal">${curOpacityPct}%</span>
      </label>
      <button type="button" id="subLayerFront" class="pop-btn pop-btn-sm" title="Bring to Front">⤒ Front</button>
      <button type="button" id="subLayerBack" class="pop-btn pop-btn-sm" title="Send to Back">⤓ Back</button>
      <button type="button" id="subDupSel" class="pop-btn pop-btn-sm">⧉ Duplicate</button>
      <button type="button" id="subDeleteSel" class="pop-btn pop-btn-sm pop-btn-coral">🗑 Delete</button>
    `;
    $('subSelType').textContent = selObj.type.replace('_', ' ').toUpperCase();
    if ($('subEditLink')) $('subEditLink').onclick = () => openLinkModal(state.selected.pageUid, selObj.id);
    $('subOpacity').oninput = (e) => {
      const pct = Number(e.target.value);
      selObj.opacity = pct / 100;
      $('subOpacityVal').textContent = `${pct}%`;
      renderPageOverlays(state.selected.pageUid);
    };
    $('subOpacity').onchange = () => pushHistory();
    $('subLayerFront').onclick = () => {
      const arr = state.objectsByPage[state.selected.pageUid] || [];
      const i = arr.findIndex((o) => o.id === selObj.id);
      if (i > -1 && i < arr.length - 1) {
        arr.push(arr.splice(i, 1)[0]);
        renderPageOverlays(state.selected.pageUid);
        pushHistory();
      }
    };
    $('subLayerBack').onclick = () => {
      const arr = state.objectsByPage[state.selected.pageUid] || [];
      const i = arr.findIndex((o) => o.id === selObj.id);
      if (i > 0) {
        arr.unshift(arr.splice(i, 1)[0]);
        renderPageOverlays(state.selected.pageUid);
        pushHistory();
      }
    };
    $('subDupSel').onclick = () => {
      const copy = JSON.parse(JSON.stringify(selObj));
      copy.id = nextUid('obj');
      if (copy.x !== undefined) { copy.x += 14; copy.y += 14; }
      if (copy.x1 !== undefined) { copy.x1 += 14; copy.y1 += 14; copy.x2 += 14; copy.y2 += 14; }
      if (copy.points) copy.points = copy.points.map((pt) => ({ x: pt.x + 14, y: pt.y + 14 }));
      addObject(state.selected.pageUid, copy);
    };
    $('subDeleteSel').onclick = () => deleteObject(state.selected.pageUid, selObj.id);
  } else {
    bar.innerHTML = `
      <span class="subbar-label">💡 Tip: Pick <strong>Text (T)</strong> to rewrite PDF text, <strong>Stamps (P)</strong> for APPROVED / Date stamps, or press <strong>↑↓←→</strong> to nudge selected items.</span>
    `;
  }
}

// =========================================================
// FIND & REPLACE ACROSS ALL PAGES
// =========================================================
function runFindSearch() {
  const query = $('inpFindText').value;
  const matchCase = $('chkFindCase').checked;

  document.querySelectorAll('.pdf-existing-span').forEach((el) => {
    el.classList.remove('find-match', 'find-match-active');
  });

  state.findMatches = [];
  state.findActiveIdx = 0;

  if (!query) {
    $('lblFindCount').textContent = '0 matches';
    return;
  }

  const needle = matchCase ? query : query.toLowerCase();

  for (const page of state.pages) {
    for (const item of page.textItems) {
      const hay = matchCase ? item.str : item.str.toLowerCase();
      if (hay.includes(needle)) {
        state.findMatches.push({ pageUid: page.uid, item });
        const el = document.querySelector(`.pdf-existing-span[data-item-id="${item.id}"]`);
        el?.classList.add('find-match');
      }
    }
  }

  $('lblFindCount').textContent = `${state.findMatches.length} match${state.findMatches.length === 1 ? '' : 'es'}`;
  highlightActiveMatch();
}

function highlightActiveMatch() {
  document.querySelectorAll('.find-match-active').forEach((el) => el.classList.remove('find-match-active'));
  if (!state.findMatches.length) return;
  const m = state.findMatches[state.findActiveIdx % state.findMatches.length];
  const el = document.querySelector(`.pdf-existing-span[data-item-id="${m.item.id}"]`);
  if (el) {
    el.classList.add('find-match-active');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

function replaceMatchItem(match, query, replacement, matchCase) {
  const flags = matchCase ? 'g' : 'gi';
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const updatedStr = match.item.str.replace(new RegExp(escaped, flags), replacement);

  const obj = {
    id: nextUid('obj'),
    type: 'text',
    x: Math.max(0, match.item.x - 1),
    y: Math.max(0, match.item.y - 1),
    w: Math.max(40, match.item.w + 8),
    h: Math.max(16, match.item.h + 2),
    text: updatedStr,
    fontFamily: inferFontFamily(match.item.fontName),
    fontSize: Math.max(8, Math.min(72, Math.round(match.item.fontSize))),
    bold: /bold/i.test(match.item.fontName || ''),
    italic: /italic|oblique/i.test(match.item.fontName || ''),
    color: '#141414',
    bgFill: '#FFFFFF',
    replacedOriginal: true
  };
  if (!state.objectsByPage[match.pageUid]) state.objectsByPage[match.pageUid] = [];
  state.objectsByPage[match.pageUid].push(obj);
}

$('inpFindText').addEventListener('input', runFindSearch);
$('chkFindCase').addEventListener('change', runFindSearch);
$('btnFindNext').addEventListener('click', () => {
  if (!state.findMatches.length) return;
  state.findActiveIdx = (state.findActiveIdx + 1) % state.findMatches.length;
  highlightActiveMatch();
});
$('btnReplaceOne').addEventListener('click', () => {
  const query = $('inpFindText').value;
  if (!query || !state.findMatches.length) return;
  const m = state.findMatches[state.findActiveIdx % state.findMatches.length];
  replaceMatchItem(m, query, $('inpReplaceText').value, $('chkFindCase').checked);
  renderPageOverlays(m.pageUid);
  pushHistory();
  state.findActiveIdx = (state.findActiveIdx + 1) % state.findMatches.length;
  highlightActiveMatch();
  showToast('Replaced match on page!', 'success');
});
$('btnReplaceAll').addEventListener('click', () => {
  const query = $('inpFindText').value;
  if (!query || !state.findMatches.length) return showToast('No matches found to replace.', 'error');
  const replacement = $('inpReplaceText').value;
  const matchCase = $('chkFindCase').checked;
  const count = state.findMatches.length;
  state.findMatches.forEach((m) => replaceMatchItem(m, query, replacement, matchCase));
  renderAllOverlays();
  pushHistory();
  showToast(`Replaced all ${count} occurrence(s) across PDF!`, 'success');
});
$('btnCloseFind').addEventListener('click', () => {
  $('findReplaceBar').classList.add('hidden');
  document.querySelectorAll('.pdf-existing-span').forEach((el) => el.classList.remove('find-match', 'find-match-active'));
});

// =========================================================
// IMAGE INSERTION
// =========================================================
$('inpInsertImage').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    validateImageFile(file);
  } catch (err) {
    showToast(err.message, 'error');
    e.target.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = reader.result;
    if (!isSafeImageDataUrl(dataUrl)) {
      return showToast('Blocked unsupported image format.', 'error');
    }
    const img = new Image();
    img.onload = () => {
      const targetUid = state.activePageUid || state.pages[0]?.uid;
      if (!targetUid) return;
      const page = state.pages.find((p) => p.uid === targetUid);
      const maxW = Math.min(220, (page?.ptW || 595) * 0.45);
      const ratio = img.naturalWidth / Math.max(1, img.naturalHeight);
      const w = Math.min(maxW, img.naturalWidth);
      const h = w / ratio;
      addObject(targetUid, {
        id: nextUid('obj'),
        type: 'image',
        x: Math.max(24, ((page?.ptW || 595) - w) / 2),
        y: Math.max(40, ((page?.ptH || 842) - h) / 3),
        w,
        h,
        dataUrl,
        opacity: 1
      });
      setActiveTool('select');
      showToast('Image placed! Drag to position or corner-drag to resize.', 'success');
    };
    img.src = dataUrl;
  };
  reader.readAsDataURL(file);
  e.target.value = '';
});

// =========================================================
// SIGNATURE STUDIO (DRAW / TYPE / UPLOAD + LOCAL STORAGE)
// =========================================================
function loadSavedSignatures() {
  try {
    const parsed = JSON.parse(localStorage.getItem('pdfbite_signatures_v1') || '[]');
    return Array.isArray(parsed) ? parsed.filter(isSafeImageDataUrl).slice(0, 6) : [];
  } catch {
    return [];
  }
}

function persistSignatures() {
  try {
    localStorage.setItem('pdfbite_signatures_v1', JSON.stringify(state.savedSignatures.slice(0, 6)));
  } catch { /* ignore quota */ }
}

const signCanvas = $('signCanvas');
const signCtx = signCanvas.getContext('2d');
let signDrawing = false;
let signHasInk = false;

function clearSignPad() {
  signCtx.clearRect(0, 0, signCanvas.width, signCanvas.height);
  signHasInk = false;
}

signCanvas.addEventListener('pointerdown', (e) => {
  signDrawing = true;
  signHasInk = true;
  const rect = signCanvas.getBoundingClientRect();
  const x = (e.clientX - rect.left) * (signCanvas.width / rect.width);
  const y = (e.clientY - rect.top) * (signCanvas.height / rect.height);
  signCtx.beginPath();
  signCtx.moveTo(x, y);
  signCtx.strokeStyle = state.signInkColor;
  signCtx.lineWidth = 3.2;
  signCtx.lineCap = 'round';
  signCtx.lineJoin = 'round';
});
signCanvas.addEventListener('pointermove', (e) => {
  if (!signDrawing) return;
  const rect = signCanvas.getBoundingClientRect();
  const x = (e.clientX - rect.left) * (signCanvas.width / rect.width);
  const y = (e.clientY - rect.top) * (signCanvas.height / rect.height);
  signCtx.lineTo(x, y);
  signCtx.stroke();
});
window.addEventListener('pointerup', () => { signDrawing = false; });

$('btnClearSignPad').addEventListener('click', clearSignPad);

document.querySelectorAll('#signInkSwatches .swatch').forEach((sw) => {
  sw.addEventListener('click', () => {
    document.querySelectorAll('#signInkSwatches .swatch').forEach((s) => s.classList.remove('active'));
    sw.classList.add('active');
    state.signInkColor = sw.dataset.color;
  });
});

document.querySelectorAll('#signModeTabs .kds-subtab').forEach((tab) => {
  tab.addEventListener('click', () => {
    state.signMode = tab.dataset.signTab;
    document.querySelectorAll('#signModeTabs .kds-subtab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    $('signPaneDraw').classList.toggle('hidden', state.signMode !== 'draw');
    $('signPaneType').classList.toggle('hidden', state.signMode !== 'type');
    $('signPaneUpload').classList.toggle('hidden', state.signMode !== 'upload');
  });
});

$('inpTypeSignature').addEventListener('input', () => {
  const txt = $('inpTypeSignature').value || 'Signature';
  document.querySelectorAll('#typeSignOptions .type-sign-card').forEach((card) => {
    card.textContent = txt;
  });
});

document.querySelectorAll('#typeSignOptions .type-sign-card').forEach((card) => {
  card.style.fontFamily = card.dataset.font;
  card.addEventListener('click', () => {
    document.querySelectorAll('#typeSignOptions .type-sign-card').forEach((c) => c.classList.remove('active'));
    card.classList.add('active');
    state.signTypeFont = card.dataset.font;
  });
});

$('btnTriggerSignUpload').addEventListener('click', () => $('inpSignUpload').click());
$('inpSignUpload').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    validateImageFile(file);
  } catch (err) {
    showToast(err.message, 'error');
    e.target.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    if (!isSafeImageDataUrl(reader.result)) {
      return showToast('Blocked unsupported signature image.', 'error');
    }
    state.signUploadDataUrl = reader.result;
    $('signUploadPreview').src = reader.result;
    $('signUploadPreview').classList.remove('hidden');
  };
  reader.readAsDataURL(file);
  e.target.value = '';
});

function trimCanvasToDataUrl(srcCanvas) {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const ctx = srcCanvas.getContext('2d');
  const data = ctx.getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = 0, maxY = 0;
  let found = false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 10) {
        found = true;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (!found) return null;
  const pad = 10;
  const tw = Math.min(w, maxX - minX + pad * 2);
  const th = Math.min(h, maxY - minY + pad * 2);
  const out = document.createElement('canvas');
  out.width = tw;
  out.height = th;
  out.getContext('2d').drawImage(srcCanvas, Math.max(0, minX - pad), Math.max(0, minY - pad), tw, th, 0, 0, tw, th);
  return out.toDataURL('image/png');
}

function renderTypedSignatureDataUrl(text, fontCss) {
  const c = document.createElement('canvas');
  c.width = 640;
  c.height = 170;
  const ctx = c.getContext('2d');
  ctx.font = `700 64px ${fontCss}`;
  ctx.fillStyle = state.signInkColor || '#141414';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 24, 88);
  return trimCanvasToDataUrl(c);
}

function renderSavedSignatures() {
  const row = $('savedSignaturesRow');
  row.textContent = '';
  if (!state.savedSignatures.length) {
    const msg = document.createElement('small');
    msg.style.color = 'var(--muted)';
    msg.style.fontWeight = '700';
    msg.textContent = 'No saved signatures yet — draw or type one above.';
    row.appendChild(msg);
    return;
  }
  state.savedSignatures.filter(isSafeImageDataUrl).forEach((dataUrl) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'saved-sign-chip';
    chip.title = 'Click to place on PDF';
    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = 'Saved signature';
    chip.appendChild(img);
    chip.onclick = () => {
      placeSignatureOnActivePage(dataUrl);
      $('signModal').classList.add('hidden');
    };
    row.appendChild(chip);
  });
}

function openSignModal() {
  renderSavedSignatures();
  $('signModal').classList.remove('hidden');
}

function placeSignatureOnActivePage(dataUrl) {
  const targetUid = state.activePageUid || state.pages[0]?.uid;
  if (!targetUid) return;
  const page = state.pages.find((p) => p.uid === targetUid);
  const img = new Image();
  img.onload = () => {
    const w = 175;
    const h = Math.max(32, w / (img.naturalWidth / Math.max(1, img.naturalHeight)));
    addObject(targetUid, {
      id: nextUid('obj'),
      type: 'signature',
      x: Math.max(40, ((page?.ptW || 595) - w) / 2),
      y: Math.max(80, (page?.ptH || 842) * 0.72),
      w,
      h,
      dataUrl,
      opacity: 1
    });
    setActiveTool('select');
    showToast('Signature placed! Drag it onto the signature line.', 'success');
  };
  img.src = dataUrl;
}

$('btnSaveAndPlaceSign').addEventListener('click', () => {
  let dataUrl = null;
  if (state.signMode === 'draw') {
    if (!signHasInk) return showToast('Draw your signature on the pad first.', 'error');
    dataUrl = trimCanvasToDataUrl(signCanvas);
  } else if (state.signMode === 'type') {
    const txt = ($('inpTypeSignature').value || '').trim();
    if (!txt) return showToast('Type your name first.', 'error');
    dataUrl = renderTypedSignatureDataUrl(txt, state.signTypeFont);
  } else {
    dataUrl = state.signUploadDataUrl;
    if (!dataUrl) return showToast('Upload a signature image first.', 'error');
  }

  if (!dataUrl) return showToast('Could not capture signature.', 'error');
  state.savedSignatures = [dataUrl, ...state.savedSignatures.filter((s) => s !== dataUrl)].slice(0, 6);
  persistSignatures();
  placeSignatureOnActivePage(dataUrl);
  $('signModal').classList.add('hidden');
});

$('btnCloseSignModal').addEventListener('click', () => $('signModal').classList.add('hidden'));

// =========================================================
// LINK EDITOR MODAL
// =========================================================
function openLinkModal(pageUid, objId) {
  const obj = (state.objectsByPage[pageUid] || []).find((o) => o.id === objId);
  if (!obj) return;
  state.editingLinkRef = { pageUid, objId };
  $('selLinkType').value = obj.linkType || 'url';
  $('inpLinkUrl').value = obj.url || 'https://example.com';
  $('inpLinkPage').value = obj.targetPage || 1;
  $('inpLinkPage').max = String(state.pages.length || 1);
  toggleLinkTypeFields();
  $('linkModal').classList.remove('hidden');
}

function toggleLinkTypeFields() {
  const isPage = $('selLinkType').value === 'page';
  $('linkUrlWrap').classList.toggle('hidden', isPage);
  $('linkPageWrap').classList.toggle('hidden', !isPage);
}

$('selLinkType').addEventListener('change', toggleLinkTypeFields);
$('btnCloseLinkModal').addEventListener('click', () => $('linkModal').classList.add('hidden'));
$('btnSaveLinkObj').addEventListener('click', () => {
  if (!state.editingLinkRef) return;
  const { pageUid, objId } = state.editingLinkRef;
  const obj = (state.objectsByPage[pageUid] || []).find((o) => o.id === objId);
  if (obj) {
    const nextType = $('selLinkType').value;
    if (nextType === 'url') {
      const safe = sanitizeExternalUrl($('inpLinkUrl').value);
      if (!safe) {
        return showToast('Only https://, http://, or mailto: links are allowed.', 'error');
      }
      obj.url = safe;
    }
    obj.linkType = nextType;
    obj.targetPage = Math.max(1, Math.min(state.pages.length, Number($('inpLinkPage').value) || 1));
    renderPageOverlays(pageUid);
    pushHistory();
  }
  $('linkModal').classList.add('hidden');
});
$('btnDeleteLinkObj').addEventListener('click', () => {
  if (state.editingLinkRef) {
    deleteObject(state.editingLinkRef.pageUid, state.editingLinkRef.objId);
  }
  $('linkModal').classList.add('hidden');
});

// =========================================================
// ORGANIZE PAGES SCREEN
// =========================================================
async function renderOrganizeGrid() {
  const grid = $('organizeGrid');
  if (!state.pages.length) {
    $('orgStatusCopy').textContent = 'No PDF open yet. Click Open PDF or Load Sample in the Editor.';
    grid.innerHTML = `
      <div class="pop-box bg-white" style="grid-column:1/-1;text-align:center;padding:34px;">
        <div style="font-size:40px;margin-bottom:8px;">📑</div>
        <h3 style="margin:0 0 6px;">No Document Loaded</h3>
        <p style="margin:0 0 14px;color:var(--muted);font-weight:700;">Open a PDF to reorder, rotate, duplicate, or extract pages visually.</p>
        <button type="button" class="pop-btn pop-btn-yellow" id="btnOrgEmptySample">📄 Load Sample PDF</button>
      </div>
    `;
    $('btnOrgEmptySample').onclick = async () => {
      await loadSamplePdf();
      renderOrganizeGrid();
    };
    return;
  }

  $('orgStatusCopy').textContent = `${state.filename} · ${state.pages.length} page(s) · Drag cards or use arrows to reorder.`;
  grid.innerHTML = '';

  let dragFromIdx = null;

  for (let i = 0; i < state.pages.length; i++) {
    const p = state.pages[i];
    const card = document.createElement('div');
    card.className = `org-page-card${state.orgSelectedUids.has(p.uid) ? ' selected-page' : ''}`;
    card.draggable = true;

    const head = document.createElement('div');
    head.className = 'org-page-head';
    head.innerHTML = `
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
        <input type="checkbox" ${state.orgSelectedUids.has(p.uid) ? 'checked' : ''} />
        <span>Page ${i + 1}</span>
      </label>
      <span class="pill-sticker bg-yellow">${p.rotation}°</span>
    `;
    head.querySelector('input').addEventListener('change', (ev) => {
      if (ev.target.checked) state.orgSelectedUids.add(p.uid);
      else state.orgSelectedUids.delete(p.uid);
      card.classList.toggle('selected-page', ev.target.checked);
    });

    const thumbBox = document.createElement('div');
    thumbBox.className = 'org-thumb-box';
    const canvas = document.createElement('canvas');
    thumbBox.appendChild(canvas);

    const actions = document.createElement('div');
    actions.className = 'org-page-actions';
    actions.innerHTML = `
      <button type="button" class="page-mini-btn" data-act="up" ${i === 0 ? 'disabled' : ''}>←</button>
      <button type="button" class="page-mini-btn" data-act="rotR" title="Rotate 90°">↻</button>
      <button type="button" class="page-mini-btn" data-act="dup" title="Duplicate">⧉</button>
      <button type="button" class="page-mini-btn danger" data-act="del" ${state.pages.length <= 1 ? 'disabled' : ''}>🗑</button>
      <button type="button" class="page-mini-btn" data-act="down" ${i === state.pages.length - 1 ? 'disabled' : ''}>→</button>
    `;
    actions.querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = () => handlePageAction(p.uid, b.dataset.act);
    });

    // Drag-and-drop reorder
    card.addEventListener('dragstart', () => { dragFromIdx = i; });
    card.addEventListener('dragover', (ev) => ev.preventDefault());
    card.addEventListener('drop', async (ev) => {
      ev.preventDefault();
      if (dragFromIdx === null || dragFromIdx === i) return;
      const [moved] = state.pages.splice(dragFromIdx, 1);
      state.pages.splice(i, 0, moved);
      await renderAllPages();
      await renderOrganizeGrid();
      pushHistory();
    });

    card.append(head, thumbBox, actions);
    grid.appendChild(card);
    await renderPageToCanvas(state.pdfJsDoc, p, canvas, 0.32);
  }
}

$('btnOrgUpload').addEventListener('click', () => $('inpOpenPdf').click());
$('btnOrgAddBlank').addEventListener('click', async () => {
  if (!state.pages.length) {
    const bytes = await createBlankPdfBytes('A4');
    await loadPdfIntoEditor(bytes, 'blank-document.pdf');
    await renderOrganizeGrid();
    return;
  }
  const lastUid = state.pages[state.pages.length - 1].uid;
  await handlePageAction(lastUid, 'addBelow');
});
$('btnOrgExtractSelected').addEventListener('click', async () => {
  if (!state.pages.length) return showToast('Open a PDF first.', 'error');
  const selectedIndices = [];
  state.pages.forEach((p, idx) => {
    if (state.orgSelectedUids.has(p.uid)) selectedIndices.push(idx);
  });
  if (!selectedIndices.length) return showToast('Tick at least one page checkbox to extract.', 'error');
  try {
    const compiled = await compileEditedPdf(state.sourceBytes, state.pages, state.objectsByPage);
    const extracted = await extractPdfPages(compiled, selectedIndices);
    const base = state.filename.replace(/\.pdf$/i, '');
    triggerBlobDownload(extracted, `${base}-selected-pages.pdf`);
    showToast(`Extracted ${selectedIndices.length} selected page(s)!`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});
$('btnOrgBackToEditor').addEventListener('click', () => switchView('editor'));

// =========================================================
// APPLY CHANGES & EXPORT / VAULT SAVE
// =========================================================
async function recompileForExportModal() {
  const bytes = await compileEditedPdf(state.sourceBytes, state.pages, state.objectsByPage, {
    flattenForms: $('chkExportFlatten')?.checked,
    stripMetadata: $('chkExportStripMeta')?.checked
  });
  state.compiledBytes = bytes;
  $('expPages').textContent = String(state.pages.length);
  $('expEdits').textContent = String(getTotalEditCount());
  $('expSize').textContent = formatBytes(bytes.length);
}

async function compileAndOpenExportModal() {
  if (!state.pages.length) return showToast('Open a PDF first.', 'error');
  try {
    $('btnApplyChanges').disabled = true;
    $('btnApplyChanges').textContent = 'Compiling...';
    const base = (state.filename || 'document.pdf').replace(/\.pdf$/i, '');
    $('inpExportFilename').value = `${base}-edited.pdf`;
    await recompileForExportModal();
    $('exportModal').classList.remove('hidden');
  } catch (err) {
    showToast(`Export error: ${err.message}`, 'error');
  } finally {
    $('btnApplyChanges').disabled = false;
    $('btnApplyChanges').textContent = 'Apply Changes →';
  }
}

$('chkExportFlatten').addEventListener('change', () => {
  if (!$('exportModal').classList.contains('hidden')) recompileForExportModal();
});
$('chkExportStripMeta').addEventListener('change', () => {
  if (!$('exportModal').classList.contains('hidden')) recompileForExportModal();
});

$('btnApplyChanges').addEventListener('click', compileAndOpenExportModal);
$('btnCloseExportModal').addEventListener('click', () => $('exportModal').classList.add('hidden'));
$('btnContinueEditing').addEventListener('click', () => $('exportModal').classList.add('hidden'));

$('btnDownloadFinalPdf').addEventListener('click', () => {
  if (!state.compiledBytes) return;
  const outName = $('inpExportFilename').value.trim() || 'edited-document.pdf';
  triggerBlobDownload(state.compiledBytes, outName.toLowerCase().endsWith('.pdf') ? outName : `${outName}.pdf`);
  showToast(`Downloaded ${outName}!`, 'success');
});

async function saveCurrentToVault(useCompiled = false) {
  if (!state.pages.length) return showToast('Open a PDF in Editor first.', 'error');
  try {
    const bytes = useCompiled && state.compiledBytes
      ? state.compiledBytes
      : await compileEditedPdf(state.sourceBytes, state.pages, state.objectsByPage);
    const outName = useCompiled ? ($('inpExportFilename').value.trim() || state.filename) : state.filename;
    const saved = await toolkitApi.savePdfToVault(bytes, outName, state.pages.length, getTotalEditCount());
    showToast(`Saved "${saved.name}" to Local Vault!`, 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

$('btnSaveFinalToVault').addEventListener('click', () => saveCurrentToVault(true));
$('btnQuickSaveVault').addEventListener('click', () => saveCurrentToVault(false));
$('btnVaultSaveCurrent').addEventListener('click', () => saveCurrentToVault(false));
$('btnVaultWipeAll').addEventListener('click', async () => {
  if (!window.confirm('Erase all saved Local Vault PDFs and saved signatures from this browser?')) return;
  try {
    await toolkitApi.wipeVault();
    state.savedSignatures = [];
    localStorage.removeItem('pdfbite_signatures_v1');
    showToast('All local Vault PDFs & saved signatures wiped.', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

// =========================================================
// LANDING / SAMPLE / UPLOAD / DRAG-AND-DROP / SHORTCUTS
// =========================================================
async function loadSamplePdf(initialTool = null) {
  try {
    const bytes = await generateSamplePdfBytes();
    await loadPdfIntoEditor(bytes, 'PDFBite-Sample-Agreement.pdf', initialTool);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

$('btnLoadSample').addEventListener('click', () => loadSamplePdf('text'));
$('btnGuideLoadSample').addEventListener('click', async () => {
  $('guideModal').classList.add('hidden');
  await loadSamplePdf('text');
  switchView('editor');
});
$('btnNewBlankA4').addEventListener('click', async () => {
  await loadPdfIntoEditor(await createBlankPdfBytes('A4'), 'blank-a4.pdf', 'text');
});
$('btnNewBlankLetter').addEventListener('click', async () => {
  await loadPdfIntoEditor(await createBlankPdfBytes('LETTER'), 'blank-letter.pdf', 'text');
});
$('btnHeroVault').addEventListener('click', () => switchView('vault'));
$('btnHeroUpload').addEventListener('click', () => $('inpOpenPdf').click());
$('btnOpenAnother').addEventListener('click', () => $('inpOpenPdf').click());

$('inpOpenPdf').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (file) {
    await openFileObject(file);
    if (state.view === 'organize') renderOrganizeGrid();
  }
  e.target.value = '';
});

$('inpDocFilename').addEventListener('input', (e) => {
  state.filename = e.target.value || 'document.pdf';
  updateBadges();
});

// Landing Tool Showcase Cards -> load Sample PDF into tool OR jump to Toolkit tab!
document.querySelectorAll('.tool-card-btn').forEach((card) => {
  card.addEventListener('click', async () => {
    if (card.dataset.launchKit) {
      switchView('toolkit');
      toolkitApi.activateToolkitTab(card.dataset.launchKit);
      return;
    }
    const tool = card.dataset.launchTool;
    await loadSamplePdf(tool === 'sign' || tool === 'images' || tool === 'find' ? 'select' : tool);
    if (tool === 'find') setActiveTool('find');
    if (tool === 'sign') openSignModal();
  });
});

// Global Drag & Drop PDF anywhere on the window or hero
const heroDrop = $('heroDropzone');
const globalOverlay = $('globalDropOverlay');
let globalDragDepth = 0;

window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  globalDragDepth++;
  globalOverlay.classList.remove('hidden');
});
window.addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
});
window.addEventListener('dragleave', (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  globalDragDepth = Math.max(0, globalDragDepth - 1);
  if (globalDragDepth === 0) globalOverlay.classList.add('hidden');
});
window.addEventListener('drop', async (e) => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  globalDragDepth = 0;
  globalOverlay.classList.add('hidden');
  heroDrop.classList.remove('drag-over');
  const file = Array.from(e.dataTransfer.files).find((f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'));
  if (file) {
    await openFileObject(file);
    switchView('editor');
  } else {
    showToast('Please drop a valid .pdf file.', 'error');
  }
});

// Active Page Scroll Tracking for Thumbnail Rail
let pageScrollObserver = null;
function attachPageScrollObserver() {
  if (pageScrollObserver) pageScrollObserver.disconnect();
  if (!('IntersectionObserver' in window)) return;
  pageScrollObserver = new IntersectionObserver((entries) => {
    const visible = entries.filter((en) => en.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
    if (!visible.length) return;
    const uid = visible[0].target.dataset.pageUid;
    if (uid && uid !== state.activePageUid) {
      state.activePageUid = uid;
      const idx = state.pages.findIndex((p) => p.uid === uid);
      document.querySelectorAll('#thumbList .thumb-item').forEach((el, i) => {
        el.classList.toggle('active', i === idx);
      });
    }
  }, { threshold: [0.35, 0.6] });

  document.querySelectorAll('.pdf-page-shell').forEach((el) => pageScrollObserver.observe(el));
}

// Zoom, Fit Width, Print, Undo/Redo, Thumbnail Toggle, Rail Add Blank
$('btnUndo').addEventListener('click', () => restoreHistory(state.historyIndex - 1));
$('btnRedo').addEventListener('click', () => restoreHistory(state.historyIndex + 1));
$('btnZoomIn').addEventListener('click', async () => {
  state.zoom = Math.min(2.2, Math.round((state.zoom + 0.15) * 100) / 100);
  $('lblZoomPct').textContent = `${Math.round(state.zoom * 100)}%`;
  await renderAllPages();
  attachPageScrollObserver();
});
$('btnZoomOut').addEventListener('click', async () => {
  state.zoom = Math.max(0.55, Math.round((state.zoom - 0.15) * 100) / 100);
  $('lblZoomPct').textContent = `${Math.round(state.zoom * 100)}%`;
  await renderAllPages();
  attachPageScrollObserver();
});
$('btnZoomFit').addEventListener('click', async () => {
  if (!state.pages.length) return;
  const vpW = Math.max(320, $('pagesViewport').clientWidth - 48);
  const pagePtW = state.pages[0].ptW || 595.28;
  state.zoom = Math.max(0.55, Math.min(2.0, Math.round((vpW / pagePtW) * 100) / 100));
  $('lblZoomPct').textContent = `${Math.round(state.zoom * 100)}%`;
  await renderAllPages();
  attachPageScrollObserver();
});
$('btnPrintPdf').addEventListener('click', async () => {
  if (!state.pages.length) return showToast('Open a PDF first.', 'error');
  try {
    showToast('Preparing print-ready PDF locally...');
    const bytes = await compileEditedPdf(state.sourceBytes, state.pages, state.objectsByPage);
    const blob = new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) {
    showToast(`Print preview error: ${err.message}`, 'error');
  }
});
$('btnToggleThumbs').addEventListener('click', () => {
  state.showThumbs = !state.showThumbs;
  $('editorStage').classList.toggle('thumbs-hidden', !state.showThumbs);
});
$('btnRailAddBlank').addEventListener('click', () => {
  const target = state.activePageUid || state.pages[state.pages.length - 1]?.uid;
  if (target) handlePageAction(target, 'addBelow');
});

// Guide & Privacy modals
$('btnOpenGuide').addEventListener('click', () => $('guideModal').classList.remove('hidden'));
$('btnCloseGuide').addEventListener('click', () => $('guideModal').classList.add('hidden'));
$('btnPrivacyPill').addEventListener('click', () => {
  showToast('🔒 100% Local Browser Engine: All PDF rendering & editing stays on your device — zero cloud upload!', 'success');
});

// Register offline service worker (works on HTTPS & localhost)
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)
    || document.activeElement?.isContentEditable;

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !inInput) {
    e.preventDefault();
    if (e.shiftKey) restoreHistory(state.historyIndex + 1);
    else restoreHistory(state.historyIndex - 1);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !inInput) {
    e.preventDefault();
    restoreHistory(state.historyIndex + 1);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && state.pages.length && state.view === 'editor') {
    e.preventDefault();
    compileAndOpenExportModal();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && state.pages.length && state.view === 'editor') {
    e.preventDefault();
    $('findReplaceBar').classList.remove('hidden');
    $('inpFindText').focus();
    return;
  }
  if (e.key === 'Escape') {
    if (state.editingTextId) {
      const activeUid = state.selected?.pageUid;
      state.editingTextId = null;
      pushHistory();
      if (activeUid) renderPageOverlays(activeUid);
      return;
    }
    $('signModal').classList.add('hidden');
    $('linkModal').classList.add('hidden');
    $('exportModal').classList.add('hidden');
    $('guideModal').classList.add('hidden');
    if (state.pages.length) setActiveTool('select');
    return;
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && !inInput && state.selected) {
    e.preventDefault();
    deleteObject(state.selected.pageUid, state.selected.objId);
    return;
  }

  // Fine arrow-key nudging for selected object (1pt, or 10pt with Shift)
  if (!inInput && state.selected && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
    const obj = getSelectedObject();
    if (obj) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
      const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
      if (obj.type === 'draw') {
        obj.points = obj.points.map((pt) => ({ x: pt.x + dx, y: pt.y + dy }));
      } else if (obj.type === 'line' || obj.type === 'arrow') {
        obj.x1 += dx; obj.y1 += dy; obj.x2 += dx; obj.y2 += dy;
      } else {
        obj.x = Math.max(0, obj.x + dx);
        obj.y = Math.max(0, obj.y + dy);
      }
      renderPageOverlays(state.selected.pageUid);
      pushHistory();
      return;
    }
  }

  // Single-key tool switching when not typing in an input
  if (!inInput && !e.ctrlKey && !e.metaKey && !e.altKey && state.pages.length && state.view === 'editor') {
    const keyMap = { v: 'select', t: 'text', l: 'links', f: 'forms', w: 'whiteout', a: 'annotate', h: 'shapes', p: 'stamps', s: 'sign' };
    const nextTool = keyMap[e.key.toLowerCase()];
    if (nextTool) {
      e.preventDefault();
      setActiveTool(nextTool);
    }
  }
});

// Initial vault count refresh
toolkitApi.refreshVault();
