import type { LegalBlock, LegalInline } from "@eebra/core/legal/reading";

// Draws the legal words. In a pop-up the headings sit one level lower, under the pop-up's own.
function Inline({ parts }: { parts: LegalInline[] }) {
  return parts.map((part, index) => {
    if (part.kind === "bold") return <strong key={index}>{part.words}</strong>;
    if (part.kind === "blank") return <mark key={index}>{part.words}</mark>;
    if (part.kind === "email")
      return (
        <a key={index} href={`mailto:${part.words}`}>
          {part.words}
        </a>
      );
    return <span key={index}>{part.words}</span>;
  });
}

export function LegalWords({ blocks, inPopup = false }: { blocks: LegalBlock[]; inPopup?: boolean }) {
  const Heading = inPopup ? "h3" : "h2";
  return (
    <div className="legalWords">
      {blocks.map((block, index) => {
        if (block.kind === "heading")
          return (
            <Heading key={index} id={inPopup ? undefined : block.id} tabIndex={inPopup ? undefined : -1}>
              {block.words}
            </Heading>
          );
        if (block.kind === "paragraph")
          return (
            <p key={index}>
              <Inline parts={block.parts} />
            </p>
          );
        if (block.kind === "list")
          return (
            <ul key={index}>
              {block.items.map((item, at) => (
                <li key={at}>
                  <Inline parts={item} />
                </li>
              ))}
            </ul>
          );
        return (
          <table key={index}>
            <thead>
              <tr>
                {block.head.map((name) => (
                  <th key={name} scope="col">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, at) => (
                <tr key={at}>
                  {row.map((cell, column) => (
                    <td key={column} data-label={block.head[column]}>
                      <Inline parts={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </div>
  );
}
