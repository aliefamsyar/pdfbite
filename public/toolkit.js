import {
  loadPdfJsDocument,
  mergePdfBuffers,
  parsePageRanges,
  extractPdfPages,
  imagesToPdfBytes,
  applyWatermarkAndPageNumbers,
  triggerBlobDownload,
  formatBytes,
  validatePdfBytes,
  validateImageFile,
  isSafeImageDataUrl
} from './pdf-engine.js';

export function initToolkitAndVault({ showToast, getActivePdfBytes, getActiveFilename, openPdfInEditor }) {
  // Toolkit state
  const mergeFiles = []; // { name, bytes, pageCount }
  let splitSource = null; // { name, bytes, pageCount }
  let pdf2ImgSource = null; // { name, bytes }
  const img2PdfItems = []; // { name, dataUrl, size }
  let wmSource = null; // { name, bytes, pageCount }

  const $ = (id) => document.getElementById(id);

  // Sub-tabs switching inside Toolkit
  document.querySelectorAll('#toolkitTabs .kds-subtab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#toolkitTabs .kds-subtab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const target = btn.dataset.kitTab;
      document.querySelectorAll('.kit-pane').forEach((pane) => pane.classList.add('hidden'));
      const map = {
        merge: 'kitPaneMerge',
        split: 'kitPaneSplit',
        pdf2img: 'kitPanePdf2img',
        img2pdf: 'kitPaneImg2pdf',
        watermark: 'kitPaneWatermark'
      };
      $(map[target])?.classList.remove('hidden');
    });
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

  return { refreshVault, savePdfToVault, wipeVault };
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
