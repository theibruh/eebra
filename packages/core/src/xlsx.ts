// A small Excel (.xlsx) writer, so a report opens in Excel with columns wide enough to read, real dates and real
// numbers. Pure and with no dependencies: it returns the bytes of the file. An .xlsx is a zip of XML files. writeXlsx
// stores them as they are; writeSmallXlsx has the browser compress them, for a file that can hold years.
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
  // A titled sheet has its name and a line about it on top, then a table with stripes and filter buttons
  title?: string;
  subtitle?: string;
  // Said in place of the table when there are no rows
  emptyWords?: string;
  // For a titled sheet, a link under the title to go back to this one
  backTo?: string;
  // Columns on the left that stay put while the rest scrolls sideways
  freeze?: number;
  // The colour of the tab at the bottom, like "FF0B6B69"
  tab?: string;
  // A page of words rather than a table: no column headings, and these rows (counted from 0) are headings
  headings?: readonly number[];
  // The first cell of a row (counted from 0) goes to another sheet when pressed
  links?: readonly { row: number; sheet: string }[];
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

interface ZipPart {
  name: Uint8Array;
  data: Uint8Array;
  crc: number;
  // Before it was compressed. method is 0 for stored, 8 for compressed.
  fullSize: number;
  method: 0 | 8;
}

function storedPart(name: string, text: string): ZipPart {
  const data = encoder.encode(text);
  return { name: encoder.encode(name), data, crc: crc32(data), fullSize: data.length, method: 0 };
}

// An older browser that can't compress gets the bigger file, which opens just the same
async function smallPart(name: string, text: string): Promise<ZipPart> {
  const part = storedPart(name, text);
  try {
    const stream = new Blob([part.data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    return { ...part, data: new Uint8Array(await new Response(stream).arrayBuffer()), method: 8 };
  } catch {
    return part;
  }
}

function zip(parts: readonly ZipPart[]): Uint8Array<ArrayBuffer> {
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
  const putCommon = (part: ZipPart) => {
    put16(20);
    put16(ZIP_FLAGS);
    put16(part.method);
    put16(0);
    put16(ZIP_DATE);
    put32(part.crc);
    put32(part.data.length);
    put32(part.fullSize);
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

// A little space on the right, so a number never touches the words in the next column
const NUMBER_ALIGNMENT = 'horizontal="right" vertical="top" indent="1"';

// Cell styles in the order the stylesheet lists them. Each has a plain and a bold version, then one for the header.
const STYLES = [
  { name: "text", format: 0, attributes: "", alignment: 'vertical="top"' },
  { name: "note", format: 0, attributes: "", alignment: 'vertical="top" wrapText="1"' },
  { name: "date", format: 164, attributes: "", alignment: 'horizontal="left" vertical="top"' },
  { name: "money", format: 165, attributes: "", alignment: NUMBER_ALIGNMENT },
  { name: "hours", format: 166, attributes: "", alignment: NUMBER_ALIGNMENT },
  { name: "percent", format: 167, attributes: "", alignment: NUMBER_ALIGNMENT },
  // Text that looks like a formula, marked as text
  { name: "textMarked", format: 0, attributes: ' quotePrefix="1"', alignment: 'vertical="top"' },
  { name: "noteMarked", format: 0, attributes: ' quotePrefix="1"', alignment: 'vertical="top" wrapText="1"' },
  // A plain number, such as minutes
  { name: "count", format: 0, attributes: "", alignment: NUMBER_ALIGNMENT },
] as const;
const HEADER_STYLE = STYLES.length * 2;
const TITLE_STYLE = HEADER_STYLE + 1;
const SUBTITLE_STYLE = HEADER_STYLE + 2;
const HEADING_STYLE = HEADER_STYLE + 3;
const LINK_STYLE = HEADER_STYLE + 4;
const TEAL = "FF0B6B69";
const TABLE_STYLE = "Eebra";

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
  const special = (font: number, fill: number, alignment: string) => `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment ${alignment}/></xf>`;
  // In the order of HEADER_STYLE, TITLE_STYLE, SUBTITLE_STYLE, HEADING_STYLE and LINK_STYLE
  formats.push(special(2, 2, 'vertical="center" wrapText="1"'), special(3, 0, 'vertical="center"'), special(4, 0, 'vertical="top"'), special(5, 0, 'vertical="bottom"'), special(6, 0, 'vertical="top"'));
  const face = '<name val="Calibri"/><family val="2"/>';
  const font = `<sz val="11"/>${face}`;
  return (
    `${XML_START}<styleSheet ${MAIN_NAMESPACE}>` +
    `<numFmts count="${NUMBER_FORMATS.length}">${NUMBER_FORMATS.map((format) => `<numFmt numFmtId="${format.id}" formatCode="${escapeXml(format.code)}"/>`).join("")}</numFmts>` +
    `<fonts count="7"><font>${font}</font><font><b/>${font}</font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/>${face}</font><font><b/><sz val="18"/><color rgb="${TEAL}"/>${face}</font>` +
    `<font><sz val="11"/><color rgb="FF5B6B6B"/>${face}</font><font><b/><sz val="13"/><color rgb="${TEAL}"/>${face}</font><font><u/><sz val="11"/><color rgb="${TEAL}"/>${face}</font></fonts>` +
    // Excel keeps the first two fills for itself. The third is the header's teal.
    '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FF0B6B69"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${formats.length}">${formats.join("")}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    // The look of a table: cream stripes and a fine line under each row, set once rather than on every cell
    '<dxfs count="2"><dxf><border><bottom style="thin"><color rgb="FFE8DFCB"/></bottom><horizontal style="thin"><color rgb="FFE8DFCB"/></horizontal></border></dxf>' +
    '<dxf><fill><patternFill patternType="solid"><fgColor rgb="FFFBF7EE"/><bgColor rgb="FFFBF7EE"/></patternFill></fill></dxf></dxfs>' +
    `<tableStyles count="1" defaultTableStyle="${TABLE_STYLE}"><tableStyle name="${TABLE_STYLE}" pivot="0" count="2"><tableStyleElement type="wholeTable" dxfId="0"/><tableStyleElement type="secondRowStripe" dxfId="1"/></tableStyle></tableStyles></styleSheet>`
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
    return `<c r="${reference}" s="${styleIndex(kind === "text" || kind === "note" ? "count" : kind, bold)}"><v>${shown}</v></c>`;
  }
  if (kind === "date") {
    const day = excelDay(value);
    if (day !== null) return `<c r="${reference}" s="${styleIndex("date", bold)}"><v>${day}</v></c>`;
  }
  const marked = /^[=+\-@\t\r\n]/.test(value);
  const name = kind === "note" ? (marked ? "noteMarked" : "note") : marked ? "textMarked" : "text";
  return textCell(reference, value, styleIndex(name, bold));
}

// The row the column headings are on, counted from 1. A titled sheet has its title, a line about it and a way back above.
const headerRowOf = (sheet: XlsxSheet) => (sheet.title === undefined ? 1 : 4);
const isWords = (sheet: XlsxSheet) => sheet.headings !== undefined;
const isTable = (sheet: XlsxSheet) => sheet.title !== undefined && !isWords(sheet) && sheet.rows.length > 0;
const tableRange = (sheet: XlsxSheet) => {
  // A total stays under the table, so sorting never moves it into the middle
  const last = headerRowOf(sheet) + sheet.rows.length - (sheet.boldLastRow ? 1 : 0);
  return `A${headerRowOf(sheet)}:${columnLetters(sheet.columns.length - 1)}${last}`;
};
const quoted = (name: string) => `'${name.replace(/'/g, "''")}'`;

function sheetXml(sheet: XlsxSheet, first: boolean, safeName: (name: string) => string): string {
  const letters = sheet.columns.map((_column, index) => columnLetters(index));
  const headerRow = headerRowOf(sheet);
  const rows: string[] = [];
  const links: { cell: string; sheet: string }[] = [];
  if (sheet.title !== undefined) {
    rows.push(`<row r="1" ht="30" customHeight="1">${textCell("A1", sheet.title, TITLE_STYLE)}</row>`);
    if (sheet.subtitle) rows.push(`<row r="2">${textCell("A2", sheet.subtitle, SUBTITLE_STYLE)}</row>`);
    if (sheet.backTo) {
      rows.push(`<row r="3" ht="24" customHeight="1">${textCell("A3", `Back to ${sheet.backTo}`, LINK_STYLE)}</row>`);
      links.push({ cell: "A3", sheet: sheet.backTo });
    }
  }
  const empty = sheet.title !== undefined && !isWords(sheet) && sheet.rows.length === 0;
  if (empty) rows.push(`<row r="${headerRow}">${textCell(`A${headerRow}`, sheet.emptyWords ?? "Nothing here", styleIndex("text", false))}</row>`);
  else if (!isWords(sheet)) rows.push(`<row r="${headerRow}">${sheet.columns.map((column, index) => textCell(`${letters[index]!}${headerRow}`, column.header, HEADER_STYLE)).join("")}</row>`);
  const firstRow = isWords(sheet) ? headerRow : headerRow + 1;
  const headings = new Set(sheet.headings);
  const linked = new Map(sheet.links?.map((link) => [link.row, link.sheet]));
  sheet.rows.forEach((row, index) => {
    const number = index + firstRow;
    const bold = sheet.boldLastRow === true && index === sheet.rows.length - 1;
    const cells = sheet.columns.map((column, at) => {
      const reference = `${letters[at]!}${number}`;
      const value = row[at] ?? null;
      const target = at === 0 ? linked.get(index) : undefined;
      if (target !== undefined) links.push({ cell: reference, sheet: target });
      const special = headings.has(index) ? HEADING_STYLE : target !== undefined ? LINK_STYLE : null;
      return special !== null && typeof value === "string" && value !== "" ? textCell(reference, value, special) : cellXml(reference, value, column.kind, bold);
    });
    rows.push(`<row r="${number}"${headings.has(index) ? ' ht="30" customHeight="1"' : ""}>${cells.join("")}</row>`);
  });
  const frozen = isWords(sheet) || empty ? 0 : headerRow;
  const across = frozen === 0 ? 0 : (sheet.freeze ?? 0);
  const corner = `${columnLetters(across)}${frozen + 1}`;
  const pane = across > 0 ? "bottomRight" : "bottomLeft";
  // The header row stays put while the rest scrolls
  const view = frozen === 0 ? "" : `<pane${across > 0 ? ` xSplit="${across}"` : ""} ySplit="${frozen}" topLeftCell="${corner}" activePane="${pane}" state="frozen"/><selection pane="${pane}" activeCell="${corner}" sqref="${corner}"/>`;
  return (
    `${XML_START}<worksheet ${MAIN_NAMESPACE} xmlns:r="${OFFICE_RELATIONS}"><sheetPr>${sheet.tab ? `<tabColor rgb="${sheet.tab}"/>` : ""}<pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<sheetViews><sheetView${sheet.title === undefined ? "" : ' showGridLines="0"'}${first ? ' tabSelected="1"' : ""} workbookViewId="0">${view}</sheetView></sheetViews>` +
    '<sheetFormatPr defaultRowHeight="15"/>' +
    `<cols>${sheet.columns.map((column, index) => `<col min="${index + 1}" max="${index + 1}" width="${column.width}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData>${rows.join("")}</sheetData>` +
    (links.length > 0 ? `<hyperlinks>${links.map((link) => `<hyperlink ref="${link.cell}" location="${escapeXml(`${quoted(safeName(link.sheet))}!A1`)}"/>`).join("")}</hyperlinks>` : "") +
    // Prints on A4 across, as wide as the page
    '<pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/>' +
    `${isTable(sheet) ? '<tableParts count="1"><tablePart r:id="rId1"/></tableParts>' : ""}</worksheet>`
  );
}

function tableXml(sheet: XlsxSheet, id: number): string {
  const range = tableRange(sheet);
  return (
    `${XML_START}<table ${MAIN_NAMESPACE} id="${id}" name="Eebra${id}" displayName="Eebra${id}" ref="${range}" totalsRowShown="0"><autoFilter ref="${range}"/>` +
    `<tableColumns count="${sheet.columns.length}">${sheet.columns.map((column, index) => `<tableColumn id="${index + 1}" name="${escapeXml(column.header)}"/>`).join("")}</tableColumns>` +
    `<tableStyleInfo name="${TABLE_STYLE}" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>`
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
  return zip(xlsxFiles(sheets).map((file) => storedPart(file.name, file.text())));
}

// One sheet at a time, so the page stays alive and years of records don't all sit in memory at once
export async function writeSmallXlsx(sheets: readonly XlsxSheet[]): Promise<Uint8Array<ArrayBuffer>> {
  const parts: ZipPart[] = [];
  for (const file of xlsxFiles(sheets)) parts.push(await smallPart(file.name, file.text()));
  return zip(parts);
}

function xlsxFiles(sheets: readonly XlsxSheet[]): { name: string; text: () => string }[] {
  if (sheets.length === 0) throw new Error("A spreadsheet needs at least one sheet");
  const names = sheetNames(sheets.map((sheet) => sheet.name));
  const safeName = (name: string) => names[sheets.findIndex((sheet) => sheet.name === name)] ?? names[0]!;
  const tables = sheets.flatMap((sheet, index) => (isTable(sheet) ? [{ sheet, index }] : []));
  // Every printed page starts with the column headings
  const printed = tables.map(({ sheet, index }) => `<definedName name="_xlnm.Print_Titles" localSheetId="${index}">${escapeXml(`${quoted(names[index]!)}!$${headerRowOf(sheet)}:$${headerRowOf(sheet)}`)}</definedName>`);
  const relation = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${OFFICE_RELATIONS}/${type}" Target="${target}"/>`;
  return [
    {
      name: "[Content_Types].xml",
      text: () =>
        `${XML_START}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/xl/workbook.xml" ContentType="${CONTENT_TYPE}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${CONTENT_TYPE}.styles+xml"/>` +
        `${sheets.map((_sheet, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${CONTENT_TYPE}.worksheet+xml"/>`).join("")}${tables.map(({ index }) => `<Override PartName="/xl/tables/table${index + 1}.xml" ContentType="${CONTENT_TYPE}.table+xml"/>`).join("")}</Types>`,
    },
    { name: "_rels/.rels", text: () => `${XML_START}<Relationships xmlns="${PACKAGE_RELATIONS}">${relation("rId1", "officeDocument", "xl/workbook.xml")}</Relationships>` },
    {
      name: "xl/workbook.xml",
      text: () => `${XML_START}<workbook ${MAIN_NAMESPACE} xmlns:r="${OFFICE_RELATIONS}"><sheets>${names.map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets>${printed.length > 0 ? `<definedNames>${printed.join("")}</definedNames>` : ""}</workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      text: () => `${XML_START}<Relationships xmlns="${PACKAGE_RELATIONS}">${sheets.map((_sheet, index) => relation(`rId${index + 1}`, "worksheet", `worksheets/sheet${index + 1}.xml`)).join("")}${relation(`rId${sheets.length + 1}`, "styles", "styles.xml")}</Relationships>`,
    },
    { name: "xl/styles.xml", text: stylesXml },
    ...sheets.map((sheet, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, text: () => sheetXml(sheet, index === 0, safeName) })),
    ...tables.flatMap(({ sheet, index }) => [
      { name: `xl/worksheets/_rels/sheet${index + 1}.xml.rels`, text: () => `${XML_START}<Relationships xmlns="${PACKAGE_RELATIONS}">${relation("rId1", "table", `../tables/table${index + 1}.xml`)}</Relationships>` },
      { name: `xl/tables/table${index + 1}.xml`, text: () => tableXml(sheet, index + 1) },
    ]),
  ];
}
