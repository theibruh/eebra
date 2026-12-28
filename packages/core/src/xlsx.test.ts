import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { columnLetters, crc32, excelDay, writeSmallXlsx, writeXlsx, type XlsxCell, type XlsxColumnKind } from "./xlsx.ts";

// Reads a zip back through its list at the end, checking each file's check number on the way
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  const files = new Map<string, string>();
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left -= 1) {
    assert.equal(view.getUint32(at, true), 0x02014b50);
    const size = view.getUint32(at + 20, true);
    const method = view.getUint16(at + 10, true);
    const nameLength = view.getUint16(at + 28, true);
    const start = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    assert.equal(view.getUint32(start, true), 0x04034b50);
    const kept = bytes.subarray(start + 30 + nameLength, start + 30 + nameLength + size);
    const data = method === 8 ? new Uint8Array(inflateRawSync(kept)) : kept;
    assert.equal(data.length, view.getUint32(at + 24, true));
    assert.equal(crc32(data), view.getUint32(at + 16, true));
    files.set(name, new TextDecoder("utf-8", { fatal: true }).decode(data));
    at += 46 + nameLength;
  }
  assert.equal(at, end);
  return files;
}

function sheetOf(values: XlsxCell[], kind: XlsxColumnKind = "text"): string {
  return unzip(writeXlsx([{ name: "One", columns: [{ header: "Head", kind, width: 12 }], rows: values.map((value) => [value]) }])).get("xl/worksheets/sheet1.xml")!;
}

test("the zip check number matches the published one", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("column letters go past Z", () => {
  assert.deepEqual([0, 25, 26, 51, 52, 701, 702].map(columnLetters), ["A", "Z", "AA", "AZ", "BA", "ZZ", "AAA"]);
});

test("dates become Excel's day numbers, and only real dates do", () => {
  assert.equal(excelDay("1900-03-01"), 61);
  assert.equal(excelDay("2024-02-29"), 45351);
  assert.equal(excelDay("2027-02-30"), null);
  assert.equal(excelDay("today"), null);
  assert.match(sheetOf(["2024-02-29"], "date"), /<v>45351<\/v>/);
  assert.match(sheetOf(["not a date"], "date"), /not a date/);
});

test("the file holds every part Excel needs, widths, a frozen header and one entry per sheet", () => {
  const files = unzip(
    writeXlsx([
      { name: "Costs", columns: [{ header: "Person", kind: "text", width: 26 }, { header: "Cost", kind: "money", width: 14 }], rows: [["Sam", 10.5], ["Total", 10.5]], boldLastRow: true },
      { name: "costs", columns: [{ header: "About", kind: "note", width: 60 }], rows: [] },
    ]),
  );
  assert.deepEqual([...files.keys()], [
    "[Content_Types].xml",
    "_rels/.rels",
    "xl/workbook.xml",
    "xl/_rels/workbook.xml.rels",
    "xl/styles.xml",
    "xl/worksheets/sheet1.xml",
    "xl/worksheets/sheet2.xml",
  ]);
  const sheet = files.get("xl/worksheets/sheet1.xml")!;
  assert.match(sheet, /<col min="1" max="1" width="26" customWidth="1"\/>/);
  assert.match(sheet, /ySplit="1"[^>]*state="frozen"/);
  // The total is the bold version of the same style
  const styles = [...sheet.matchAll(/<c r="B[23]" s="(\d+)"/g)].map((match) => Number(match[1]));
  assert.equal(styles[1], styles[0]! + 1);
  // Two names that differ only by capitals would clash in Excel
  assert.match(files.get("xl/workbook.xml")!, /name="Costs".*name="costs \(2\)"/);
});

test("text that looks like a formula stays text, marked so", () => {
  for (const value of ['=HYPERLINK("http://x","y")', "+1", "-1", "@SUM(1)", "\t=1"]) {
    const sheet = sheetOf([value]);
    assert.doesNotMatch(sheet, /<f>/);
    assert.match(sheet, /<c r="A2" s="12" t="inlineStr">/, value);
  }
  assert.match(sheetOf(["Sam"]), /<c r="A2" s="0" t="inlineStr">/);
  // A negative number is a number, not text
  assert.match(sheetOf([-1.5], "money"), /<c r="A2" s="6"><v>-1.5<\/v>/);
});

test("names with symbols, accents and emoji survive, and characters XML can't hold are dropped", () => {
  assert.match(sheetOf([`Zoë <b> & "O'Brien" 😀`]), /Zoë &lt;b&gt; &amp; &quot;O'Brien&quot; 😀/);
  assert.match(sheetOf(["a\u0000b\u0008c\uFFFFd\uD800e\uDC00f"]), />abcdef</);
  assert.match(sheetOf(["_x0041_"]), />_x005F_x0041_</);
  assert.match(sheetOf([" spaced "]), /xml:space="preserve"> spaced </);
  assert.match(sheetOf(["one\r\ntwo\rthree"]), />one\ntwo\nthree</);
});

test("text past Excel's limit is cut, without leaving half an emoji", () => {
  const text = sheetOf([`${"a".repeat(32766)}😀`]).match(/preserve">(a+)<\/t>/)!;
  assert.equal(text[1]!.length, 32766);
});

test("blanks and numbers a spreadsheet can't hold are left empty", () => {
  assert.doesNotMatch(sheetOf([null, "", Number.NaN, Number.POSITIVE_INFINITY], "money"), /<c r="A[2-9]"/);
});

test("percents are fractions with no stray digits", () => {
  assert.deepEqual([...sheetOf([125, 112.5, 187.5, 110.3], "percent").matchAll(/<v>([^<]+)</g)].map((match) => match[1]), ["1.25", "1.125", "1.875", "1.103"]);
});

test("sheet names Excel would refuse are made safe", () => {
  const names = ["A/B: [x]*?\\", "'quoted'", "", "x".repeat(40), "x".repeat(40)];
  const workbook = unzip(writeXlsx(names.map((name) => ({ name, columns: [{ header: "H", kind: "text" as const, width: 5 }], rows: [] })))).get("xl/workbook.xml")!;
  const saved = [...workbook.matchAll(/<sheet name="([^"]*)"/g)].map((match) => match[1]!);
  assert.deepEqual(saved, ["A B   x", "quoted", "Sheet3", "x".repeat(31), `${"x".repeat(27)} (2)`]);
  assert.throws(() => writeXlsx([]));
});

test("the same report gives the same bytes", () => {
  const make = () => writeXlsx([{ name: "One", columns: [{ header: "H", kind: "text", width: 5 }], rows: [["a"]] }]);
  assert.deepEqual(make(), make());
});

test("a titled sheet is a table under its title, with its total outside it and links that work", () => {
  const column = { header: "Name & co", kind: "text" as const, width: 9 };
  const files = unzip(
    writeXlsx([
      { name: "Home", title: "Home", columns: [column], headings: [0], links: [{ row: 1, sheet: "Bo's list" }], rows: [["Contents"], ["Bo's list"]] },
      { name: "Bo's list", title: "List", subtitle: "All", backTo: "Home", freeze: 1, columns: [column, { ...column, header: "Two" }], rows: [["a", "b"], ["c", "d"], ["Total", "2"]], boldLastRow: true },
      { name: "None", title: "None", emptyWords: "Nothing yet", columns: [column], rows: [] },
    ]),
  );
  assert.match(files.get("xl/worksheets/sheet1.xml")!, /<hyperlink ref="A5" location="'Bo''s list'!A1"\/>/);
  const list = files.get("xl/worksheets/sheet2.xml")!;
  assert.match(list, /location="'Home'!A1"/);
  assert.match(list, /xSplit="1" ySplit="4" topLeftCell="B5"/);
  assert.match(files.get("xl/tables/table2.xml")!, /ref="A4:B6".*name="Name &amp; co"/);
  assert.match(files.get("xl/workbook.xml")!, /localSheetId="1">'Bo''s list'!\$4:\$4</);
  assert.match(files.get("xl/worksheets/sheet3.xml")!, /Nothing yet/);
  // Only the sheet with rows is a table
  assert.deepEqual([...files.keys()].filter((name) => name.includes("tables")), ["xl/tables/table2.xml"]);
});

test("the compressed file holds exactly the same as the plain one, and is much smaller", async () => {
  const sheets = [{ name: "Costs", columns: [{ header: "Person", kind: "text", width: 26 } as const], rows: Array.from({ length: 2000 }, (_unused, index) => [`Zoë ${index % 7}`]) }];
  const small = await writeSmallXlsx(sheets);
  assert.deepEqual(unzip(small), unzip(writeXlsx(sheets)));
  assert.ok(small.length * 5 < writeXlsx(sheets).length);
});

test("a browser that can't compress still gets a whole file", async () => {
  const kept = globalThis.CompressionStream;
  try {
    Object.assign(globalThis, { CompressionStream: undefined });
    const sheets = [{ name: "One", columns: [{ header: "Head", kind: "text", width: 12 } as const], rows: [["Sam"]] }];
    assert.deepEqual(await writeSmallXlsx(sheets), writeXlsx(sheets));
  } finally {
    Object.assign(globalThis, { CompressionStream: kept });
  }
});
