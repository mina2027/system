import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';
import bidiFactory from 'bidi-js';
import reshaperPkg from 'arabic-persian-reshaper';

const { ArabicShaper } = reshaperPkg;
const bidi = (bidiFactory as unknown as () => any)();

export function shapeArabic(input: unknown): string {
  const text = String(input ?? '');
  if (!text) return '';
  // eslint-disable-next-line no-control-regex
  if (!/[\u0600-\u06FF]/.test(text)) return text;
  const shaped = ArabicShaper.convertArabic(text);
  try {
    const levels = bidi.getEmbeddingLevels(shaped, 'rtl');
    return bidi.getReorderedString(shaped, levels);
  } catch {
    return shaped;
  }
}

export function formatMinor(minor: number | null | undefined): string {
  const value = (Number(minor) || 0) / 100;
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export interface ReportColumn {
  key: string;
  header: string;
  type?: 'text' | 'money' | 'number' | 'date';
  width?: number;
}

export interface ReportTable {
  title: string;
  subtitle?: string;
  columns: ReportColumn[];
  rows: Array<Record<string, string | number | Date | null | undefined>>;
  summary?: Array<{ label: string; valueMinor?: number; valueText?: string }>;
  generatedAt?: Date;
}

function cellText(column: ReportColumn, value: unknown): string {
  if (value === null || value === undefined) return '';
  if (column.type === 'money') return formatMinor(Number(value));
  if (column.type === 'date') {
    const date = value instanceof Date ? value : new Date(String(value));
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toISOString().slice(0, 10);
  }
  if (column.type === 'number') return Number(value).toLocaleString('en-US');
  return String(value);
}

function findFont(): { regular: string | null; bold: string | null } {
  const candidates: string[] = [];
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 8; i += 1) {
      candidates.push(path.resolve(here, ...Array(i).fill('..'), 'assets', 'fonts', 'Amiri-Regular.ttf'));
    }
  } catch {
    // تجاهل
  }
  candidates.push(path.resolve(process.cwd(), 'assets', 'fonts', 'Amiri-Regular.ttf'));
  candidates.push(path.resolve(process.cwd(), '..', '..', 'assets', 'fonts', 'Amiri-Regular.ttf'));
  candidates.push(path.resolve(process.cwd(), '..', 'assets', 'fonts', 'Amiri-Regular.ttf'));
  const regular = candidates.find((candidate) => existsSync(candidate)) ?? null;
  let bold: string | null = null;
  if (regular) {
    const boldPath = path.join(path.dirname(regular), 'Amiri-Bold.ttf');
    if (existsSync(boldPath)) bold = boldPath;
  }
  return { regular, bold };
}

function truncateToWidth(doc: PDFKit.PDFDocument, text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (doc.widthOfString(text) <= maxWidth) return text;
  let result = text;
  while (result.length > 1 && doc.widthOfString(`${result}…`) > maxWidth) {
    result = result.slice(0, -1);
  }
  return `${result}…`;
}

export async function buildPdfReport(table: ReportTable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: 'A4', margin: 30, bufferPages: true });
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const { regular, bold } = findFont();
      const fontName = regular ? 'Amiri' : 'Helvetica';
      if (regular) doc.registerFont('Amiri', regular);
      if (bold) doc.registerFont('AmiriBold', bold);
      const boldName = bold ? 'AmiriBold' : fontName;
      doc.font(fontName);

      const pageWidth = doc.page.width;
      const left = 30;
      const usableWidth = pageWidth - left * 2;

      // الترويسة
      doc.font(boldName).fontSize(18).text(shapeArabic(table.title), left, 30, { width: usableWidth, align: 'center' });
      doc.font(fontName).fontSize(10);
      let headerY = 58;
      if (table.subtitle) {
        doc.text(shapeArabic(table.subtitle), left, headerY, { width: usableWidth, align: 'center' });
        headerY += 16;
      }
      const generated = table.generatedAt ?? new Date();
      doc.fontSize(8).fillColor('#555555').text(
        shapeArabic(`تاريخ الإصدار: ${generated.toISOString().slice(0, 16).replace('T', ' ')}`),
        left,
        headerY,
        { width: usableWidth, align: 'center' },
      );
      doc.fillColor('#000000');

      // أعمدة الجدول (تُرسم من اليمين إلى اليسار)
      const columns = table.columns;
      const weights = columns.map((column) => column.width ?? 1);
      const weightSum = weights.reduce((sum, weight) => sum + weight, 0) || 1;
      const widths = weights.map((weight) => (weight / weightSum) * usableWidth);
      const fontSize = columns.length > 9 ? 6.5 : columns.length > 6 ? 7.5 : 8.5;
      const rowHeight = fontSize + 8;
      const startY = headerY + 24;
      let y = startY;

      const drawTableHeader = () => {
        doc.rect(left, y, usableWidth, rowHeight + 2).fill('#1f2937');
        doc.fillColor('#ffffff').font(boldName).fontSize(fontSize);
        let x = left + usableWidth;
        for (let i = 0; i < columns.length; i += 1) {
          const width = widths[i]!;
          x -= width;
          const label = truncateToWidth(doc, shapeArabic(columns[i]!.header), width - 6);
          doc.text(label, x + 3, y + 4, { width: width - 6, align: 'center', lineBreak: false });
        }
        doc.fillColor('#000000').font(fontName);
        y += rowHeight + 2;
      };

      drawTableHeader();
      let rowIndex = 0;
      for (const row of table.rows) {
        if (y + rowHeight > doc.page.height - 50) {
          doc.addPage();
          y = 36;
          drawTableHeader();
        }
        if (rowIndex % 2 === 1) {
          doc.rect(left, y, usableWidth, rowHeight).fill('#f3f4f6');
          doc.fillColor('#000000');
        }
        doc.font(fontName).fontSize(fontSize);
        let x = left + usableWidth;
        for (let i = 0; i < columns.length; i += 1) {
          const column = columns[i]!;
          const width = widths[i]!;
          x -= width;
          const raw = cellText(column, row[column.key]);
          const text = column.type === 'money' || column.type === 'number' || column.type === 'date' ? raw : shapeArabic(raw);
          const clipped = truncateToWidth(doc, text, width - 6);
          doc.fillColor('#111827').text(clipped, x + 3, y + 4, {
            width: width - 6,
            align: column.type === 'money' || column.type === 'number' ? 'right' : 'right',
            lineBreak: false,
          });
        }
        doc.moveTo(left, y + rowHeight).lineTo(left + usableWidth, y + rowHeight).strokeColor('#e5e7eb').lineWidth(0.5).stroke();
        y += rowHeight;
        rowIndex += 1;
        if (rowIndex > 3000) break;
      }

      if (table.summary && table.summary.length > 0) {
        if (y + 24 + table.summary.length * 16 > doc.page.height - 40) {
          doc.addPage();
          y = 36;
        }
        y += 14;
        doc.font(boldName).fontSize(10).text(shapeArabic('الإجماليات'), left, y, { width: usableWidth, align: 'right' });
        y += 16;
        doc.font(fontName).fontSize(9);
        for (const item of table.summary) {
          const value = item.valueMinor !== undefined ? formatMinor(item.valueMinor) : shapeArabic(item.valueText ?? '');
          doc.fillColor('#111827').text(shapeArabic(item.label), left + usableWidth / 2, y, { width: usableWidth / 2, align: 'right' });
          doc.text(value, left, y, { width: usableWidth / 2, align: 'left' });
          y += 15;
        }
      }

      // تذييل الصفحات
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i += 1) {
        doc.switchToPage(range.start + i);
        doc.font(fontName).fontSize(8).fillColor('#6b7280').text(
          shapeArabic(`صفحة ${i + 1} من ${range.count}`),
          left,
          doc.page.height - 28,
          { width: usableWidth, align: 'center' },
        );
      }
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

// ExcelJS غير مهيأ لأنواع كاملة للكتابة والتنسيق؛ نستخدم واجهة مرنة
type AnySheet = any;
type AnyWorkbook = any;

export async function buildExcelReport(table: ReportTable): Promise<Buffer> {
  const WorkbookCtor = (ExcelJS as unknown as { Workbook: new () => AnyWorkbook }).Workbook;
  const workbook: AnyWorkbook = new WorkbookCtor();
  workbook.creator = 'نظام إدارة التجزئة';
  workbook.created = new Date();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (workbook as any).views = [{ rightToLeft: true, activeTab: 0 }];
  const sheet: AnySheet = workbook.addWorksheet('التقرير', {
    views: [{ rightToLeft: true, state: 'frozen', ySplit: 4 }],
  });

  const totalWeight = table.columns.reduce((sum, column) => sum + (column.width ?? 1), 0) || 1;
  sheet.columns = table.columns.map((column, index) => ({
    key: column.key,
    width: Math.max(12, Math.round(((column.width ?? 1) / totalWeight) * 110)),
    style: {
      alignment: { horizontal: column.type === 'money' || column.type === 'number' ? 'left' : 'right', vertical: 'middle', readingOrder: 'rtl' },
    },
    header: column.header,
  }));

  sheet.mergeCells(1, 1, 1, table.columns.length);
  const titleCell = sheet.getCell(1, 1);
  titleCell.value = table.title;
  titleCell.font = { name: 'Cairo', size: 16, bold: true };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  sheet.getRow(1).height = 28;

  sheet.mergeCells(2, 1, 2, table.columns.length);
  const subtitleCell = sheet.getCell(2, 1);
  subtitleCell.value = `${table.subtitle ?? ''} — تاريخ الإصدار: ${(table.generatedAt ?? new Date()).toISOString().slice(0, 16).replace('T', ' ')}`;
  subtitleCell.font = { name: 'Cairo', size: 10, color: { argb: 'FF6B7280' } };
  subtitleCell.alignment = { horizontal: 'center' };

  // الصف 4 هو صف العناوين (بعد التفريغ)
  const headerRow = sheet.getRow(4);
  table.columns.forEach((column, index) => {
    const cell = headerRow.getCell(index + 1);
    cell.value = column.header;
    cell.font = { name: 'Cairo', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F2937' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
  headerRow.height = 24;

  let currentRow = 5;
  for (const row of table.rows) {
    const sheetRow = sheet.getRow(currentRow);
    table.columns.forEach((column, index) => {
      const cell = sheetRow.getCell(index + 1);
      const value = row[column.key];
      if (column.type === 'money') {
        cell.value = value === null || value === undefined ? null : Number(value) / 100;
        cell.numFmt = '#,##0.00';
      } else if (column.type === 'number') {
        cell.value = value === null || value === undefined ? null : Number(value);
        cell.numFmt = '#,##0';
      } else if (column.type === 'date') {
        cell.value = value ? new Date(value as never) : null;
        cell.numFmt = 'yyyy-mm-dd';
      } else {
        cell.value = value === null || value === undefined ? '' : String(value);
      }
      cell.font = { name: 'Cairo', size: 10 };
      cell.alignment = {
        horizontal: column.type === 'money' || column.type === 'number' ? 'left' : 'right',
        vertical: 'middle',
        readingOrder: 'rtl',
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE5E7EB' } },
        bottom: { style: 'thin', color: { argb: 'FFE5E7EB' } },
        left: { style: 'thin', color: { argb: 'FFE5E7EB' } },
        right: { style: 'thin', color: { argb: 'FFE5E7EB' } },
      };
    });
    currentRow += 1;
  }

  if (table.summary && table.summary.length > 0) {
    currentRow += 1;
    for (const item of table.summary) {
      const labelRow = sheet.getRow(currentRow);
      labelRow.getCell(1).value = item.label;
      labelRow.getCell(1).font = { name: 'Cairo', size: 11, bold: true };
      if (item.valueMinor !== undefined) {
        const valueCell = labelRow.getCell(Math.min(2, table.columns.length));
        valueCell.value = item.valueMinor / 100;
        valueCell.numFmt = '#,##0.00';
        valueCell.font = { name: 'Cairo', size: 11, bold: true };
      } else {
        const valueCell = labelRow.getCell(Math.min(2, table.columns.length));
        valueCell.value = item.valueText ?? '';
        valueCell.font = { name: 'Cairo', size: 11, bold: true };
      }
      currentRow += 1;
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer as ArrayBuffer);
}
