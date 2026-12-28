import { RECORDS_IN_EEBRA, RECORDS_IN_PAYROLL, RECORDS_ON_PAPER, RECORDS_RULE } from "@eebra/core/seven-year-records";

// The rule itself, what the Eebra file holds, and what only the payroll provider or the owner has. Shown before an account
// is closed, and again while it waits to be deleted.
export function RecordsToKeep() {
  return (
    <div className="recordsToKeep">
      <blockquote>
        <p>"{RECORDS_RULE.quote}"</p>
        <footer>{RECORDS_RULE.act}</footer>
      </blockquote>
      <dl>
        <div>
          <dt>From Eebra</dt>
          <dd>{RECORDS_IN_EEBRA}. One Excel file for each store.</dd>
        </div>
        <div>
          <dt>From your payroll provider, such as Xero or MYOB</dt>
          <dd>
            Eebra doesn't do payroll, so it never has these:
            <ul>
              {RECORDS_IN_PAYROLL.map((one) => (
                <li key={one}>{one}</li>
              ))}
            </ul>
          </dd>
        </div>
        <div>
          <dt>From your own files</dt>
          <dd>
            <ul>
              {RECORDS_ON_PAPER.map((one) => (
                <li key={one}>{one}</li>
              ))}
            </ul>
          </dd>
        </div>
      </dl>
      <p className="recordsToKeepLinks">
        <a href={RECORDS_RULE.guideUrl} target="_blank" rel="noreferrer">
          Fair Work's guide to records
        </a>
        <a href={RECORDS_RULE.regulationsUrl} target="_blank" rel="noreferrer">
          The full list in the regulations
        </a>
      </p>
    </div>
  );
}
