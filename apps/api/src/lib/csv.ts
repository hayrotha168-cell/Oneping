export type CsvCell = string | number | null | undefined;

/** UTF-8 byte order mark: makes Excel read the file as UTF-8. */
const BOM = String.fromCharCode(0xfeff);

// Cells starting with these can run as formulas in spreadsheet apps (CSV injection).
const FORMULA_START = /^[=+\-@\t\r]/;

function cell(v: CsvCell): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v === 'string' && FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 CSV with a UTF-8 BOM so Excel reads non-ASCII names correctly. */
export function toCsv(header: string[], rows: CsvCell[][]): string {
  const lines = [header, ...rows].map((r) => r.map(cell).join(','));
  return `${BOM}${lines.join('\r\n')}\r\n`;
}
