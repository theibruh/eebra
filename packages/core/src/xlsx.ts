// A small Excel (.xlsx) writer, so a report opens in Excel with columns wide enough to read, real dates and real
// numbers. Pure and with no dependencies: it returns the bytes of the file. An .xlsx is a zip of XML files; they are
// stored without compression, which every spreadsheet program reads and which keeps this short.
//
// Text can never run: every text cell is written as an inline string, never as a formula, and text that looks like a
// formula also gets Excel's "treat as text" mark, so it stays text if someone edits the cell or saves it as a CSV.

export type XlsxCell = string | number | null;

// text, or note for long text that wraps. date takes YYYY-MM-DD, money dollars, percent 125 for 125%.
export type XlsxColumnKind = "text" | "note" | "date" | "money" | "hours" | "percent";

export interface XlsxColumn {
  header: string;
  kind: XlsxColumnKind;
  // In characters, as Excel counts column widths
  width: number;
}

export interface XlsxSheet {
  name: string;
  columns: readonly XlsxColumn[];
  rows: readonly (readonly XlsxCell[])[];
  // The last row is a total, shown in bold
  boldLastRow?: boolean;
}

const encoder = new TextEncoder();

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_unused, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff]! ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

// Every file gets the same date, so the same report always gives the same bytes: 1 January 1980, the earliest a zip holds
const ZIP_DATE = (1 << 5) | 1;
// File names are UTF-8
const ZIP_FLAGS = 0x0800;

function zipStored(files: readonly { name: string; text: string }[]): Uint8Array<ArrayBuffer> {
  const parts = files.map((file) => {
    const data = encoder.encode(file.text);
    return { name: encoder.encode(file.name), data, crc: crc32(data) };
  });
  const size = parts.reduce((sum, part) => sum + 30 + 46 + part.name.length * 2 + part.data.length, 22);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  let at = 0;
  const put16 = (value: number) => {
    view.setUint16(at, value, true);
    at += 2;
  };
  const put32 = (value: number) => {
    view.setUint32(at, value, true);
    at += 4;
  };
  const putBytes = (value: Uint8Array) => {
    bytes.set(value, at);
    at += value.length;
  };
  // The fields the entry before each file and the list at the end share
  const putCommon = (part: (typeof parts)[number]) => {
    put16(20);
    put16(ZIP_FLAGS);
    put16(0);
    put16(0);
    put16(ZIP_DATE);
    put32(part.crc);
    put32(part.data.length);
    put32(part.data.length);
    put16(part.name.length);
    put16(0);
  };
  const starts: number[] = [];
  for (const part of parts) {
    starts.push(at);
    put32(0x04034b50);
    putCommon(part);
    putBytes(part.name);
    putBytes(part.data);
  }
  const listStart = at;
  parts.forEach((part, index) => {
    put32(0x02014b50);
    put16(20);
    putCommon(part);
    put16(0);
    put16(0);
    put16(0);
    put32(0);
    put32(starts[index]!);
    putBytes(part.name);
  });
  const listSize = at - listStart;
  put32(0x06054b50);
  put16(0);
  put16(0);
  put16(parts.length);
  put16(parts.length);
  put32(listSize);
  put32(listStart);
  put16(0);
  return bytes;
}

// The most characters Excel allows in a cell
const CELL_TEXT_LIMIT = 32767;

// Drops characters XML can't hold at all, which make Excel call a file damaged: control characters, the two non
// characters, and half of a surrogate pair. Whole pairs (emoji) match first and are kept. No lookbehind in the pattern:
// older iPhones can't read one, and it would stop the whole app loading.
function legalXml(text: string): string {
  return text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, (match) => (match.length === 2 ? match : ""));
}

function escapeXml(text: string): string {
  return legalXml(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function cellText(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").slice(0, CELL_TEXT_LIMIT);
  // Excel reads _x0041_ in a cell as the letter A, so an underscore that starts one is written as its own code
  return escapeXml(lines).replace(/_(?=x[0-9A-Fa-f]{4}_)/g, "_x005F_");
}

// Excel's own day number: days since 30 December 1899. Null when it isn't a real date.
export function excelDay(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const millis = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(millis) || new Date(millis).toISOString().slice(0, 10) !== date) return null;
  return Math.round((millis - Date.UTC(1899, 11, 30)) / 86_400_000);
}

const NUMBER_FORMATS = [
  { id: 164, code: "ddd d mmm yyyy" },
  { id: 165, code: '"$"#,##0.00;-"$"#,##0.00' },
  { id: 166, code: "0.00" },
  { id: 167, code: "0.0%" },
];

// Cell styles in the order the stylesheet lists them. Each has a plain and a bold version, then one for the header.
const STYLES = [
  { name: "text", format: 0, attributes: "", alignment: 'vertical="top"' },
  { name: "note", format: 0, attributes: "", alignment: 'vertical="top" wrapText="1"' },
  { name: "date", format: 164, attributes: "", alignment: 'horizontal="left" vertical="top"' },
  { name: "money", format: 165, attributes: "", alignment: 'vertical="top"' },
  { name: "hours", format: 166, attributes: "", alignment: 'vertical="top"' },
  { name: "percent", format: 167, attributes: "", alignment: 'vertical="top"' },
  // Text that looks like a formula, marked as text
  { name: "textMarked", format: 0, attributes: ' quotePrefix="1"', alignment: 'vertical="top"' },
  { name: "noteMarked", format: 0, attributes: ' quotePrefix="1"', alignment: 'vertical="top" wrapText="1"' },
] as const;
const HEADER_STYLE = STYLES.length * 2;

type StyleName = (typeof STYLES)[number]["name"];

function styleIndex(name: StyleName, bold: boolean): number {
  return STYLES.findIndex((style) => style.name === name) * 2 + (bold ? 1 : 0);
}

const XML_START = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN_NAMESPACE = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const OFFICE_RELATIONS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELATIONS = "http://schemas.openxmlformats.org/package/2006/relationships";
const CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml";

function stylesXml(): string {
  const formats = STYLES.flatMap((style) =>
    [0, 1].map(
      (font) =>
        `<xf numFmtId="${style.format}" fontId="${font}" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyAlignment="1"${style.attributes}><alignment ${style.alignment}/></xf>`,
    ),
  );
  formats.push('<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>');
  const font = '<sz val="11"/><name val="Calibri"/><family val="2"/>';
  return (
    `${XML_START}<styleSheet ${MAIN_NAMESPACE}>` +
    `<numFmts count="${NUMBER_FORMATS.length}">${NUMBER_FORMATS.map((format) => `<numFmt numFmtId="${format.id}" formatCode="${escapeXml(format.code)}"/>`).join("")}</numFmts>` +
    `<fonts count="2"><font>${font}</font><font><b/>${font}</font></fonts>` +
    // Excel keeps the first two fills for itself. The third is the header's cream.
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF5EBD7"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${formats.length}">${formats.join("")}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
  );
}

// 0 is A, 26 is AA
export function columnLetters(index: number): string {
  let letters = "";
  for (let left = index + 1; left > 0; left = Math.floor((left - 1) / 26)) letters = String.fromCharCode(65 + ((left - 1) % 26)) + letters;
  return letters;
}

function textCell(reference: string, value: string, style: number): string {
  return `<c r="${reference}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${cellText(value)}</t></is></c>`;
}

function cellXml(reference: string, value: XlsxCell, kind: XlsxColumnKind, bold: boolean): string {
  if (value === null || value === "") return "";
  if (typeof value === "number") {
    // Nothing a spreadsheet can hold: left blank
    if (!Number.isFinite(value)) return "";
    // Rounded so 112.5 / 100 can't come out as 1.1250000000000002
    const shown = kind === "percent" ? Math.round(value * 1e8) / 1e10 : value;
    return `<c r="${reference}" s="${styleIndex(kind, bold)}"><v>${shown}</v></c>`;
  }
  if (kind === "date") {
    const day = excelDay(value);
    if (day !== null) return `<c r="${reference}" s="${styleIndex("date", bold)}"><v>${day}</v></c>`;
  }
  const marked = /^[=+\-@\t\r\n]/.test(value);
  const name = kind === "note" ? (marked ? "noteMarked" : "note") : marked ? "textMarked" : "text";
  return textCell(reference, value, styleIndex(name, bold));
}

function sheetXml(sheet: XlsxSheet, first: boolean): string {
  const letters = sheet.columns.map((_column, index) => columnLetters(index));
  const rows = [`<row r="1">${sheet.columns.map((column, index) => textCell(`${letters[index]!}1`, column.header, HEADER_STYLE)).join("")}</row>`];
  sheet.rows.forEach((row, index) => {
    const number = index + 2;
    const bold = sheet.boldLastRow === true && index === sheet.rows.length - 1;
    rows.push(`<row r="${number}">${sheet.columns.map((column, at) => cellXml(`${letters[at]!}${number}`, row[at] ?? null, column.kind, bold)).join("")}</row>`);
  });
  return (
    `${XML_START}<worksheet ${MAIN_NAMESPACE}><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` +
    // The header row stays put while the rest scrolls
    `<sheetViews><sheetView${first ? ' tabSelected="1"' : ""} workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>` +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    `<cols>${sheet.columns.map((column, index) => `<col min="${index + 1}" max="${index + 1}" width="${column.width}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData>${rows.join("")}</sheetData>` +
    // Prints on A4 across, as wide as the page
    '<pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/></worksheet>'
  );
}

// Names Excel accepts: at most 31 characters, none of \ / ? * [ ] :, no quote at either end, and no two the same
function sheetNames(names: readonly string[]): string[] {
  const taken = new Set<string>();
  return names.map((name, index) => {
    const clean = legalXml(name).replace(/[\\/?*[\]:\r\n\t]/g, " ").trim().slice(0, 31).replace(/^'+|'+$/g, "").trim() || `Sheet${index + 1}`;
    let unique = clean;
    for (let copy = 2; taken.has(unique.toLowerCase()); copy += 1) unique = `${clean.slice(0, 31 - ` (${copy})`.length)} (${copy})`;
    taken.add(unique.toLowerCase());
    return unique;
  });
}

export function writeXlsx(sheets: readonly XlsxSheet[]): Uint8Array<ArrayBuffer> {
  if (sheets.length === 0) throw new Error("A spreadsheet needs at least one sheet");
  const names = sheetNames(sheets.map((sheet) => sheet.name));
  const relation = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${OFFICE_RELATIONS}/${type}" Target="${target}"/>`;
  return zipStored([
    {
      name: "[Content_Types].xml",
      text:
        `${XML_START}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/xl/workbook.xml" ContentType="${CONTENT_TYPE}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${CONTENT_TYPE}.styles+xml"/>` +
        `${sheets.map((_sheet, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${CONTENT_TYPE}.worksheet+xml"/>`).join("")}</Types>`,
    },
    { name: "_rels/.rels", text: `${XML_START}<Relationships xmlns="${PACKAGE_RELATIONS}">${relation("rId1", "officeDocument", "xl/workbook.xml")}</Relationships>` },
    {
      name: "xl/workbook.xml",
      text: `${XML_START}<workbook ${MAIN_NAMESPACE} xmlns:r="${OFFICE_RELATIONS}"><sheets>${names.map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      text: `${XML_START}<Relationships xmlns="${PACKAGE_RELATIONS}">${sheets.map((_sheet, index) => relation(`rId${index + 1}`, "worksheet", `worksheets/sheet${index + 1}.xml`)).join("")}${relation(`rId${sheets.length + 1}`, "styles", "styles.xml")}</Relationships>`,
    },
    { name: "xl/styles.xml", text: stylesXml() },
    ...sheets.map((sheet, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, text: sheetXml(sheet, index === 0) })),
  ]);
}
