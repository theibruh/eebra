import type { ReactNode } from "react";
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
          <Wordmark sizePx={72} tone="onTeal" />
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