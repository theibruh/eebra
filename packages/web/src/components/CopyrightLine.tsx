import { Link } from "react-router-dom";

// The foot of every page but the wall tablet, where a stray tap must never leave the clock in screen. The build writes
// licences.txt (vite.config.ts).
export function CopyrightLine() {
  return (
    <footer className="copyrightLine">
      <p>© 2026 Eebra. All rights reserved.</p>
      <nav aria-label="About Eebra">
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
        <Link to="/help">Help</Link>
        <a href="/licences.txt">Open source licences</a>
      </nav>
    </footer>
  );
}
