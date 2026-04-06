import './style.css';
import { Storage } from './storage.js';
import { PDFDocument } from 'pdf-lib';
import {
  loadPdf, reloadForRendering, savePdf, renderPage, renderThumbnail, getPageSize,
  addTextAnnotation, addFreehandDrawing, addHighlight, addRectangle, addLine,
  addImageAnnotation, addSignatureImage,
  rotatePage, deletePage, insertBlankPage, mergePdfs, splitPdf, reorderPages,
  detectFormFields, fillTextField, toggleCheckbox, setDropdown, flattenForm,
  addWatermark,
} from './pdf-engine.js';
import { canvasToPdf, hexToRgb01, parsePageRange, showToast, downloadBlob, debounce } from './utils.js';

// ============================================================
// App State
// ============================================================
const state = {
  pdfJsDoc: null,
  pdfLibDoc: null,
  pdfBytes: null,
  fileName: '',
  totalPages: 0,
  currentPage: 1,
  scale: 1,
  activeTool: null,
  viewMode: Storage.get('viewMode', 'single'), // 'single' or 'scroll'
  sidebarOpen: Storage.get('sidebarOpen', true),
  // Drawing state
  drawStrokes: [],
  currentStroke: null,
  // Merge modal files
  mergeFiles: [],
  // Signature
  signatures: Storage.get('signatures', []),
  selectedSignature: null,
  // Form fields
  formFields: [],
};

// ============================================================
// DOM references
// ============================================================
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const dom = {
  fileInput: $('#file-input'),
  mergeInput: $('#merge-input'),
  imageInput: $('#image-input'),
  sidebar: $('#sidebar'),
  thumbnailList: $('#thumbnail-list'),
  canvasArea: $('#canvas-area'),
  dropZone: $('#drop-zone'),
  pagesContainer: $('#pages-container'),
  optionsBar: $('#options-bar'),
  pageInput: $('#page-input'),
  pageTotal: $('#page-total'),
  zoomSelect: $('#zoom-select'),
  formFieldsPanel: $('#form-fields-panel'),
  formFieldsList: $('#form-fields-list'),
};

// ============================================================
// Theme toggle (from template)
// ============================================================
function getSystemTheme() {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function setTheme(theme) {
  if (theme === 'system') {
    document.documentElement.removeAttribute('data-theme');
    localStorage.removeItem('wbtl-theme');
  } else {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('wbtl-theme', theme);
  }
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme');
  const system = getSystemTheme();
  if (!current) {
    setTheme(system === 'dark' ? 'light' : 'dark');
  } else if (current === system) {
    setTheme(current === 'dark' ? 'light' : 'dark');
  } else {
    setTheme('system');
  }
}

// ============================================================
// Initialization
// ============================================================
function init() {
  // Theme
  const stored = localStorage.getItem('wbtl-theme');
  if (stored) setTheme(stored);
  $('#theme-toggle').addEventListener('click', toggleTheme);
  $('#theme-toggle').addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleTheme(); }
  });

  // Restore preferences
  const savedZoom = Storage.get('zoom', '1');
  dom.zoomSelect.value = savedZoom;

  // Sidebar state
  if (!state.sidebarOpen) dom.sidebar.classList.add('collapsed');

  // Event listeners
  setupFileHandlers();
  setupToolbar();
  setupOptionsBar();
  setupSidebar();
  setupModals();
  setupKeyboard();

  updateViewModeButton();
}

// ============================================================
// File handling
// ============================================================
function setupFileHandlers() {
  // Open buttons
  $('#btn-open').addEventListener('click', () => dom.fileInput.click());
  $('#btn-open-drop').addEventListener('click', () => dom.fileInput.click());

  dom.fileInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (file) await openPdf(file);
    dom.fileInput.value = '';
  });

  // Drop zone
  const canvasArea = dom.canvasArea;
  canvasArea.addEventListener('dragover', (e) => {
    e.preventDefault();
    dom.dropZone.classList.add('drag-active');
  });
  canvasArea.addEventListener('dragleave', () => {
    dom.dropZone.classList.remove('drag-active');
  });
  canvasArea.addEventListener('drop', async (e) => {
    e.preventDefault();
    dom.dropZone.classList.remove('drag-active');
    const file = e.dataTransfer.files[0];
    if (file && file.type === 'application/pdf') {
      await openPdf(file);
    }
  });
}

async function openPdf(file) {
  if (file.size > 50 * 1024 * 1024) {
    showToast('Warning: Large PDF (>50MB) may be slow');
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    const result = await loadPdf(arrayBuffer);
    state.pdfJsDoc = result.pdfJsDoc;
    state.pdfLibDoc = result.pdfLibDoc;
    state.pdfBytes = result.bytes;
    state.fileName = file.name.replace(/\.pdf$/i, '');
    state.totalPages = result.pdfJsDoc.numPages;
    state.currentPage = 1;
    state.formFields = [];

    // Enable toolbar buttons
    $$('.toolbar button[disabled]').forEach(btn => {
      if (btn.id !== 'btn-merge') btn.disabled = false;
    });
    // Merge is always available
    $('#btn-merge').disabled = false;

    dom.pageInput.max = state.totalPages;
    dom.pageTotal.textContent = state.totalPages;
    dom.pageInput.value = 1;
    dom.pageInput.disabled = false;
    dom.zoomSelect.disabled = false;

    // Setup filename for download
    $('#download-filename').value = state.fileName + '_edited.pdf';

    // Show pages, hide drop zone
    dom.dropZone.style.display = 'none';
    dom.pagesContainer.style.display = '';

    // Detect form fields
    state.formFields = detectFormFields(state.pdfLibDoc);
    if (state.formFields.length > 0) {
      renderFormFieldsList();
      dom.formFieldsPanel.style.display = '';
    } else {
      dom.formFieldsPanel.style.display = 'none';
    }

    // Initial render
    await renderCurrentView();
    await renderThumbnails();

    showToast(`Loaded "${file.name}" (${state.totalPages} pages)`);
  } catch (err) {
    console.error('Failed to load PDF:', err);
    showToast('Failed to load PDF: ' + err.message);
  }
}

// ============================================================
// Rendering
// ============================================================
async function renderCurrentView() {
  dom.pagesContainer.innerHTML = '';

  if (state.viewMode === 'single') {
    await renderSinglePage(state.currentPage);
  } else {
    // Scroll mode — render all pages
    for (let i = 1; i <= state.totalPages; i++) {
      await renderSinglePage(i);
    }
    // Scroll to current page
    scrollToPage(state.currentPage);
  }
}

async function renderSinglePage(pageNum) {
  const wrapper = document.createElement('div');
  wrapper.className = 'page-wrapper';
  wrapper.dataset.page = pageNum;

  const canvas = document.createElement('canvas');
  canvas.className = 'pdf-canvas';

  const overlay = document.createElement('canvas');
  overlay.className = 'annotation-overlay';

  const formOverlay = document.createElement('div');
  formOverlay.className = 'form-overlay';

  wrapper.appendChild(canvas);
  wrapper.appendChild(overlay);
  wrapper.appendChild(formOverlay);
  dom.pagesContainer.appendChild(wrapper);

  const scale = getEffectiveScale(pageNum);
  const viewport = await renderPage(state.pdfJsDoc, pageNum, canvas, scale);

  overlay.width = viewport.width;
  overlay.height = viewport.height;

  // Setup overlay interactions
  setupOverlayEvents(overlay, formOverlay, pageNum, scale);

  // Render form field overlays
  if (state.formFields.length > 0) {
    renderFormFieldOverlays(formOverlay, pageNum, scale);
  }
}

function getEffectiveScale(pageNum) {
  const zoomVal = dom.zoomSelect.value;
  if (zoomVal === 'fit-width' || zoomVal === 'fit-page') {
    const containerWidth = dom.canvasArea.clientWidth - 60;
    const containerHeight = dom.canvasArea.clientHeight - 60;
    const { width, height } = getPageSize(state.pdfLibDoc, pageNum - 1);
    if (zoomVal === 'fit-width') {
      return containerWidth / width;
    } else {
      return Math.min(containerWidth / width, containerHeight / height);
    }
  }
  return parseFloat(zoomVal) || 1;
}

function scrollToPage(pageNum) {
  const wrapper = dom.pagesContainer.querySelector(`[data-page="${pageNum}"]`);
  if (wrapper) {
    wrapper.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

async function refreshAfterEdit() {
  try {
    const result = await reloadForRendering(state.pdfLibDoc);
    state.pdfJsDoc = result.pdfJsDoc;
    state.pdfBytes = result.bytes;
    await renderCurrentView();
    await renderThumbnails();
  } catch (err) {
    console.error('Refresh error:', err);
    showToast('Error refreshing: ' + err.message);
  }
}

// ============================================================
// Thumbnails
// ============================================================
async function renderThumbnails() {
  dom.thumbnailList.innerHTML = '';
  for (let i = 1; i <= state.totalPages; i++) {
    const item = document.createElement('div');
    item.className = 'thumbnail-item' + (i === state.currentPage ? ' active' : '');
    item.dataset.page = i;

    const canvas = document.createElement('canvas');
    item.appendChild(canvas);

    const label = document.createElement('span');
    label.className = 'thumb-label';
    label.textContent = i;
    item.appendChild(label);

    item.addEventListener('click', () => goToPage(i));

    // Reorder drag & drop
    if (state.activeTool === 'reorder') {
      item.draggable = true;
      setupThumbnailDrag(item);
    }

    dom.thumbnailList.appendChild(item);

    // Render thumbnail (lazy for performance)
    try {
      await renderThumbnail(state.pdfJsDoc, i, canvas, 150);
    } catch {
      // ignore thumbnail render errors
    }
  }
}

function setupThumbnailDrag(item) {
  let dragSrc = null;

  item.addEventListener('dragstart', (e) => {
    dragSrc = item;
    item.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', item.dataset.page);
  });

  item.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    item.classList.add('drag-over');
  });

  item.addEventListener('dragleave', () => {
    item.classList.remove('drag-over');
  });

  item.addEventListener('dragend', () => {
    item.classList.remove('dragging');
    $$('.thumbnail-item.drag-over').forEach(el => el.classList.remove('drag-over'));
  });

  item.addEventListener('drop', async (e) => {
    e.preventDefault();
    item.classList.remove('drag-over');
    const fromPage = parseInt(e.dataTransfer.getData('text/plain'));
    const toPage = parseInt(item.dataset.page);
    if (fromPage === toPage) return;

    // Build new order
    const order = [];
    for (let i = 0; i < state.totalPages; i++) order.push(i);
    const fromIdx = fromPage - 1;
    const toIdx = toPage - 1;
    order.splice(fromIdx, 1);
    order.splice(toIdx, 0, fromIdx);

    try {
      const result = await reorderPages(state.pdfBytes, order);
      state.pdfLibDoc = result.pdfLibDoc;
      state.pdfBytes = result.bytes;
      state.pdfJsDoc = (await reloadForRendering(state.pdfLibDoc)).pdfJsDoc;
      state.currentPage = Math.min(state.currentPage, state.totalPages);
      await renderCurrentView();
      await renderThumbnails();
      showToast('Pages reordered');
    } catch (err) {
      showToast('Reorder failed: ' + err.message);
    }
  });
}

// ============================================================
// Toolbar
// ============================================================
function setupToolbar() {
  // Sidebar toggle
  $('#sidebar-toggle').addEventListener('click', toggleSidebar);

  // File operations
  $('#btn-download').addEventListener('click', () => openModal('modal-download'));
  $('#btn-merge').addEventListener('click', () => openModal('modal-merge'));

  // Navigation
  $('#btn-prev').addEventListener('click', () => goToPage(state.currentPage - 1));
  $('#btn-next').addEventListener('click', () => goToPage(state.currentPage + 1));
  dom.pageInput.addEventListener('change', () => {
    goToPage(parseInt(dom.pageInput.value) || 1);
  });

  // Zoom
  $('#btn-zoom-out').addEventListener('click', zoomOut);
  $('#btn-zoom-in').addEventListener('click', zoomIn);
  dom.zoomSelect.addEventListener('change', async () => {
    Storage.set('zoom', dom.zoomSelect.value);
    if (state.pdfJsDoc) await renderCurrentView();
  });

  // View mode
  $('#btn-view-mode').addEventListener('click', toggleViewMode);

  // Tool buttons
  $$('.tool-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tool = btn.dataset.tool;
      setActiveTool(state.activeTool === tool ? null : tool);
    });
  });

  // Page operations
  $('#btn-rotate-cw').addEventListener('click', () => rotateCurrentPage(90));
  $('#btn-rotate-ccw').addEventListener('click', () => rotateCurrentPage(-90));
  $('#btn-delete-page').addEventListener('click', deleteCurrentPage);
  $('#btn-insert-blank').addEventListener('click', insertBlank);
  $('#btn-split').addEventListener('click', () => openModal('modal-split'));
  $('#btn-watermark').addEventListener('click', () => openModal('modal-watermark'));
  $('#btn-flatten').addEventListener('click', flattenCurrentForm);

  // Signature tool opens modal
  $('#btn-signature').addEventListener('click', () => {
    if (state.activeTool === 'signature') {
      setActiveTool(null);
    } else {
      openModal('modal-signature');
    }
  });
}

function goToPage(num) {
  if (!state.pdfJsDoc) return;
  num = Math.max(1, Math.min(state.totalPages, num));
  state.currentPage = num;
  dom.pageInput.value = num;

  // Update thumbnail highlighting
  $$('.thumbnail-item').forEach(el => {
    el.classList.toggle('active', parseInt(el.dataset.page) === num);
  });

  if (state.viewMode === 'single') {
    renderCurrentView();
  } else {
    scrollToPage(num);
  }
}

function zoomIn() {
  const opts = dom.zoomSelect.options;
  for (let i = 0; i < opts.length; i++) {
    if (opts[i].selected && i < opts.length - 1) {
      const nextVal = opts[i + 1].value;
      if (nextVal === 'fit-width' || nextVal === 'fit-page') break;
      dom.zoomSelect.selectedIndex = i + 1;
      break;
    }
  }
  Storage.set('zoom', dom.zoomSelect.value);
  if (state.pdfJsDoc) renderCurrentView();
}

function zoomOut() {
  const opts = dom.zoomSelect.options;
  for (let i = 0; i < opts.length; i++) {
    if (opts[i].selected && i > 0) {
      dom.zoomSelect.selectedIndex = i - 1;
      break;
    }
  }
  Storage.set('zoom', dom.zoomSelect.value);
  if (state.pdfJsDoc) renderCurrentView();
}

function toggleViewMode() {
  state.viewMode = state.viewMode === 'single' ? 'scroll' : 'single';
  Storage.set('viewMode', state.viewMode);
  updateViewModeButton();
  if (state.pdfJsDoc) renderCurrentView();
}

function updateViewModeButton() {
  const btn = $('#btn-view-mode');
  const label = btn.querySelector('.btn-label');
  if (label) label.textContent = state.viewMode === 'single' ? 'Scroll' : 'Single';
}

function setActiveTool(tool) {
  state.activeTool = tool;

  // Update toolbar button states
  $$('.tool-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  });

  // Show/hide options bar
  const optGroups = {
    text: 'opts-text',
    draw: 'opts-draw',
    highlight: 'opts-highlight',
    rect: 'opts-shape',
    line: 'opts-shape',
  };

  $$('.tool-options').forEach(el => el.style.display = 'none');
  if (tool && optGroups[tool]) {
    dom.optionsBar.style.display = '';
    $(`#${optGroups[tool]}`).style.display = '';
  } else {
    dom.optionsBar.style.display = 'none';
  }

  // Update cursor on overlays
  $$('.annotation-overlay').forEach(overlay => {
    if (tool === 'draw' || tool === 'highlight' || tool === 'rect' || tool === 'line') {
      overlay.style.cursor = 'crosshair';
    } else if (tool === 'text') {
      overlay.style.cursor = 'text';
    } else if (tool === 'image' || tool === 'signature') {
      overlay.style.cursor = 'copy';
    } else {
      overlay.style.cursor = 'default';
    }
  });

  // Reorder mode: refresh thumbnails with drag support
  if (tool === 'reorder' || (!tool && state.pdfJsDoc)) {
    renderThumbnails();
  }

  Storage.set('lastTool', tool);
}

// ============================================================
// Options bar
// ============================================================
function setupOptionsBar() {
  // Draw width display
  $('#opt-draw-width').addEventListener('input', (e) => {
    $('#draw-width-val').textContent = e.target.value;
  });

  // Highlight opacity display
  $('#opt-highlight-opacity').addEventListener('input', (e) => {
    $('#highlight-opacity-val').textContent = Math.round(e.target.value * 100) + '%';
  });

  // Shape width display
  $('#opt-shape-width').addEventListener('input', (e) => {
    $('#shape-width-val').textContent = e.target.value;
  });
}

// ============================================================
// Canvas overlay interactions
// ============================================================
function setupOverlayEvents(overlay, formOverlay, pageNum, scale) {
  let isDown = false;
  let startX, startY;

  overlay.addEventListener('mousedown', (e) => handlePointerDown(e, overlay, pageNum, scale));
  overlay.addEventListener('mousemove', (e) => handlePointerMove(e, overlay, pageNum, scale));
  overlay.addEventListener('mouseup', (e) => handlePointerUp(e, overlay, pageNum, scale));
  overlay.addEventListener('mouseleave', (e) => handlePointerUp(e, overlay, pageNum, scale));

  // Touch support
  overlay.addEventListener('touchstart', (e) => {
    e.preventDefault();
    const touch = e.touches[0];
    const rect = overlay.getBoundingClientRect();
    const fakeEvent = { offsetX: touch.clientX - rect.left, offsetY: touch.clientY - rect.top, button: 0 };
    handlePointerDown(fakeEvent, overlay, pageNum, scale);
  }, { passive: false });

  overlay.addEventListener('touchmove', (e) => {
    e.preventDefault();
    const touch = e.touches[0];
    const rect = overlay.getBoundingClientRect();
    const fakeEvent = { offsetX: touch.clientX - rect.left, offsetY: touch.clientY - rect.top };
    handlePointerMove(fakeEvent, overlay, pageNum, scale);
  }, { passive: false });

  overlay.addEventListener('touchend', (e) => {
    handlePointerUp({}, overlay, pageNum, scale);
  });
}

function handlePointerDown(e, overlay, pageNum, scale) {
  if (e.button !== undefined && e.button !== 0) return;
  const x = e.offsetX;
  const y = e.offsetY;
  const ctx = overlay.getContext('2d');

  switch (state.activeTool) {
    case 'text':
      placeTextBox(overlay, pageNum, scale, x, y);
      break;
    case 'draw':
      state.currentStroke = [{ x: x / scale, y: y / scale }];
      overlay._drawing = true;
      break;
    case 'highlight':
    case 'rect':
    case 'line':
      overlay._shapeStart = { x, y };
      overlay._drawing = true;
      break;
    case 'image':
      dom.imageInput.onclick = null;
      dom.imageInput.value = '';
      dom.imageInput._pageNum = pageNum;
      dom.imageInput._scale = scale;
      dom.imageInput._x = x;
      dom.imageInput._y = y;
      dom.imageInput._overlay = overlay;
      dom.imageInput.click();
      break;
    case 'signature':
      if (state.selectedSignature) {
        placeSignature(overlay, pageNum, scale, x, y);
      }
      break;
  }
}

function handlePointerMove(e, overlay, pageNum, scale) {
  if (!overlay._drawing) return;
  const x = e.offsetX;
  const y = e.offsetY;
  const ctx = overlay.getContext('2d');

  switch (state.activeTool) {
    case 'draw': {
      state.currentStroke.push({ x: x / scale, y: y / scale });
      // Draw visual feedback
      ctx.clearRect(0, 0, overlay.width, overlay.height);
      redrawAllStrokes(ctx, scale);
      drawStroke(ctx, state.currentStroke, scale,
        $('#opt-draw-color').value,
        parseInt($('#opt-draw-width').value)
      );
      break;
    }
    case 'highlight':
    case 'rect':
    case 'line': {
      ctx.clearRect(0, 0, overlay.width, overlay.height);
      redrawAllStrokes(ctx, scale);
      const start = overlay._shapeStart;
      if (state.activeTool === 'highlight') {
        const color = $('#opt-highlight-color').value;
        const opacity = parseFloat($('#opt-highlight-opacity').value);
        ctx.fillStyle = color;
        ctx.globalAlpha = opacity;
        ctx.fillRect(start.x, start.y, x - start.x, y - start.y);
        ctx.globalAlpha = 1;
      } else if (state.activeTool === 'rect') {
        ctx.strokeStyle = $('#opt-shape-color').value;
        ctx.lineWidth = parseInt($('#opt-shape-width').value);
        ctx.strokeRect(start.x, start.y, x - start.x, y - start.y);
      } else {
        ctx.strokeStyle = $('#opt-shape-color').value;
        ctx.lineWidth = parseInt($('#opt-shape-width').value);
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      break;
    }
  }
}

async function handlePointerUp(e, overlay, pageNum, scale) {
  if (!overlay._drawing) return;
  overlay._drawing = false;
  const ctx = overlay.getContext('2d');

  switch (state.activeTool) {
    case 'draw': {
      if (state.currentStroke && state.currentStroke.length > 1) {
        state.drawStrokes.push({
          pageIndex: pageNum - 1,
          points: state.currentStroke,
          color: $('#opt-draw-color').value,
          width: parseInt($('#opt-draw-width').value),
        });
        // Commit to PDF
        addFreehandDrawing(state.pdfLibDoc, pageNum - 1,
          [state.currentStroke],
          $('#opt-draw-color').value,
          parseInt($('#opt-draw-width').value) / scale
        );
        state.currentStroke = null;
        await refreshAfterEdit();
      }
      break;
    }
    case 'highlight': {
      const start = overlay._shapeStart;
      const ex = (e.offsetX !== undefined) ? e.offsetX : start.x;
      const ey = (e.offsetY !== undefined) ? e.offsetY : start.y;
      const x = Math.min(start.x, ex) / scale;
      const y = Math.min(start.y, ey) / scale;
      const w = Math.abs(ex - start.x) / scale;
      const h = Math.abs(ey - start.y) / scale;
      if (w > 2 && h > 2) {
        addHighlight(state.pdfLibDoc, pageNum - 1, x, y, w, h,
          $('#opt-highlight-color').value,
          parseFloat($('#opt-highlight-opacity').value)
        );
        await refreshAfterEdit();
      }
      break;
    }
    case 'rect': {
      const start = overlay._shapeStart;
      const ex = (e.offsetX !== undefined) ? e.offsetX : start.x;
      const ey = (e.offsetY !== undefined) ? e.offsetY : start.y;
      const x = Math.min(start.x, ex) / scale;
      const y = Math.min(start.y, ey) / scale;
      const w = Math.abs(ex - start.x) / scale;
      const h = Math.abs(ey - start.y) / scale;
      if (w > 2 && h > 2) {
        addRectangle(state.pdfLibDoc, pageNum - 1, x, y, w, h,
          $('#opt-shape-color').value,
          parseInt($('#opt-shape-width').value) / scale
        );
        await refreshAfterEdit();
      }
      break;
    }
    case 'line': {
      const start = overlay._shapeStart;
      const ex = (e.offsetX !== undefined) ? e.offsetX : start.x;
      const ey = (e.offsetY !== undefined) ? e.offsetY : start.y;
      if (Math.abs(ex - start.x) > 2 || Math.abs(ey - start.y) > 2) {
        addLine(state.pdfLibDoc, pageNum - 1,
          start.x / scale, start.y / scale, ex / scale, ey / scale,
          $('#opt-shape-color').value,
          parseInt($('#opt-shape-width').value) / scale
        );
        await refreshAfterEdit();
      }
      break;
    }
  }

  ctx.clearRect(0, 0, overlay.width, overlay.height);
}

function drawStroke(ctx, stroke, scale, color, width) {
  if (stroke.length < 2) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(stroke[0].x * scale, stroke[0].y * scale);
  for (let i = 1; i < stroke.length; i++) {
    ctx.lineTo(stroke[i].x * scale, stroke[i].y * scale);
  }
  ctx.stroke();
}

function redrawAllStrokes(ctx, scale) {
  // Redraw any pending strokes for visual feedback
}

// ============================================================
// Text placement
// ============================================================
function placeTextBox(overlay, pageNum, scale, x, y) {
  const wrapper = overlay.parentElement;
  const existing = wrapper.querySelector('.annotation-text-input');
  if (existing) return; // Already placing

  const textarea = document.createElement('textarea');
  textarea.className = 'annotation-text-input';
  textarea.style.left = x + 'px';
  textarea.style.top = y + 'px';
  textarea.style.fontSize = $('#opt-font-size').value + 'px';
  textarea.style.color = $('#opt-font-color').value;

  const fontMap = { Helvetica: 'Helvetica, Arial, sans-serif', Courier: 'Courier New, monospace', TimesRoman: 'Times New Roman, serif' };
  textarea.style.fontFamily = fontMap[$('#opt-font-family').value] || 'sans-serif';

  // Make draggable
  let isDragging = false, dragOffX, dragOffY;
  textarea.addEventListener('mousedown', (e) => {
    if (e.target === textarea && e.offsetY < 4) {
      isDragging = true;
      dragOffX = e.offsetX;
      dragOffY = e.offsetY;
      e.preventDefault();
    }
  });

  wrapper.addEventListener('mousemove', (e) => {
    if (isDragging) {
      const rect = wrapper.getBoundingClientRect();
      textarea.style.left = (e.clientX - rect.left - dragOffX) + 'px';
      textarea.style.top = (e.clientY - rect.top - dragOffY) + 'px';
    }
  });

  wrapper.addEventListener('mouseup', () => { isDragging = false; });

  // Commit on blur or Escape
  const commit = async () => {
    const text = textarea.value.trim();
    if (text) {
      const tx = parseInt(textarea.style.left) / scale;
      const ty = parseInt(textarea.style.top) / scale;
      const fontSize = parseInt($('#opt-font-size').value);
      await addTextAnnotation(state.pdfLibDoc, pageNum - 1, text,
        tx, ty, fontSize / scale, $('#opt-font-color').value, $('#opt-font-family').value
      );
      await refreshAfterEdit();
    }
    textarea.remove();
  };

  textarea.addEventListener('blur', commit);
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { textarea.remove(); }
    if (e.key === 'Enter' && e.ctrlKey) { commit(); }
  });

  wrapper.appendChild(textarea);
  textarea.focus();
}

// ============================================================
// Image placement
// ============================================================
dom.imageInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  const pageNum = dom.imageInput._pageNum;
  const scale = dom.imageInput._scale;
  const clickX = dom.imageInput._x;
  const clickY = dom.imageInput._y;
  const overlay = dom.imageInput._overlay;
  const wrapper = overlay.parentElement;

  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      // Create draggable/resizable preview
      let width = Math.min(img.width, 200);
      let height = (width / img.width) * img.height;

      const container = document.createElement('div');
      container.className = 'annotation-image-preview';
      container.style.left = clickX + 'px';
      container.style.top = clickY + 'px';
      container.style.width = width + 'px';
      container.style.height = height + 'px';

      const imgEl = document.createElement('img');
      imgEl.src = img.src;
      container.appendChild(imgEl);

      const handle = document.createElement('div');
      handle.className = 'resize-handle';
      container.appendChild(handle);

      // Drag
      let dragging = false, resizing = false, startW, startH, startMX, startMY, offX, offY;
      container.addEventListener('mousedown', (e) => {
        if (e.target === handle) {
          resizing = true;
          startW = width;
          startH = height;
          startMX = e.clientX;
          startMY = e.clientY;
        } else {
          dragging = true;
          offX = e.offsetX;
          offY = e.offsetY;
        }
        e.preventDefault();
        e.stopPropagation();
      });

      const onMove = (e) => {
        if (resizing) {
          const dx = e.clientX - startMX;
          width = Math.max(20, startW + dx);
          height = (width / img.width) * img.height;
          container.style.width = width + 'px';
          container.style.height = height + 'px';
        } else if (dragging) {
          const rect = wrapper.getBoundingClientRect();
          container.style.left = (e.clientX - rect.left - offX) + 'px';
          container.style.top = (e.clientY - rect.top - offY) + 'px';
        }
      };

      const onUp = async () => {
        if (!dragging && !resizing) return;
        dragging = false;
        resizing = false;
      };

      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);

      // Double click to commit
      container.addEventListener('dblclick', async () => {
        const bytes = await file.arrayBuffer();
        const px = parseInt(container.style.left) / scale;
        const py = parseInt(container.style.top) / scale;
        const pw = width / scale;
        const ph = height / scale;
        await addImageAnnotation(state.pdfLibDoc, pageNum - 1,
          new Uint8Array(bytes), file.type, px, py, pw, ph
        );
        container.remove();
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        await refreshAfterEdit();
        showToast('Image added (double-click to place)');
      });

      wrapper.appendChild(container);
      showToast('Drag to position, drag corner to resize, double-click to commit');
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
});

// ============================================================
// Signature placement
// ============================================================
function placeSignature(overlay, pageNum, scale, clickX, clickY) {
  const wrapper = overlay.parentElement;
  const dataUri = state.selectedSignature;

  const img = new Image();
  img.onload = () => {
    let width = Math.min(img.width, 200);
    let height = (width / img.width) * img.height;

    const container = document.createElement('div');
    container.className = 'sig-placement';
    container.style.left = clickX + 'px';
    container.style.top = clickY + 'px';
    container.style.width = width + 'px';
    container.style.height = height + 'px';

    const imgEl = document.createElement('img');
    imgEl.src = dataUri;
    container.appendChild(imgEl);

    const handle = document.createElement('div');
    handle.className = 'resize-handle';
    container.appendChild(handle);

    let dragging = false, resizing = false, startW, startH, startMX, startMY, offX, offY;
    container.addEventListener('mousedown', (e) => {
      if (e.target === handle) {
        resizing = true;
        startW = width;
        startH = height;
        startMX = e.clientX;
        startMY = e.clientY;
      } else {
        dragging = true;
        offX = e.offsetX;
        offY = e.offsetY;
      }
      e.preventDefault();
      e.stopPropagation();
    });

    const onMove = (e) => {
      if (resizing) {
        const dx = e.clientX - startMX;
        width = Math.max(20, startW + dx);
        height = (width / img.width) * img.height;
        container.style.width = width + 'px';
        container.style.height = height + 'px';
      } else if (dragging) {
        const rect = wrapper.getBoundingClientRect();
        container.style.left = (e.clientX - rect.left - offX) + 'px';
        container.style.top = (e.clientY - rect.top - offY) + 'px';
      }
    };

    const onUp = () => { dragging = false; resizing = false; };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);

    container.addEventListener('dblclick', async () => {
      const px = parseInt(container.style.left) / scale;
      const py = parseInt(container.style.top) / scale;
      const pw = width / scale;
      const ph = height / scale;
      await addSignatureImage(state.pdfLibDoc, pageNum - 1, dataUri, px, py, pw, ph);
      container.remove();
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      await refreshAfterEdit();
      showToast('Signature placed');
    });

    wrapper.appendChild(container);
    showToast('Drag to position, drag corner to resize, double-click to commit');
  };
  img.src = dataUri;
}

// ============================================================
// Page operations
// ============================================================
async function rotateCurrentPage(deg) {
  if (!state.pdfLibDoc) return;
  rotatePage(state.pdfLibDoc, state.currentPage - 1, deg);
  await refreshAfterEdit();
  showToast(`Page ${state.currentPage} rotated`);
}

async function deleteCurrentPage() {
  if (!state.pdfLibDoc || state.totalPages <= 1) {
    showToast('Cannot delete the only page');
    return;
  }
  deletePage(state.pdfLibDoc, state.currentPage - 1);
  state.totalPages--;
  if (state.currentPage > state.totalPages) state.currentPage = state.totalPages;
  dom.pageTotal.textContent = state.totalPages;
  dom.pageInput.max = state.totalPages;
  dom.pageInput.value = state.currentPage;
  await refreshAfterEdit();
  showToast('Page deleted');
}

async function insertBlank() {
  if (!state.pdfLibDoc) return;
  insertBlankPage(state.pdfLibDoc, state.currentPage - 1);
  state.totalPages++;
  dom.pageTotal.textContent = state.totalPages;
  dom.pageInput.max = state.totalPages;
  await refreshAfterEdit();
  showToast('Blank page inserted');
}

async function flattenCurrentForm() {
  if (!state.pdfLibDoc) return;
  try {
    flattenForm(state.pdfLibDoc);
    state.formFields = [];
    dom.formFieldsPanel.style.display = 'none';
    await refreshAfterEdit();
    showToast('Form fields flattened');
  } catch (err) {
    showToast('No form fields to flatten');
  }
}

// ============================================================
// Form fields
// ============================================================
function renderFormFieldsList() {
  dom.formFieldsList.innerHTML = '';
  for (const f of state.formFields) {
    const item = document.createElement('div');
    item.className = 'form-field-item';

    const name = document.createElement('span');
    name.className = 'field-name';
    name.textContent = f.name;
    name.title = f.name;

    const type = document.createElement('span');
    type.className = 'field-type';
    const typeMap = {
      PDFTextField: 'text',
      PDFCheckBox: 'check',
      PDFDropdown: 'select',
      PDFRadioGroup: 'radio',
    };
    type.textContent = typeMap[f.type] || f.type;

    item.appendChild(name);
    item.appendChild(type);
    dom.formFieldsList.appendChild(item);
  }
}

function renderFormFieldOverlays(formOverlay, pageNum, scale) {
  // Form field overlay rendering requires widget annotation positions
  // which requires lower-level PDF.js access. For simplicity, we'll
  // render form fields as a list in the sidebar and handle filling via
  // the list interaction.
}

// ============================================================
// Sidebar
// ============================================================
function setupSidebar() {
  $('#sidebar-close').addEventListener('click', toggleSidebar);
}

function toggleSidebar() {
  state.sidebarOpen = !state.sidebarOpen;
  dom.sidebar.classList.toggle('collapsed', !state.sidebarOpen);
  Storage.set('sidebarOpen', state.sidebarOpen);
}

// ============================================================
// Modals
// ============================================================
function setupModals() {
  // Close buttons
  $$('.modal-close').forEach(btn => {
    btn.addEventListener('click', () => closeModal(btn.dataset.modal));
  });
  $$('.secondary-btn[data-modal]').forEach(btn => {
    btn.addEventListener('click', () => closeModal(btn.dataset.modal));
  });

  // Click backdrop to close
  $$('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeModal(overlay.id);
    });
  });

  setupMergeModal();
  setupSplitModal();
  setupSignatureModal();
  setupWatermarkModal();
  setupDownloadModal();
}

function openModal(id) {
  $(`#${id}`).style.display = '';
}

function closeModal(id) {
  $(`#${id}`).style.display = 'none';
}

// --- Merge Modal ---
function setupMergeModal() {
  const addBtn = $('#btn-merge-add');
  const mergeInput = dom.mergeInput;
  const dropZone = $('#merge-drop-zone');
  const fileList = $('#merge-file-list');
  const executeBtn = $('#btn-merge-execute');

  addBtn.addEventListener('click', () => mergeInput.click());

  mergeInput.addEventListener('change', async (e) => {
    for (const file of e.target.files) {
      if (file.type === 'application/pdf') {
        const bytes = new Uint8Array(await file.arrayBuffer());
        try {
          const doc = await PDFDocument.load(bytes);
          state.mergeFiles.push({ name: file.name, bytes, pages: doc.getPageCount() });
        } catch {
          showToast(`Failed to load ${file.name}`);
        }
      }
    }
    mergeInput.value = '';
    renderMergeFileList();
  });

  // Drop zone
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('drag-active');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-active'));
  dropZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-active');
    for (const file of e.dataTransfer.files) {
      if (file.type === 'application/pdf') {
        const bytes = new Uint8Array(await file.arrayBuffer());
        try {
          const doc = await PDFDocument.load(bytes);
          state.mergeFiles.push({ name: file.name, bytes, pages: doc.getPageCount() });
        } catch {
          showToast(`Failed to load ${file.name}`);
        }
      }
    }
    renderMergeFileList();
  });

  executeBtn.addEventListener('click', async () => {
    if (state.mergeFiles.length < 2) {
      showToast('Add at least 2 PDFs to merge');
      return;
    }
    try {
      executeBtn.disabled = true;
      executeBtn.innerHTML = '<span class="spinner"></span> Merging...';
      const result = await mergePdfs(state.mergeFiles.map(f => f.bytes));
      downloadBlob(result, 'merged.pdf');
      closeModal('modal-merge');
      state.mergeFiles = [];
      renderMergeFileList();
      showToast('PDFs merged and downloaded');
    } catch (err) {
      showToast('Merge failed: ' + err.message);
    } finally {
      executeBtn.disabled = false;
      executeBtn.textContent = 'Merge & Download';
    }
  });
}

function renderMergeFileList() {
  const list = $('#merge-file-list');
  const executeBtn = $('#btn-merge-execute');
  list.innerHTML = '';
  executeBtn.disabled = state.mergeFiles.length < 2;

  state.mergeFiles.forEach((file, idx) => {
    const item = document.createElement('div');
    item.className = 'merge-file-item';
    item.draggable = true;
    item.dataset.idx = idx;

    item.innerHTML = `
      <span class="drag-handle">\u2261</span>
      <span class="file-info">${file.name}</span>
      <span class="file-pages">${file.pages} pg</span>
      <button class="remove-btn" title="Remove">&times;</button>
    `;

    item.querySelector('.remove-btn').addEventListener('click', () => {
      state.mergeFiles.splice(idx, 1);
      renderMergeFileList();
    });

    // Drag reorder
    item.addEventListener('dragstart', (e) => {
      item.classList.add('dragging');
      e.dataTransfer.setData('text/plain', idx.toString());
    });
    item.addEventListener('dragover', (e) => {
      e.preventDefault();
      item.classList.add('drag-over');
    });
    item.addEventListener('dragleave', () => item.classList.remove('drag-over'));
    item.addEventListener('dragend', () => {
      item.classList.remove('dragging');
      $$('.merge-file-item.drag-over').forEach(el => el.classList.remove('drag-over'));
    });
    item.addEventListener('drop', (e) => {
      e.preventDefault();
      item.classList.remove('drag-over');
      const fromIdx = parseInt(e.dataTransfer.getData('text/plain'));
      const toIdx = idx;
      if (fromIdx !== toIdx) {
        const [moved] = state.mergeFiles.splice(fromIdx, 1);
        state.mergeFiles.splice(toIdx, 0, moved);
        renderMergeFileList();
      }
    });

    list.appendChild(item);
  });
}

// --- Split Modal ---
function setupSplitModal() {
  const rangeInput = $('#split-range');
  const preview = $('#split-preview');
  const executeBtn = $('#btn-split-execute');

  rangeInput.addEventListener('input', () => {
    if (!state.pdfJsDoc) return;
    const indices = parsePageRange(rangeInput.value, state.totalPages);
    if (indices.length > 0) {
      preview.innerHTML = `<span class="valid">Will extract ${indices.length} page(s): ${indices.map(i => i + 1).join(', ')}</span>`;
    } else {
      preview.innerHTML = rangeInput.value
        ? '<span class="invalid">No valid pages in range</span>'
        : '';
    }
  });

  executeBtn.addEventListener('click', async () => {
    if (!state.pdfBytes) return;
    const indices = parsePageRange(rangeInput.value, state.totalPages);
    if (indices.length === 0) {
      showToast('Enter a valid page range');
      return;
    }
    try {
      const result = await splitPdf(state.pdfBytes, indices);
      downloadBlob(result, state.fileName + '_split.pdf');
      closeModal('modal-split');
      showToast(`Extracted ${indices.length} pages`);
    } catch (err) {
      showToast('Split failed: ' + err.message);
    }
  });
}

// --- Signature Modal ---
function setupSignatureModal() {
  const canvas = $('#sig-canvas');
  const ctx = canvas.getContext('2d');
  let drawing = false;
  let paths = [];
  let currentPath = [];

  // Draw tab
  canvas.addEventListener('mousedown', (e) => {
    drawing = true;
    currentPath = [{ x: e.offsetX, y: e.offsetY }];
  });
  canvas.addEventListener('mousemove', (e) => {
    if (!drawing) return;
    currentPath.push({ x: e.offsetX, y: e.offsetY });
    redrawSigCanvas();
  });
  canvas.addEventListener('mouseup', () => {
    if (drawing && currentPath.length > 1) paths.push(currentPath);
    drawing = false;
    currentPath = [];
  });
  canvas.addEventListener('mouseleave', () => {
    if (drawing && currentPath.length > 1) paths.push(currentPath);
    drawing = false;
    currentPath = [];
  });

  // Touch support
  canvas.addEventListener('touchstart', (e) => {
    e.preventDefault();
    const touch = e.touches[0];
    const rect = canvas.getBoundingClientRect();
    drawing = true;
    currentPath = [{ x: touch.clientX - rect.left, y: touch.clientY - rect.top }];
  }, { passive: false });
  canvas.addEventListener('touchmove', (e) => {
    e.preventDefault();
    if (!drawing) return;
    const touch = e.touches[0];
    const rect = canvas.getBoundingClientRect();
    currentPath.push({ x: touch.clientX - rect.left, y: touch.clientY - rect.top });
    redrawSigCanvas();
  }, { passive: false });
  canvas.addEventListener('touchend', () => {
    if (drawing && currentPath.length > 1) paths.push(currentPath);
    drawing = false;
    currentPath = [];
  });

  function redrawSigCanvas() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#1d1d1f';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const allPaths = [...paths, currentPath];
    for (const path of allPaths) {
      if (path.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(path[0].x, path[0].y);
      for (let i = 1; i < path.length; i++) {
        ctx.lineTo(path[i].x, path[i].y);
      }
      ctx.stroke();
    }
  }

  $('#sig-clear').addEventListener('click', () => {
    paths = [];
    currentPath = [];
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  });

  // Tabs
  $$('.sig-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      $$('.sig-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      $('#sig-draw-panel').style.display = tab.dataset.tab === 'draw' ? '' : 'none';
      $('#sig-type-panel').style.display = tab.dataset.tab === 'type' ? '' : 'none';
    });
  });

  // Type tab
  $('#sig-text-input').addEventListener('input', (e) => {
    const preview = $('#sig-type-preview');
    preview.textContent = e.target.value || '';
  });

  // Saved signatures
  renderSavedSignatures();

  // Use signature button
  $('#btn-sig-use').addEventListener('click', () => {
    const activeTab = document.querySelector('.sig-tab.active').dataset.tab;
    let dataUri;

    if (activeTab === 'draw') {
      if (paths.length === 0) {
        showToast('Draw a signature first');
        return;
      }
      dataUri = canvas.toDataURL('image/png');
    } else {
      const text = $('#sig-text-input').value.trim();
      if (!text) {
        showToast('Type your name first');
        return;
      }
      // Render typed signature to canvas
      const tempCanvas = document.createElement('canvas');
      tempCanvas.width = 400;
      tempCanvas.height = 100;
      const tCtx = tempCanvas.getContext('2d');
      tCtx.font = 'italic 36px Courier New, monospace';
      tCtx.fillStyle = '#1d1d1f';
      tCtx.fillText(text, 10, 60);
      dataUri = tempCanvas.toDataURL('image/png');
    }

    // Save signature
    if (state.signatures.length < 3) {
      state.signatures.push(dataUri);
    } else {
      state.signatures[2] = dataUri; // Overwrite last slot
    }
    Storage.set('signatures', state.signatures);
    renderSavedSignatures();

    state.selectedSignature = dataUri;
    setActiveTool('signature');
    closeModal('modal-signature');

    // Clear draw canvas
    paths = [];
    currentPath = [];
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    showToast('Click on the page to place your signature');
  });
}

function renderSavedSignatures() {
  const slots = $('#sig-saved-slots');
  slots.innerHTML = '';

  for (let i = 0; i < 3; i++) {
    const slot = document.createElement('div');
    slot.className = 'sig-saved-slot' + (i >= state.signatures.length ? ' empty' : '');

    if (i < state.signatures.length) {
      const img = document.createElement('img');
      img.src = state.signatures[i];
      slot.appendChild(img);

      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'sig-delete';
      deleteBtn.textContent = '\u00d7';
      deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.signatures.splice(i, 1);
        Storage.set('signatures', state.signatures);
        renderSavedSignatures();
      });
      slot.appendChild(deleteBtn);

      slot.addEventListener('click', () => {
        state.selectedSignature = state.signatures[i];
        setActiveTool('signature');
        closeModal('modal-signature');
        showToast('Click on the page to place your signature');
      });
    } else {
      slot.textContent = 'Empty';
    }

    slots.appendChild(slot);
  }
}

// --- Watermark Modal ---
function setupWatermarkModal() {
  // Restore preferences
  const prefs = Storage.get('watermarkPrefs', {});
  if (prefs.text) $('#wm-text').value = prefs.text;
  if (prefs.fontSize) $('#wm-font-size').value = prefs.fontSize;
  if (prefs.color) $('#wm-color').value = prefs.color;
  if (prefs.opacity) $('#wm-opacity').value = prefs.opacity;
  if (prefs.style) $('#wm-style').value = prefs.style;
  if (prefs.position) $('#wm-position').value = prefs.position;

  // Update displays
  $('#wm-font-size-val').textContent = $('#wm-font-size').value;
  $('#wm-opacity-val').textContent = Math.round($('#wm-opacity').value * 100) + '%';

  $('#wm-font-size').addEventListener('input', (e) => {
    $('#wm-font-size-val').textContent = e.target.value;
  });

  $('#wm-opacity').addEventListener('input', (e) => {
    $('#wm-opacity-val').textContent = Math.round(e.target.value * 100) + '%';
  });

  // Style toggle shows/hides position
  $('#wm-style').addEventListener('change', (e) => {
    $('#wm-position-group').style.display = e.target.value === 'stamp' ? '' : 'none';
  });

  // Pages toggle
  $('#wm-pages').addEventListener('change', (e) => {
    $('#wm-range-group').style.display = e.target.value === 'range' ? '' : 'none';
  });

  // Apply
  $('#btn-wm-apply').addEventListener('click', async () => {
    if (!state.pdfLibDoc) return;

    const text = $('#wm-text').value.trim();
    if (!text) {
      showToast('Enter watermark text');
      return;
    }

    const fontSize = parseInt($('#wm-font-size').value);
    const colorHex = $('#wm-color').value;
    const opacity = parseFloat($('#wm-opacity').value);
    const style = $('#wm-style').value;
    const position = $('#wm-position').value;
    const pagesOption = $('#wm-pages').value;

    let pageIndices = 'all';
    if (pagesOption === 'range') {
      pageIndices = parsePageRange($('#wm-range').value, state.totalPages);
      if (pageIndices.length === 0) {
        showToast('Enter a valid page range');
        return;
      }
    }

    // Save preferences
    Storage.set('watermarkPrefs', { text, fontSize, color: colorHex, opacity, style, position });

    try {
      await addWatermark(state.pdfLibDoc, text, {
        fontSize,
        colorHex,
        opacity,
        diagonal: style === 'diagonal',
        position,
        pageIndices,
      });
      await refreshAfterEdit();
      closeModal('modal-watermark');
      showToast('Watermark applied');
    } catch (err) {
      showToast('Watermark failed: ' + err.message);
    }
  });
}

// --- Download Modal ---
function setupDownloadModal() {
  $('#btn-download-execute').addEventListener('click', async () => {
    if (!state.pdfLibDoc) return;
    try {
      const bytes = await savePdf(state.pdfLibDoc);
      const filename = $('#download-filename').value || (state.fileName + '_edited.pdf');
      downloadBlob(bytes, filename);
      closeModal('modal-download');
      showToast('PDF downloaded');
    } catch (err) {
      showToast('Download failed: ' + err.message);
    }
  });
}

// ============================================================
// Keyboard shortcuts
// ============================================================
function setupKeyboard() {
  document.addEventListener('keydown', (e) => {
    // Don't capture when typing in inputs
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;

    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      goToPage(state.currentPage - 1);
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      goToPage(state.currentPage + 1);
    } else if (e.key === 'Escape') {
      setActiveTool(null);
      $$('.modal-overlay').forEach(m => m.style.display = 'none');
    } else if (e.key === '+' || e.key === '=') {
      zoomIn();
    } else if (e.key === '-') {
      zoomOut();
    }
  });
}

// ============================================================
// Start
// ============================================================
init();
