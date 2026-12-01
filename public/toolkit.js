import {
  loadPdfJsDocument,
  mergePdfBuffers,
  parsePageRanges,
  extractPdfPages,
  imagesToPdfBytes,
  applyWatermarkAndPageNumbers,
  readPdfMetadata,
  updatePdfMetadata,
  compressPdfBytes,
  extractPdfPagesForDocx,
  toWinAnsiSafe,
  hexToPdfRgb,
  triggerBlobDownload,
  formatBytes,
  validatePdfBytes,
  validateImageFile,
  isSafeImageDataUrl
} from './pdf-engine.js';
import {
  buildDocxFromPdfPages,
  analyzePageLayout,
  parseDocxToBlocks,
  convertDocxToPdfBytes
} from './docx-engine.js';

export function initToolkitAndVault({ showToast, getActivePdfBytes, getActiveFilename, openPdfInEditor }) {
  // Toolkit state
  const mergeFiles = []; // { name, bytes, pageCount }
  let splitSource = null; // { name, bytes, pageCount }
  let pdf2ImgSource = null; // { name, bytes }
  const img2PdfItems = []; // { name, dataUrl, size }
  let wmSource = null; // { name, bytes, pageCount }
  let compressSource = null; // { name, bytes, pageCount }
  let metaSource = null; // { name, bytes }
  let pdf2WordSource = null; // { name, bytes, pageCount }
  let word2PdfSource = null; // { name, bytes }

  const $ = (id) => document.getElementById(id);

  function activateToolkitTab(target) {
    document.querySelectorAll('#toolkitTabs .kds-subtab').forEach((b) => {
      b.classList.toggle('active', b.dataset.kitTab === target);
    });
    document.querySelectorAll('.kit-pane').forEach((pane) => pane.classList.add('hidden'));
    const map = {
      merge: 'kitPaneMerge',
      split: 'kitPaneSplit',
      pdf2word: 'kitPanePdf2word',
      word2pdf: 'kitPaneWord2pdf',
      compress: 'kitPaneCompress',
      pdf2img: 'kitPanePdf2img',
      img2pdf: 'kitPaneImg2pdf',
      watermark: 'kitPaneWatermark',
      meta: 'kitPaneMeta'
    };
    $(map[target])?.classList.remove('hidden');
  }

  // Sub-tabs switching inside Toolkit
  document.querySelectorAll('#toolkitTabs .kds-subtab').forEach((btn) => {
    btn.addEventListener('click', () => activateToolkitTab(btn.dataset.kitTab));
  });

  async function inspectPdfBytes(bytes) {
    validatePdfBytes(bytes);
    const doc = await window.PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    return doc.getPageCount();
  }

  // =====================================
  // 1. MERGE PDFS
  // =====================================
  function renderMergeList() {
    const container = $('mergeFileList');
    const canMerge = mergeFiles.length >= 2;
    $('btnMergeDownload').disabled = !canMerge;
    $('btnMergeOpenEditor').disabled = !canMerge;

    if (!mergeFiles.length) {
      container.className = 'kit-list empty-kit-list';
      container.textContent = 'Add 2 or more local PDF files to reorder and combine them into one PDF.';
      return;
    }

    container.className = 'kit-list';
    container.innerHTML = '';
    mergeFiles.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'kit-item-row';
      row.innerHTML = `
        <div>📄 ${idx + 1}. ${escapeHtml(item.name)} <span class="pill-sticker bg-yellow" style="margin-left:6px;">${item.pageCount} pg</span> <small style="color:var(--muted);margin-left:6px;">${formatBytes(item.bytes.length)}</small></div>
        <div class="hero-btn-row">
          <button type="button" class="page-mini-btn" data-act="up" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="page-mini-btn" data-act="down" ${idx === mergeFiles.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="page-mini-btn danger" data-act="del">✕</button>
        </div>
      `;
      row.querySelector('[data-act="up"]').onclick = () => {
        if (idx > 0) {
          [mergeFiles[idx - 1], mergeFiles[idx]] = [mergeFiles[idx], mergeFiles[idx - 1]];
          renderMergeList();
        }
      };
      row.querySelector('[data-act="down"]').onclick = () => {
        if (idx < mergeFiles.length - 1) {
          [mergeFiles[idx + 1], mergeFiles[idx]] = [mergeFiles[idx], mergeFiles[idx + 1]];
          renderMergeList();
        }
      };
      row.querySelector('[data-act="del"]').onclick = () => {
        mergeFiles.splice(idx, 1);
        renderMergeList();
      };
      container.appendChild(row);
    });
  }

  $('btnAddMergeFiles').addEventListener('click', () => $('inpMergeFiles').click());
  $('inpMergeFiles').addEventListener('change', async (e) => {
    for (const file of Array.from(e.target.files || [])) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const pageCount = await inspectPdfBytes(bytes);
        mergeFiles.push({ name: file.name, bytes, pageCount });
      } catch {
        showToast(`Could not read ${file.name}`, 'error');
      }
    }
    e.target.value = '';
    renderMergeList();
  });

  $('btnMergeDownload').addEventListener('click', async () => {
    try {
      const merged = await mergePdfBuffers(mergeFiles.map((f) => f.bytes));
      triggerBlobDownload(merged, 'merged-pdfbite.pdf');
      showToast(`Merged ${mergeFiles.length} PDFs (${formatBytes(merged.length)})!`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('btnMergeOpenEditor').addEventListener('click', async () => {
    try {
      const merged = await mergePdfBuffers(mergeFiles.map((f) => f.bytes));
      await openPdfInEditor(merged, 'merged-pdfbite.pdf');
      showToast('Opened merged PDF in Editor!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // =====================================
  // 2. SPLIT / EXTRACT
  // =====================================
  function updateSplitInfo() {
    $('splitSourceInfo').textContent = splitSource
      ? `Loaded: ${splitSource.name} (${splitSource.pageCount} pages · ${formatBytes(splitSource.bytes.length)})`
      : 'No PDF selected yet.';
  }

  $('btnChooseSplitFile').addEventListener('click', () => $('inpSplitFile').click());
  $('inpSplitFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const pageCount = await inspectPdfBytes(bytes);
      splitSource = { name: file.name, bytes, pageCount };
      $('inpSplitRanges').value = pageCount > 1 ? `1-${Math.min(2, pageCount)}` : '1';
      updateSplitInfo();
    } catch {
      showToast('Failed to open PDF for splitting.', 'error');
    }
    e.target.value = '';
  });

  $('btnSplitUseActive').addEventListener('click', async () => {
    const bytes = await getActivePdfBytes();
    if (!bytes) return showToast('Open a PDF in the Editor first.', 'error');
    const pageCount = await inspectPdfBytes(bytes);
    splitSource = { name: getActiveFilename(), bytes, pageCount };
    $('inpSplitRanges').value = pageCount > 1 ? `1-${Math.min(2, pageCount)}` : '1';
    updateSplitInfo();
    showToast('Loaded active Editor PDF into Split tool.', 'success');
  });

  $('btnRunSplitExtract').addEventListener('click', async () => {
    if (!splitSource) return showToast('Select a PDF first.', 'error');
    try {
      const indices = parsePageRanges($('inpSplitRanges').value, splitSource.pageCount);
      const outBytes = await extractPdfPages(splitSource.bytes, indices);
      const base = splitSource.name.replace(/\.pdf$/i, '');
      triggerBlobDownload(outBytes, `${base}-extracted.pdf`);
      showToast(`Extracted ${indices.length} page(s)!`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('btnRunSplitAll').addEventListener('click', async () => {
    if (!splitSource) return showToast('Select a PDF first.', 'error');
    try {
      const base = splitSource.name.replace(/\.pdf$/i, '');
      for (let i = 0; i < splitSource.pageCount; i++) {
        const single = await extractPdfPages(splitSource.bytes, [i]);
        triggerBlobDownload(single, `${base}-page-${i + 1}.pdf`);
      }
      showToast(`Downloaded ${splitSource.pageCount} individual page PDFs!`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // =====================================
  // 3. PDF -> IMAGES
  // =====================================
  $('btnChoosePdf2Img').addEventListener('click', () => $('inpPdf2ImgFile').click());
  $('inpPdf2ImgFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    pdf2ImgSource = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
    showToast(`Ready to convert: ${file.name}`, 'success');
    e.target.value = '';
  });

  $('btnPdf2ImgUseActive').addEventListener('click', async () => {
    const bytes = await getActivePdfBytes();
    if (!bytes) return showToast('Open a PDF in the Editor first.', 'error');
    pdf2ImgSource = { name: getActiveFilename(), bytes };
    showToast(`Loaded ${pdf2ImgSource.name} for image export.`, 'success');
  });

  $('btnRenderPdfImages').addEventListener('click', async () => {
    if (!pdf2ImgSource) {
      const active = await getActivePdfBytes();
      if (!active) return showToast('Choose a PDF first.', 'error');
      pdf2ImgSource = { name: getActiveFilename(), bytes: active };
    }
    const results = $('pdf2ImgResults');
    results.innerHTML = '<div class="pill-sticker bg-yellow">Rendering pages locally...</div>';
    try {
      const format = $('selImgFormat').value;
      const ext = format === 'image/jpeg' ? 'jpg' : 'png';
      const scale = Number($('selImgScale').value) || 2;
      const pdfDoc = await loadPdfJsDocument(pdf2ImgSource.bytes);
      const base = pdf2ImgSource.name.replace(/\.pdf$/i, '');
      results.innerHTML = '';

      for (let p = 1; p <= pdfDoc.numPages; p++) {
        const page = await pdfDoc.getPage(p);
        const vp = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;

        const dataUrl = canvas.toDataURL(format, 0.92);
        const card = document.createElement('div');
        card.className = 'img-export-card';

        const imgEl = document.createElement('img');
        imgEl.src = dataUrl;
        imgEl.alt = `Page ${p}`;

        const foot = document.createElement('div');
        foot.style.display = 'flex';
        foot.style.justifyContent = 'space-between';
        foot.style.alignItems = 'center';

        const label = document.createElement('strong');
        label.style.fontSize = '12px';
        label.textContent = `Page ${p}`;

        const safeBase = base.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 64) || 'document';
        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = `${safeBase}-p${p}.${ext}`;
        link.className = 'pop-btn pop-btn-sm pop-btn-yellow';
        link.style.textDecoration = 'none';
        link.textContent = `⬇ ${ext.toUpperCase()}`;

        foot.append(label, link);
        card.append(imgEl, foot);
        results.appendChild(card);
      }
      showToast(`Rendered ${pdfDoc.numPages} page image(s)!`, 'success');
    } catch (err) {
      results.innerHTML = '';
      showToast(`Render error: ${err.message}`, 'error');
    }
  });

  // =====================================
  // 4. IMAGES -> PDF
  // =====================================
  function renderImg2PdfList() {
    const container = $('img2PdfList');
    const ready = img2PdfItems.length > 0;
    $('btnImg2PdfDownload').disabled = !ready;
    $('btnImg2PdfOpenEditor').disabled = !ready;

    if (!ready) {
      container.className = 'kit-list empty-kit-list';
      container.textContent = 'Add PNG, JPG, or WebP images to build a multi-page PDF locally.';
      return;
    }

    container.className = 'kit-list';
    container.innerHTML = '';
    img2PdfItems.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'kit-item-row';

      const left = document.createElement('div');
      left.style.display = 'flex';
      left.style.alignItems = 'center';
      left.style.gap = '10px';

      const thumb = document.createElement('img');
      thumb.src = item.dataUrl;
      thumb.alt = '';
      thumb.style.cssText = 'width:36px;height:36px;object-fit:cover;border:1.5px solid var(--ink);border-radius:6px;';

      const nameSpan = document.createElement('span');
      nameSpan.textContent = `${idx + 1}. ${item.name}`;
      left.append(thumb, nameSpan);

      const right = document.createElement('div');
      right.className = 'hero-btn-row';

      const btnUp = document.createElement('button');
      btnUp.type = 'button';
      btnUp.className = 'page-mini-btn';
      btnUp.textContent = '↑';
      btnUp.disabled = idx === 0;
      btnUp.onclick = () => {
        if (idx > 0) {
          [img2PdfItems[idx - 1], img2PdfItems[idx]] = [img2PdfItems[idx], img2PdfItems[idx - 1]];
          renderImg2PdfList();
        }
      };

      const btnDown = document.createElement('button');
      btnDown.type = 'button';
      btnDown.className = 'page-mini-btn';
      btnDown.textContent = '↓';
      btnDown.disabled = idx === img2PdfItems.length - 1;
      btnDown.onclick = () => {
        if (idx < img2PdfItems.length - 1) {
          [img2PdfItems[idx + 1], img2PdfItems[idx]] = [img2PdfItems[idx], img2PdfItems[idx + 1]];
          renderImg2PdfList();
        }
      };

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'page-mini-btn danger';
      btnDel.textContent = '✕';
      btnDel.onclick = () => {
        img2PdfItems.splice(idx, 1);
        renderImg2PdfList();
      };

      right.append(btnUp, btnDown, btnDel);
      row.append(left, right);
      container.appendChild(row);
    });
  }

  $('btnAddImg2Pdf').addEventListener('click', () => $('inpImg2PdfFiles').click());
  $('inpImg2PdfFiles').addEventListener('change', async (e) => {
    for (const file of Array.from(e.target.files || [])) {
      try {
        validateImageFile(file);
        const dataUrl = await readAsDataUrl(file);
        if (!isSafeImageDataUrl(dataUrl)) throw new Error('Unsupported image data.');
        img2PdfItems.push({ name: file.name, dataUrl, size: file.size });
      } catch (err) {
        showToast(`${file.name}: ${err.message}`, 'error');
      }
    }
    e.target.value = '';
    renderImg2PdfList();
  });

  $('btnImg2PdfDownload').addEventListener('click', async () => {
    try {
      const bytes = await imagesToPdfBytes(img2PdfItems, $('selImgPageSize').value, $('inpImgMargin').value);
      triggerBlobDownload(bytes, 'images-pdfbite.pdf');
      showToast(`Created PDF from ${img2PdfItems.length} image(s)!`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('btnImg2PdfOpenEditor').addEventListener('click', async () => {
    try {
      const bytes = await imagesToPdfBytes(img2PdfItems, $('selImgPageSize').value, $('inpImgMargin').value);
      await openPdfInEditor(bytes, 'images-pdfbite.pdf');
      showToast('Opened new image PDF in Editor!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // =====================================
  // 5. WATERMARK & PAGE NUMBERS
  // =====================================
  function updateWmInfo() {
    $('wmSourceInfo').textContent = wmSource
      ? `Loaded: ${wmSource.name} (${wmSource.pageCount} pages)`
      : 'Select a PDF or use the currently open Editor PDF.';
  }

  $('btnChooseWmFile').addEventListener('click', () => $('inpWmFile').click());
  $('inpWmFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pageCount = await inspectPdfBytes(bytes);
    wmSource = { name: file.name, bytes, pageCount };
    updateWmInfo();
    e.target.value = '';
  });

  $('btnWmUseActive').addEventListener('click', async () => {
    const bytes = await getActivePdfBytes();
    if (!bytes) return showToast('Open a PDF in the Editor first.', 'error');
    const pageCount = await inspectPdfBytes(bytes);
    wmSource = { name: getActiveFilename(), bytes, pageCount };
    updateWmInfo();
    showToast('Loaded active Editor PDF into Watermark tool.', 'success');
  });

  async function runWatermark() {
    if (!wmSource) {
      const active = await getActivePdfBytes();
      if (!active) throw new Error('Choose a PDF first.');
      wmSource = { name: getActiveFilename(), bytes: active, pageCount: await inspectPdfBytes(active) };
      updateWmInfo();
    }
    return await applyWatermarkAndPageNumbers(wmSource.bytes, {
      watermarkText: $('inpWmText').value,
      opacity: $('inpWmOpacity').value,
      color: $('inpWmColor').value,
      pageNumPos: $('selPageNumPos').value
    });
  }

  $('btnApplyWmDownload').addEventListener('click', async () => {
    try {
      const out = await runWatermark();
      const base = (wmSource?.name || 'document.pdf').replace(/\.pdf$/i, '');
      triggerBlobDownload(out, `${base}-watermarked.pdf`);
      showToast('Watermark & page numbers applied!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('btnApplyWmToEditor').addEventListener('click', async () => {
    try {
      const out = await runWatermark();
      const base = (wmSource?.name || 'document.pdf').replace(/\.pdf$/i, '');
      await openPdfInEditor(out, `${base}-watermarked.pdf`);
      showToast('Stamped PDF opened in Editor!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // =====================================
  // 5B. COMPRESS PDF
  // =====================================
  function updateCompressInfo() {
    $('compressSourceInfo').textContent = compressSource
      ? `Loaded: ${compressSource.name} (${compressSource.pageCount} pages · ${formatBytes(compressSource.bytes.length)})`
      : 'Select a PDF or use the currently open Editor PDF.';
  }

  $('btnChooseCompressFile').addEventListener('click', () => $('inpCompressFile').click());
  $('inpCompressFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const pageCount = await inspectPdfBytes(bytes);
      compressSource = { name: file.name, bytes, pageCount };
      $('compressResultBanner').classList.add('hidden');
      updateCompressInfo();
    } catch (err) {
      showToast(err.message, 'error');
    }
    e.target.value = '';
  });

  $('btnCompressUseActive').addEventListener('click', async () => {
    const bytes = await getActivePdfBytes();
    if (!bytes) return showToast('Open a PDF in the Editor first.', 'error');
    const pageCount = await inspectPdfBytes(bytes);
    compressSource = { name: getActiveFilename(), bytes, pageCount };
    $('compressResultBanner').classList.add('hidden');
    updateCompressInfo();
    showToast('Loaded active Editor PDF into Compress tool.', 'success');
  });

  async function runCompress() {
    if (!compressSource) {
      const active = await getActivePdfBytes();
      if (!active) throw new Error('Choose a PDF first.');
      compressSource = { name: getActiveFilename(), bytes: active, pageCount: await inspectPdfBytes(active) };
      updateCompressInfo();
    }
    const preset = $('selCompressPreset').value;
    const cfg = preset === 'small'
      ? { scale: 1.0, quality: 0.6 }
      : preset === 'high'
        ? { scale: 1.9, quality: 0.85 }
        : { scale: 1.4, quality: 0.74 };

    const banner = $('compressResultBanner');
    banner.classList.remove('hidden');
    banner.textContent = 'Compressing pages locally...';

    const out = await compressPdfBytes(compressSource.bytes, {
      ...cfg,
      onProgress: (cur, total) => {
        banner.textContent = `Compressing page ${cur} of ${total} locally...`;
      }
    });

    const origSize = compressSource.bytes.length;
    const newSize = out.length;
    const deltaPct = Math.round(((origSize - newSize) / Math.max(1, origSize)) * 100);
    const summary = deltaPct > 0
      ? `Compressed: ${formatBytes(origSize)} → ${formatBytes(newSize)} (${deltaPct}% smaller)`
      : `Flattened & re-encoded: ${formatBytes(origSize)} → ${formatBytes(newSize)} (original was already compact)`;
    banner.textContent = summary;
    return out;
  }

  $('btnRunCompressDownload').addEventListener('click', async () => {
    try {
      const out = await runCompress();
      const base = (compressSource?.name || 'document.pdf').replace(/\.pdf$/i, '');
      triggerBlobDownload(out, `${base}-compressed.pdf`);
      showToast('Compressed PDF downloaded!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('btnRunCompressEditor').addEventListener('click', async () => {
    try {
      const out = await runCompress();
      const base = (compressSource?.name || 'document.pdf').replace(/\.pdf$/i, '');
      await openPdfInEditor(out, `${base}-compressed.pdf`);
      showToast('Compressed PDF opened in Editor!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // =====================================
  // 5C. METADATA & PRIVACY SCRUBBER
  // =====================================
  async function loadMetaFromBytes(bytes, name) {
    const info = await readPdfMetadata(bytes);
    metaSource = { name, bytes };
    $('inpMetaTitle').value = info.title;
    $('inpMetaAuthor').value = info.author;
    $('inpMetaSubject').value = info.subject;
    $('metaSourceInfo').textContent = `Loaded: ${name} (${info.pageCount} pg) · Creator: "${info.creator || 'none'}" · Producer: "${info.producer || 'none'}"`;
  }

  $('btnChooseMetaFile').addEventListener('click', () => $('inpMetaFile').click());
  $('inpMetaFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await loadMetaFromBytes(bytes, file.name);
    } catch (err) {
      showToast(err.message, 'error');
    }
    e.target.value = '';
  });

  $('btnMetaUseActive').addEventListener('click', async () => {
    const bytes = await getActivePdfBytes();
    if (!bytes) return showToast('Open a PDF in the Editor first.', 'error');
    try {
      await loadMetaFromBytes(bytes, getActiveFilename());
      showToast('Loaded active PDF metadata.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('btnScrubMetaDownload').addEventListener('click', async () => {
    try {
      if (!metaSource) {
        const active = await getActivePdfBytes();
        if (!active) return showToast('Choose a PDF first.', 'error');
        await loadMetaFromBytes(active, getActiveFilename());
      }
      const clean = await updatePdfMetadata(metaSource.bytes, { stripAll: true });
      const base = metaSource.name.replace(/\.pdf$/i, '');
      triggerBlobDownload(clean, `${base}-clean.pdf`);
      $('inpMetaTitle').value = '';
      $('inpMetaAuthor').value = '';
      $('inpMetaSubject').value = '';
      showToast('All hidden PDF metadata stripped & downloaded!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('btnSaveMetaDownload').addEventListener('click', async () => {
    try {
      if (!metaSource) {
        const active = await getActivePdfBytes();
        if (!active) return showToast('Choose a PDF first.', 'error');
        await loadMetaFromBytes(active, getActiveFilename());
      }
      const updated = await updatePdfMetadata(metaSource.bytes, {
        title: $('inpMetaTitle').value,
        author: $('inpMetaAuthor').value,
        subject: $('inpMetaSubject').value
      });
      const base = metaSource.name.replace(/\.pdf$/i, '');
      triggerBlobDownload(updated, `${base}-meta.pdf`);
      showToast('Updated PDF metadata & downloaded!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // =====================================
  // 5D. PDF -> WORD (.docx) — ILOVEPDF-STYLE
  // =====================================
  let pdf2WordMode = 'exact';

  document.querySelectorAll('#pdf2WordModeCards .word-mode-card').forEach((card) => {
    card.addEventListener('click', () => {
      pdf2WordMode = card.dataset.wordMode || 'exact';
      document.querySelectorAll('#pdf2WordModeCards .word-mode-card').forEach((c) => {
        c.classList.toggle('active', c === card);
      });
    });
  });

  function updatePdf2WordInfo() {
    $('pdf2WordSourceInfo').textContent = pdf2WordSource
      ? `Loaded: ${pdf2WordSource.name} (${pdf2WordSource.pageCount} page${pdf2WordSource.pageCount === 1 ? '' : 's'} · ${formatBytes(pdf2WordSource.bytes.length)})`
      : 'Select a PDF or use the currently open Editor PDF — converts 100% locally with real colors, tables & editable layout.';
  }

  function renderPdf2WordPreview(pages, mode) {
    const box = $('pdf2WordPreview');
    box.textContent = '';
    box.classList.remove('hidden');

    const kicker = document.createElement('div');
    kicker.className = 'tiny-kicker';
    kicker.style.marginBottom = '8px';
    kicker.textContent = mode === 'exact'
      ? 'EXACT LAYOUT PREVIEW (EDITABLE TEXTBOXES OVER GRAPHICS)'
      : mode === 'flowing'
        ? 'FLOWING WORD DOCUMENT PREVIEW (BANNERS, TABLES & INLINE STYLES)'
        : 'PAGE SNAPSHOT PREVIEW';
    box.appendChild(kicker);

    pages.slice(0, 4).forEach((pg) => {
      const sheet = document.createElement('div');
      sheet.className = 'word-preview-page';

      const pgTag = document.createElement('div');
      pgTag.style.cssText = 'font-size:10.5px;font-weight:800;color:var(--muted);margin-bottom:8px;';
      pgTag.textContent = `Page ${pg.pageNum} · ${Math.round(pg.width)} × ${Math.round(pg.height)} pt · ${(pg.textItems || []).length} editable spans`;
      sheet.appendChild(pgTag);

      if (mode === 'flowing') {
        const layout = analyzePageLayout(pg);
        layout.blocks.forEach((blk) => {
          if (blk.type === 'banner') {
            const ban = document.createElement('div');
            ban.className = 'word-preview-banner';
            ban.style.background = `#${blk.bgHex || 'FFF7D6'}`;
            blk.lines.forEach((ln) => {
              const p = document.createElement('div');
              p.style.textAlign = ln.align;
              ln.runs.forEach((r) => {
                const sp = document.createElement('span');
                sp.textContent = r.str;
                sp.style.fontWeight = r.bold ? '700' : '400';
                sp.style.fontStyle = r.italic ? 'italic' : 'normal';
                sp.style.color = `#${r.colorHex || '141414'}`;
                sp.style.fontSize = `${Math.max(10, Math.min(18, r.fontSize))}px`;
                p.appendChild(sp);
              });
              ban.appendChild(p);
            });
            sheet.appendChild(ban);
          } else if (blk.type === 'table') {
            const tbl = document.createElement('table');
            tbl.className = `word-preview-tbl${blk.bordered ? ' bordered' : ''}`;
            blk.rows.forEach((row) => {
              const tr = document.createElement('tr');
              row.cells.forEach((cell) => {
                const td = document.createElement('td');
                td.style.textAlign = cell.align;
                if (cell.bgHex) td.style.background = `#${cell.bgHex}`;
                cell.runs.forEach((r) => {
                  const sp = document.createElement('span');
                  sp.textContent = r.str;
                  sp.style.fontWeight = r.bold ? '700' : '400';
                  sp.style.fontStyle = r.italic ? 'italic' : 'normal';
                  sp.style.color = `#${r.colorHex || '141414'}`;
                  td.appendChild(sp);
                });
                tr.appendChild(td);
              });
              tbl.appendChild(tr);
            });
            sheet.appendChild(tbl);
          } else if (blk.type === 'paragraph') {
            const p = document.createElement('div');
            p.style.margin = '4px 0';
            p.style.textAlign = blk.align;
            blk.runs.forEach((r) => {
              const sp = document.createElement('span');
              sp.textContent = r.isTab ? '    ' : r.str;
              sp.style.fontWeight = r.bold ? '700' : '400';
              sp.style.fontStyle = r.italic ? 'italic' : 'normal';
              sp.style.color = `#${r.colorHex || '141414'}`;
              sp.style.fontSize = `${Math.max(10, Math.min(18, r.fontSize))}px`;
              p.appendChild(sp);
            });
            sheet.appendChild(p);
          } else if (blk.type === 'image') {
            const badge = document.createElement('div');
            badge.className = 'pill-sticker bg-cyan-soft';
            badge.textContent = `🖼️ Embedded image (${Math.round(blk.img.w)}×${Math.round(blk.img.h)} pt)`;
            sheet.appendChild(badge);
          }
        });
      } else {
        const info = document.createElement('div');
        info.style.fontSize = '12.5px';
        info.style.fontWeight = '700';
        info.textContent = mode === 'exact'
          ? `✅ Background graphics preserved cleanly + ${(pg.textItems || []).length} clickable editable Word textboxes anchored at exact PDF coordinates.`
          : `✅ High-DPI full-page render (${pg.imgPxW}×${pg.imgPxH} px) embedded in Word.`;
        sheet.appendChild(info);
      }

      box.appendChild(sheet);
    });
  }

  $('btnChoosePdf2Word').addEventListener('click', () => $('inpPdf2WordFile').click());
  $('inpPdf2WordFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const pageCount = await inspectPdfBytes(bytes);
      pdf2WordSource = { name: file.name, bytes, pageCount };
      $('pdf2WordResultBanner').classList.add('hidden');
      $('pdf2WordPreview').classList.add('hidden');
      updatePdf2WordInfo();
    } catch (err) {
      showToast(err.message, 'error');
    }
    e.target.value = '';
  });

  $('btnPdf2WordUseActive').addEventListener('click', async () => {
    const bytes = await getActivePdfBytes();
    if (!bytes) return showToast('Open a PDF in the Editor first.', 'error');
    const pageCount = await inspectPdfBytes(bytes);
    pdf2WordSource = { name: getActiveFilename(), bytes, pageCount };
    $('pdf2WordResultBanner').classList.add('hidden');
    $('pdf2WordPreview').classList.add('hidden');
    updatePdf2WordInfo();
    showToast('Loaded active Editor PDF into PDF → Word tool.', 'success');
  });

  $('btnRunPdf2Word').addEventListener('click', async () => {
    try {
      if (!pdf2WordSource) {
        const active = await getActivePdfBytes();
        if (!active) return showToast('Choose a PDF first.', 'error');
        pdf2WordSource = { name: getActiveFilename(), bytes: active, pageCount: await inspectPdfBytes(active) };
        updatePdf2WordInfo();
      }
      const mode = pdf2WordMode;
      const banner = $('pdf2WordResultBanner');
      banner.classList.remove('hidden');
      banner.textContent = 'Analyzing PDF layout, colors, tables & graphics locally...';

      const pages = await extractPdfPagesForDocx(pdf2WordSource.bytes, {
        mode,
        onProgress: (cur, total) => {
          banner.textContent = `Reconstructing page ${cur} of ${total} (${mode} mode)...`;
        }
      });

      const docxBytes = buildDocxFromPdfPages(pages, mode);
      const base = pdf2WordSource.name.replace(/\.pdf$/i, '');
      const outName = `${base}.docx`;
      triggerBlobDownload(
        docxBytes,
        outName,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );

      let extraStats = '';
      if (mode === 'flowing') {
        let tblCnt = 0, banCnt = 0;
        pages.forEach((pg) => {
          const lay = analyzePageLayout(pg);
          tblCnt += lay.blocks.filter((b) => b.type === 'table').length;
          banCnt += lay.blocks.filter((b) => b.type === 'banner').length;
        });
        extraStats = ` · ${banCnt} shaded box(es), ${tblCnt} table(s)`;
      } else if (mode === 'exact') {
        const totalSpans = pages.reduce((s, pg) => s + (pg.textItems?.length || 0), 0);
        extraStats = ` · ${totalSpans} editable Word textboxes + exact graphics`;
      }

      banner.textContent = `Ready! ${pages.length} page(s) → ${outName} (${formatBytes(docxBytes.length)})${extraStats}`;
      renderPdf2WordPreview(pages, mode);
      showToast(`Converted & downloaded ${outName}!`, 'success');
    } catch (err) {
      showToast(`PDF → Word error: ${err.message}`, 'error');
    }
  });

  // =====================================
  // 5E. WORD (.docx) -> PDF
  // =====================================
  $('btnChooseWord2Pdf').addEventListener('click', () => $('inpWord2PdfFile').click());
  $('inpWord2PdfFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > 50 * 1024 * 1024) {
        throw new Error('Word file exceeds 50 MB browser limit.');
      }
      if (/\.doc$/i.test(file.name)) {
        throw new Error('Legacy binary .doc format is not supported locally — save as .docx in Word first.');
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const blocks = await parseDocxToBlocks(bytes);
      word2PdfSource = { name: file.name, bytes };

      const pCount = blocks.filter((b) => b.type === 'paragraph').length;
      const tCount = blocks.filter((b) => b.type === 'table').length;
      const iCount = blocks.filter((b) => b.type === 'image').length;
      $('word2PdfSourceInfo').textContent = `Loaded: ${file.name} (${formatBytes(bytes.length)}) · Found ${pCount} paragraphs, ${tCount} tables, ${iCount} images`;

      // Safe DOM preview (no innerHTML XSS)
      const preview = $('word2PdfPreview');
      preview.textContent = '';
      preview.classList.remove('hidden');
      const title = document.createElement('div');
      title.className = 'tiny-kicker';
      title.style.marginBottom = '8px';
      title.textContent = 'DOCUMENT CONTENT PREVIEW';
      preview.appendChild(title);

      blocks.slice(0, 18).forEach((blk) => {
        if (blk.type === 'paragraph') {
          const el = document.createElement(blk.level === 1 ? 'h3' : blk.level === 2 ? 'h4' : 'p');
          el.style.margin = '4px 0';
          el.textContent = blk.isList ? `• ${blk.text}` : blk.text;
          preview.appendChild(el);
        } else if (blk.type === 'table') {
          const el = document.createElement('div');
          el.className = 'pill-sticker bg-lilac-soft';
          el.style.margin = '6px 0';
          el.textContent = `📊 Table (${blk.rows.length} rows)`;
          preview.appendChild(el);
        } else if (blk.type === 'image') {
          const el = document.createElement('div');
          el.className = 'pill-sticker bg-cyan-soft';
          el.style.margin = '6px 6px 6px 0';
          el.textContent = `🖼️ Embedded ${blk.ext.toUpperCase()} image`;
          preview.appendChild(el);
        }
      });

      $('btnWord2PdfDownload').disabled = false;
      $('btnWord2PdfEditor').disabled = false;
      showToast(`Parsed ${file.name} locally!`, 'success');
    } catch (err) {
      word2PdfSource = null;
      $('btnWord2PdfDownload').disabled = true;
      $('btnWord2PdfEditor').disabled = true;
      $('word2PdfPreview').classList.add('hidden');
      showToast(err.message, 'error');
    }
    e.target.value = '';
  });

  async function runWord2Pdf() {
    if (!word2PdfSource) throw new Error('Choose a .docx file first.');
    return await convertDocxToPdfBytes(word2PdfSource.bytes, {
      pageSize: $('selWordPageSize').value,
      margin: Number($('inpWordMargin').value) || 52,
      toWinAnsiSafe,
      hexToPdfRgb
    });
  }

  $('btnWord2PdfDownload').addEventListener('click', async () => {
    try {
      const { pdfBytes, pageCount } = await runWord2Pdf();
      const base = word2PdfSource.name.replace(/\.docx$/i, '');
      triggerBlobDownload(pdfBytes, `${base}.pdf`);
      showToast(`Converted Word → ${base}.pdf (${pageCount} page${pageCount === 1 ? '' : 's'})!`, 'success');
    } catch (err) {
      showToast(`Word → PDF error: ${err.message}`, 'error');
    }
  });

  $('btnWord2PdfEditor').addEventListener('click', async () => {
    try {
      const { pdfBytes, pageCount } = await runWord2Pdf();
      const base = word2PdfSource.name.replace(/\.docx$/i, '');
      await openPdfInEditor(pdfBytes, `${base}.pdf`);
      showToast(`Opened converted PDF (${pageCount} pg) in Editor!`, 'success');
    } catch (err) {
      showToast(`Word → PDF error: ${err.message}`, 'error');
    }
  });

  // =====================================
  // 6. LOCAL VAULT (100% STATIC BROWSER IndexedDB — ZERO BACKEND)
  // =====================================
  const IDB_NAME = 'pdfbite_local_vault_v1';
  const IDB_STORE = 'documents';

  function openVaultDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB unavailable.'));
    });
  }

  async function idbListDocs() {
    const db = await openVaultDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => {
        const items = (req.result || []).sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function idbPutDoc(record) {
    const db = await openVaultDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbDeleteDoc(id) {
    const db = await openVaultDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function refreshVault() {
    try {
      const files = await idbListDocs();
      $('navVaultBadge').textContent = String(files.length);

      const grid = $('vaultGrid');
      if (!files.length) {
        grid.innerHTML = `
          <div class="pop-box bg-white" style="grid-column:1/-1;text-align:center;padding:34px;">
            <div style="font-size:40px;margin-bottom:8px;">🗂️</div>
            <h3 style="margin:0 0 6px;">Local Vault is Empty</h3>
            <p style="margin:0;color:var(--muted);font-weight:700;font-size:13px;">Edit any PDF and click <b>💾 Vault</b> to keep local snapshots right inside your browser's private IndexedDB storage.</p>
          </div>
        `;
        return;
      }

      grid.innerHTML = '';
      files.forEach((doc) => {
        const card = document.createElement('article');
        card.className = 'chit-card';
        const dateStr = new Date(doc.updatedAt).toLocaleString();
        card.innerHTML = `
          <div class="chit-head">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:205px;" title="${escapeHtml(doc.name)}">📄 ${escapeHtml(doc.name)}</span>
            <span class="pill-sticker bg-white">${Number(doc.pageCount) || 1} pg</span>
          </div>
          <div class="chit-body">
            <div class="chit-meta">
              <div>Size: <strong>${escapeHtml(formatBytes(doc.size))}</strong> · Edits baked: <strong>${Number(doc.editCount) || 0}</strong></div>
              <div>Saved: ${escapeHtml(dateStr)}</div>
            </div>
            <div class="chit-actions">
              <button type="button" class="pop-btn pop-btn-sm pop-btn-mint" data-open>✏️ Edit</button>
              <button type="button" class="pop-btn pop-btn-sm pop-btn-yellow" data-dl>⬇ Download</button>
              <button type="button" class="pop-btn pop-btn-sm pop-btn-coral" data-del>🗑</button>
            </div>
          </div>
        `;

        card.querySelector('[data-open]').onclick = async () => {
          const bytes = new Uint8Array(doc.bytes);
          await openPdfInEditor(bytes, doc.name);
          showToast(`Opened ${doc.name} from Local Vault!`, 'success');
        };

        card.querySelector('[data-dl]').onclick = () => {
          triggerBlobDownload(new Uint8Array(doc.bytes), doc.name);
          showToast(`Downloaded ${doc.name}!`, 'success');
        };

        card.querySelector('[data-del]').onclick = async () => {
          await idbDeleteDoc(doc.id);
          showToast(`Deleted ${doc.name} from Local Vault.`);
          refreshVault();
        };

        grid.appendChild(card);
      });
    } catch (err) {
      showToast(`Vault error: ${err.message}`, 'error');
    }
  }

  async function savePdfToVault(bytes, filename, pageCount, editCount) {
    const cleanName = String(filename || 'edited-document.pdf').trim();
    const finalName = cleanName.toLowerCase().endsWith('.pdf') ? cleanName : `${cleanName}.pdf`;
    const copy = new Uint8Array(bytes);
    const record = {
      id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: finalName,
      size: copy.length,
      pageCount: Number(pageCount) || 1,
      editCount: Number(editCount) || 0,
      updatedAt: new Date().toISOString(),
      bytes: copy.buffer
    };
    await idbPutDoc(record);
    await refreshVault();
    return record;
  }

  async function idbClearAll() {
    const db = await openVaultDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function wipeVault() {
    await idbClearAll();
    await refreshVault();
  }

  $('btnVaultRefresh').addEventListener('click', refreshVault);

  return { refreshVault, savePdfToVault, wipeVault, activateToolkitTab };
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
