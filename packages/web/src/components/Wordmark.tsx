interface WordmarkProps {
  sizePx: number;
  tone: "onLight" | "onTeal";
}

export function Wordmark({ sizePx, tone }: WordmarkProps) {
  return (
    <span className={`wordmark wordmark-${tone}`} style={{ fontSize: sizePx }} role="img" aria-label="eebra">
      <span className="wordmark-text">eebra</span>
      <span className="wordmark-dot">.</span>
    </span>
  );
}