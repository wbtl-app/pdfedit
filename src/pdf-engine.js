import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, rgb, StandardFonts, degrees } from 'pdf-lib';
import { hexToRgb01 } from './utils.js';

// Point worker to locally bundled file
pdfjsLib.GlobalWorkerOptions.workerSrc = './assets/pdf.worker.min.mjs';

/**
 * Load a PDF from an ArrayBuffer.
 * Returns both the PDF.js doc (for rendering) and the pdf-lib doc (for editing).
 */
export async function loadPdf(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const pdfJsDoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  const pdfLibDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  return { pdfJsDoc, pdfLibDoc, bytes };
}

/**
 * Reload a pdf-lib doc into a new PDF.js doc for re-rendering after modifications.
 */
export async function reloadForRendering(pdfLibDoc) {
  const savedBytes = await pdfLibDoc.save();
  const pdfJsDoc = await pdfjsLib.getDocument({ data: savedBytes }).promise;
  return { pdfJsDoc, bytes: savedBytes };
}

/**
 * Save the pdf-lib document to bytes.
 */
export async function savePdf(pdfLibDoc) {
  return await pdfLibDoc.save();
}

/**
 * Render a single page to a canvas at the given scale.
 */
export async function renderPage(pdfJsDoc, pageNum, canvas, scale = 1) {
  const page = await pdfJsDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale });
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return viewport;
}

/**
 * Render a page thumbnail at a small scale.
 */
export async function renderThumbnail(pdfJsDoc, pageNum, canvas, maxWidth = 150) {
  const page = await pdfJsDoc.getPage(pageNum);
  const unscaledViewport = page.getViewport({ scale: 1 });
  const thumbScale = maxWidth / unscaledViewport.width;
  const viewport = page.getViewport({ scale: thumbScale });
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d');
  await page.render({ canvasContext: ctx, viewport }).promise;
}

/**
 * Get the original (unscaled) page size from pdf-lib
 */
export function getPageSize(pdfLibDoc, pageIndex) {
  const page = pdfLibDoc.getPage(pageIndex);
  return page.getSize();
}

// --- Annotation operations ---

const FONT_MAP = {
  'Helvetica': StandardFonts.Helvetica,
  'HelveticaBold': StandardFonts.HelveticaBold,
  'Courier': StandardFonts.Courier,
  'CourierOblique': StandardFonts.CourierOblique,
  'TimesRoman': StandardFonts.TimesRoman,
  'TimesRomanItalic': StandardFonts.TimesRomanItalic,
};

export async function addTextAnnotation(pdfLibDoc, pageIndex, text, x, y, fontSize, colorHex, fontName) {
  const page = pdfLibDoc.getPage(pageIndex);
  const fontKey = FONT_MAP[fontName] || StandardFonts.Helvetica;
  const font = await pdfLibDoc.embedFont(fontKey);
  const { height } = page.getSize();
  const c = hexToRgb01(colorHex);
  const pdfY = height - y - fontSize;

  // Handle multiline
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    page.drawText(lines[i], {
      x,
      y: pdfY - (i * fontSize * 1.2),
      size: fontSize,
      font,
      color: rgb(c.r, c.g, c.b),
    });
  }
}

export function addFreehandDrawing(pdfLibDoc, pageIndex, strokes, strokeColorHex, strokeWidth) {
  const page = pdfLibDoc.getPage(pageIndex);
  const { height } = page.getSize();
  const c = hexToRgb01(strokeColorHex);

  for (const stroke of strokes) {
    for (let i = 1; i < stroke.length; i++) {
      page.drawLine({
        start: { x: stroke[i - 1].x, y: height - stroke[i - 1].y },
        end: { x: stroke[i].x, y: height - stroke[i].y },
        thickness: strokeWidth,
        color: rgb(c.r, c.g, c.b),
      });
    }
  }
}

export function addHighlight(pdfLibDoc, pageIndex, x, y, w, h, colorHex, opacity) {
  const page = pdfLibDoc.getPage(pageIndex);
  const { height } = page.getSize();
  const c = hexToRgb01(colorHex);
  page.drawRectangle({
    x,
    y: height - y - h,
    width: w,
    height: h,
    color: rgb(c.r, c.g, c.b),
    opacity,
  });
}

export function addRectangle(pdfLibDoc, pageIndex, x, y, w, h, strokeColorHex, strokeWidth) {
  const page = pdfLibDoc.getPage(pageIndex);
  const { height } = page.getSize();
  const c = hexToRgb01(strokeColorHex);
  page.drawRectangle({
    x,
    y: height - y - h,
    width: w,
    height: h,
    borderColor: rgb(c.r, c.g, c.b),
    borderWidth: strokeWidth,
    opacity: 0,
  });
}

export function addLine(pdfLibDoc, pageIndex, x1, y1, x2, y2, strokeColorHex, strokeWidth) {
  const page = pdfLibDoc.getPage(pageIndex);
  const { height } = page.getSize();
  const c = hexToRgb01(strokeColorHex);
  page.drawLine({
    start: { x: x1, y: height - y1 },
    end: { x: x2, y: height - y2 },
    thickness: strokeWidth,
    color: rgb(c.r, c.g, c.b),
  });
}

export async function addImageAnnotation(pdfLibDoc, pageIndex, imageBytes, imageType, x, y, width, height) {
  const page = pdfLibDoc.getPage(pageIndex);
  const pageSize = page.getSize();
  let image;
  if (imageType === 'image/png') {
    image = await pdfLibDoc.embedPng(imageBytes);
  } else {
    image = await pdfLibDoc.embedJpg(imageBytes);
  }
  page.drawImage(image, {
    x,
    y: pageSize.height - y - height,
    width,
    height,
  });
}

export async function addSignatureImage(pdfLibDoc, pageIndex, dataUri, x, y, width, height) {
  const page = pdfLibDoc.getPage(pageIndex);
  const pageSize = page.getSize();
  // Data URI is always PNG from canvas
  const base64 = dataUri.split(',')[1];
  const bytes = Uint8Array.from(atob(base64), ch => ch.charCodeAt(0));
  const image = await pdfLibDoc.embedPng(bytes);
  page.drawImage(image, {
    x,
    y: pageSize.height - y - height,
    width,
    height,
  });
}

// --- Page operations ---

export function rotatePage(pdfLibDoc, pageIndex, deg) {
  const page = pdfLibDoc.getPage(pageIndex);
  const current = page.getRotation().angle;
  page.setRotation(degrees(current + deg));
}

export function deletePage(pdfLibDoc, pageIndex) {
  pdfLibDoc.removePage(pageIndex);
}

export function insertBlankPage(pdfLibDoc, afterIndex, w = 595, h = 842) {
  pdfLibDoc.insertPage(afterIndex + 1, [w, h]);
}

export async function mergePdfs(pdfBytesArray) {
  const mergedPdf = await PDFDocument.create();
  for (const pdfBytes of pdfBytesArray) {
    const srcPdf = await PDFDocument.load(pdfBytes);
    const pages = await mergedPdf.copyPages(srcPdf, srcPdf.getPageIndices());
    pages.forEach(page => mergedPdf.addPage(page));
  }
  return await mergedPdf.save();
}

export async function splitPdf(srcBytes, pageIndices) {
  const srcPdf = await PDFDocument.load(srcBytes);
  const newPdf = await PDFDocument.create();
  const pages = await newPdf.copyPages(srcPdf, pageIndices);
  pages.forEach(page => newPdf.addPage(page));
  return await newPdf.save();
}

export async function reorderPages(srcBytes, newOrder) {
  const srcPdf = await PDFDocument.load(srcBytes);
  const newPdf = await PDFDocument.create();
  const pages = await newPdf.copyPages(srcPdf, newOrder);
  pages.forEach(page => newPdf.addPage(page));
  return { pdfLibDoc: newPdf, bytes: await newPdf.save() };
}

// --- Form operations ---

export function detectFormFields(pdfLibDoc) {
  try {
    const form = pdfLibDoc.getForm();
    const fields = form.getFields();
    return fields.map(field => ({
      name: field.getName(),
      type: field.constructor.name,
      field,
    }));
  } catch {
    return [];
  }
}

export function fillTextField(pdfLibDoc, fieldName, value) {
  const form = pdfLibDoc.getForm();
  const field = form.getTextField(fieldName);
  field.setText(value);
}

export function toggleCheckbox(pdfLibDoc, fieldName) {
  const form = pdfLibDoc.getForm();
  const field = form.getCheckBox(fieldName);
  if (field.isChecked()) field.uncheck();
  else field.check();
}

export function setDropdown(pdfLibDoc, fieldName, value) {
  const form = pdfLibDoc.getForm();
  const field = form.getDropdown(fieldName);
  field.select(value);
}

export function flattenForm(pdfLibDoc) {
  const form = pdfLibDoc.getForm();
  form.flatten();
}

// --- Watermark ---

export async function addWatermark(pdfLibDoc, text, options) {
  const { fontSize, colorHex, opacity, diagonal, position, pageIndices } = options;
  const font = await pdfLibDoc.embedFont(StandardFonts.Helvetica);
  const pages = pdfLibDoc.getPages();
  const c = hexToRgb01(colorHex);

  const targets = pageIndices === 'all'
    ? pages
    : pages.filter((_, i) => pageIndices.includes(i));

  for (const page of targets) {
    const { width, height } = page.getSize();

    if (diagonal) {
      const textWidth = font.widthOfTextAtSize(text, fontSize);
      const angle = Math.atan2(height, width);
      page.drawText(text, {
        x: width / 2 - (textWidth / 2) * Math.cos(angle),
        y: height / 2 - fontSize / 2,
        size: fontSize,
        font,
        color: rgb(c.r, c.g, c.b),
        opacity,
        rotate: { type: 'radians', angle },
      });
    } else {
      const textWidth = font.widthOfTextAtSize(text, fontSize);
      const margin = 20;
      let x, y;
      switch (position) {
        case 'top-left':      x = margin; y = height - margin - fontSize; break;
        case 'top-center':    x = (width - textWidth) / 2; y = height - margin - fontSize; break;
        case 'top-right':     x = width - textWidth - margin; y = height - margin - fontSize; break;
        case 'center':        x = (width - textWidth) / 2; y = (height - fontSize) / 2; break;
        case 'bottom-left':   x = margin; y = margin; break;
        case 'bottom-center': x = (width - textWidth) / 2; y = margin; break;
        case 'bottom-right':  x = width - textWidth - margin; y = margin; break;
        default:              x = (width - textWidth) / 2; y = (height - fontSize) / 2;
      }
      page.drawText(text, { x, y, size: fontSize, font, color: rgb(c.r, c.g, c.b), opacity });
    }
  }
}
