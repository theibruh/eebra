import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { CopyrightLine } from "./CopyrightLine";
import { Wordmark } from "./Wordmark";

interface AuthShellProps {
  heading: string;
  blurb: string;
  children: ReactNode;
}

export function AuthShell({ heading, blurb, children }: AuthShellProps) {
  return (
    <div className="authFrame">
      <section className="authBrandPanel">
        <div className="authBrandStack">
          <Link to="/" aria-label="eebra home">
            <Wordmark sizePx={72} tone="onTeal" />
          </Link>
          <p className="authTagline">Rosters, sorted!</p>
          <p className="authFullName">Effortless Employee-Based Rostering &amp; Allocation</p>
        </div>
      </section>
      <main className="authFormSide">
        <div className="authFormBox">
          <h1 className="authHeading">{heading}</h1>
          <p className="authBlurb">{blurb}</p>
          {children}
          <CopyrightLine />
        </div>
      </main>
    </div>
  );
}