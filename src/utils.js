/**
 * Convert canvas coords (top-left origin) to PDF coords (bottom-left origin)
 */
export function canvasToPdf(canvasX, canvasY, pageHeight, scale) {
  return {
    x: canvasX / scale,
    y: pageHeight - (canvasY / scale),
  };
}

/**
 * Convert PDF coords to canvas coords
 */
export function pdfToCanvas(pdfX, pdfY, pageHeight, scale) {
  return {
    x: pdfX * scale,
    y: (pageHeight - pdfY) * scale,
  };
}

/**
 * Parse a hex color (#rrggbb) to {r, g, b} with values 0–1
 */
export function hexToRgb01(hex) {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!result) return { r: 0, g: 0, b: 0 };
  return {
    r: parseInt(result[1], 16) / 255,
    g: parseInt(result[2], 16) / 255,
    b: parseInt(result[3], 16) / 255,
  };
}

/**
 * Parse a page range string like "1-3, 5, 8-12" into an array of 0-based indices
 */
export function parsePageRange(rangeStr, totalPages) {
  const indices = new Set();
  const parts = rangeStr.split(',').map(s => s.trim()).filter(Boolean);

  for (const part of parts) {
    const rangeParts = part.split('-').map(s => parseInt(s.trim(), 10));
    if (rangeParts.length === 1) {
      const p = rangeParts[0];
      if (p >= 1 && p <= totalPages) indices.add(p - 1);
    } else if (rangeParts.length === 2) {
      const [start, end] = rangeParts;
      if (!isNaN(start) && !isNaN(end)) {
        for (let i = Math.max(1, start); i <= Math.min(totalPages, end); i++) {
          indices.add(i - 1);
        }
      }
    }
  }

  return Array.from(indices).sort((a, b) => a - b);
}

/**
 * Show a toast notification
 */
export function showToast(message, duration = 2500) {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), duration);
}

/**
 * Download bytes as a file
 */
export function downloadBlob(bytes, filename) {
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Create an element with attributes
 */
export function el(tag, attrs = {}, children = []) {
  const elem = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'style' && typeof v === 'object') {
      Object.assign(elem.style, v);
    } else if (k.startsWith('on')) {
      elem.addEventListener(k.slice(2).toLowerCase(), v);
    } else {
      elem.setAttribute(k, v);
    }
  }
  for (const child of children) {
    if (typeof child === 'string') elem.appendChild(document.createTextNode(child));
    else if (child) elem.appendChild(child);
  }
  return elem;
}

/**
 * Debounce function
 */
export function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}
