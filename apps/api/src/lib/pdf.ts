import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { PDFFont, PDFPage, RGB } from 'pdf-lib';

/** Minimal table-and-text layout on A4 pages for the daily report. */

const A4: [number, number] = [595.28, 841.89];
export const MARGIN = 40;
export const CONTENT_WIDTH = A4[0] - MARGIN * 2;
const FOOTER_SPACE = 36;

export const INK = rgb(0.04, 0.04, 0.04);
export const MUTED = rgb(0.42, 0.42, 0.42);
export const RULE = rgb(0.85, 0.85, 0.85);
export const ZEBRA = rgb(0.965, 0.965, 0.965);
export const RED = rgb(0.86, 0.15, 0.15);
export const GREEN = rgb(0.02, 0.59, 0.41);
export const AMBER = rgb(0.85, 0.47, 0.02);

/**
 * The standard PDF fonts only cover Latin-1 (WinAnsi). Other characters, such as Khmer,
 * become "?" so a name never breaks the report.
 */
export function pdfSafe(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—→]/g, (c) => (c === '→' ? '->' : '-'))
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
}

export interface Column {
  title: string;
  width: number;
  align?: 'left' | 'right';
  mono?: boolean;
}

export interface Cell {
  text: string;
  color?: RGB;
  bold?: boolean;
}

export class PdfWriter {
  readonly doc: PDFDocument;
  page!: PDFPage;
  y = 0;
  sans!: PDFFont;
  bold!: PDFFont;
  mono!: PDFFont;
  monoBold!: PDFFont;

  private constructor(doc: PDFDocument) {
    this.doc = doc;
  }

  static async create(title: string): Promise<PdfWriter> {
    const doc = await PDFDocument.create();
    doc.setTitle(pdfSafe(title));
    doc.setCreator('OnePing');
    doc.setProducer('OnePing');
    const w = new PdfWriter(doc);
    w.sans = await doc.embedFont(StandardFonts.Helvetica);
    w.bold = await doc.embedFont(StandardFonts.HelveticaBold);
    w.mono = await doc.embedFont(StandardFonts.Courier);
    w.monoBold = await doc.embedFont(StandardFonts.CourierBold);
    w.addPage();
    return w;
  }

  addPage() {
    this.page = this.doc.addPage(A4);
    this.y = A4[1] - MARGIN;
  }

  /** Starts a new page when less than `height` points are left. */
  ensure(height: number): boolean {
    if (this.y - height < MARGIN + FOOTER_SPACE) {
      this.addPage();
      return true;
    }
    return false;
  }

  /** Cuts text with "..." so it fits `width`. */
  fit(text: string, font: PDFFont, size: number, width: number): string {
    let t = pdfSafe(text);
    if (font.widthOfTextAtSize(t, size) <= width) return t;
    while (t.length > 1 && font.widthOfTextAtSize(`${t}...`, size) > width) t = t.slice(0, -1);
    return `${t}...`;
  }

  text(
    s: string,
    x: number,
    y: number,
    opts: {
      font?: PDFFont;
      size?: number;
      color?: RGB;
      width?: number;
      align?: 'left' | 'right';
    } = {},
  ) {
    const font = opts.font ?? this.sans;
    const size = opts.size ?? 10;
    const t = opts.width ? this.fit(s, font, size, opts.width) : pdfSafe(s);
    const dx =
      opts.align === 'right' && opts.width ? opts.width - font.widthOfTextAtSize(t, size) : 0;
    this.page.drawText(t, { x: x + dx, y, size, font, color: opts.color ?? INK });
  }

  /** Mono uppercase label, like the dashboard's Label. */
  label(s: string, x: number, y: number, color: RGB = MUTED) {
    this.text(s.toUpperCase(), x, y, { font: this.monoBold, size: 7.5, color });
  }

  section(title: string) {
    this.ensure(60);
    this.y -= 18;
    this.label(title, MARGIN, this.y, INK);
    this.y -= 8;
  }

  /** A table that repeats its header on each new page. Rows are 18 pt high. */
  table(columns: Column[], rows: Cell[][]) {
    const rowH = 18;
    const header = () => {
      this.page.drawRectangle({
        x: MARGIN,
        y: this.y - rowH,
        width: CONTENT_WIDTH,
        height: rowH,
        color: ZEBRA,
      });
      let x = MARGIN;
      for (const c of columns) {
        const pad = 6;
        const t = c.title.toUpperCase();
        const w = c.width - pad * 2;
        const dx = c.align === 'right' ? w - this.monoBold.widthOfTextAtSize(t, 7) : 0;
        this.page.drawText(t, {
          x: x + pad + dx,
          y: this.y - 12,
          size: 7,
          font: this.monoBold,
          color: MUTED,
        });
        x += c.width;
      }
      this.y -= rowH;
      this.page.drawLine({
        start: { x: MARGIN, y: this.y },
        end: { x: MARGIN + CONTENT_WIDTH, y: this.y },
        thickness: 0.6,
        color: RULE,
      });
    };
    this.ensure(rowH * 3);
    header();
    rows.forEach((row) => {
      if (this.ensure(rowH)) header();
      let x = MARGIN;
      row.forEach((cell, i) => {
        const c = columns[i];
        if (!c) return;
        const font = c.mono
          ? cell.bold
            ? this.monoBold
            : this.mono
          : cell.bold
            ? this.bold
            : this.sans;
        this.text(cell.text, x + 6, this.y - 12.5, {
          font,
          size: c.mono ? 8.5 : 9,
          color: cell.color ?? INK,
          width: c.width - 12,
          align: c.align,
        });
        x += c.width;
      });
      this.y -= rowH;
      this.page.drawLine({
        start: { x: MARGIN, y: this.y },
        end: { x: MARGIN + CONTENT_WIDTH, y: this.y },
        thickness: 0.4,
        color: RULE,
      });
    });
  }

  /** Footer on every page; call once at the end. */
  footer(left: string) {
    const pages = this.doc.getPages();
    pages.forEach((p, i) => {
      const y = MARGIN - 14;
      p.drawLine({
        start: { x: MARGIN, y: y + 14 },
        end: { x: MARGIN + CONTENT_WIDTH, y: y + 14 },
        thickness: 0.4,
        color: RULE,
      });
      p.drawText(pdfSafe(left), { x: MARGIN, y, size: 7.5, font: this.sans, color: MUTED });
      const right = `Page ${i + 1} of ${pages.length}`;
      p.drawText(right, {
        x: MARGIN + CONTENT_WIDTH - this.sans.widthOfTextAtSize(right, 7.5),
        y,
        size: 7.5,
        font: this.sans,
        color: MUTED,
      });
    });
  }

  save(): Promise<Uint8Array> {
    return this.doc.save();
  }
}
