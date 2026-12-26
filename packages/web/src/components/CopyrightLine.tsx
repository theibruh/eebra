// Whose work Eebra is, at the foot of the sign in and Help pages. The build writes licences.txt (vite.config.ts).
export function CopyrightLine() {
  return (
    <p className="copyrightLine">
      © 2026 Eebra. All rights reserved. <a href="/licences.txt">Open source licences</a>
    </p>
  );
}
