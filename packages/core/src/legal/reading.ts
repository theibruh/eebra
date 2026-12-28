// Turns the legal words into pieces a page can draw. Only what those words use: headings, paragraphs, lists, tables,
// **bold**, the support email and [blanks].

export type LegalInline = { kind: "text" | "bold" | "email" | "blank"; words: string };

export type LegalBlock =
  | { kind: "heading"; id: string; words: string }
  | { kind: "paragraph"; parts: LegalInline[] }
  | { kind: "list"; items: LegalInline[][] }
  | { kind: "table"; head: string[]; rows: LegalInline[][][] };

export interface LegalDocument {
  title: string;
  blocks: LegalBlock[];
  // Something is still in [brackets], so it isn't finished
  hasBlanks: boolean;
}

function inline(words: string): LegalInline[] {
  return words
    .split(/(\*\*.+?\*\*|\[[^\]]+\]|[\w.+-]+@[\w-]+\.[\w.]*\w)/)
    .filter((part) => part !== "")
    .map((part) => {
      if (part.startsWith("**")) return { kind: "bold", words: part.slice(2, -2) };
      if (part.startsWith("[")) return { kind: "blank", words: part };
      if (part.includes("@")) return { kind: "email", words: part };
      return { kind: "text", words: part };
    });
}

const cells = (line: string) => line.slice(1, -1).split("|").map((cell) => cell.trim());

export function readLegal(source: string): LegalDocument {
  const blocks: LegalBlock[] = [];
  let title = "";
  for (const chunk of source.trim().split(/\n\s*\n/)) {
    const lines = chunk.split("\n");
    if (lines[0]!.startsWith("# ")) {
      title = lines[0]!.slice(2);
    } else if (lines[0]!.startsWith("## ")) {
      const words = lines[0]!.slice(3);
      blocks.push({ kind: "heading", id: words.toLowerCase().replace(/[^a-z0-9]+/g, "-"), words });
    } else if (lines[0]!.startsWith("|")) {
      const [head, , ...rows] = lines;
      blocks.push({ kind: "table", head: cells(head!), rows: rows.map((row) => cells(row).map(inline)) });
    } else if (lines[0]!.startsWith("- ")) {
      blocks.push({ kind: "list", items: lines.map((line) => inline(line.slice(2))) });
    } else {
      blocks.push({ kind: "paragraph", parts: inline(lines.join(" ")) });
    }
  }
  return { title, blocks, hasBlanks: /\[[^\]]+\]/.test(source) };
}
