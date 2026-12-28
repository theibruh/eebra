import { useState } from "react";
import { CallLink } from "./CallLink";
import { StaffSignInCell } from "./StaffSignIn";
import { EMPLOYMENT_TYPE_LABELS } from "../employment-labels";
import { CertificateLines } from "./CertificateFields";
import { StaffPinCell } from "./StaffPinBox";
import { BackLink, DetailLine, OpenedHeading, TapList } from "./TapList";
import type { PinInfo, StaffView } from "../api-client";

// The Staff page on phones (option B, agreed 20 Dec 2026): a short list of people. Opening one, here or from the
// desktop table, shows their own page with Sign in, Kiosk PIN and Details boxes.

const PILL_LABELS = { none: "No sign in", invited: "Invited", active: "Active" } as const;

// "Casual · Crew member", or just the type
function summaryLine(row: StaffView): string {
  const typeLabel = row.employmentType ? EMPLOYMENT_TYPE_LABELS[row.employmentType] : "Type not set";
  return row.positionTitle ? `${typeLabel} · ${row.positionTitle}` : typeLabel;
}

interface StaffPhoneListProps {
  rows: StaffView[];
  onOpen: (row: StaffView) => void;
}

export function StaffPhoneList({ rows, onOpen }: StaffPhoneListProps) {
  return (
    <div className="staffPhoneOnly staffPhoneList">
      <TapList
        rows={rows.map((row) => ({
          key: row.staffId,
          title: row.fullName,
          summary: summaryLine(row),
          aside: <span className={`statusPill statusPill-${row.access.status}`}>{PILL_LABELS[row.access.status]}</span>,
          onOpen: () => onOpen(row),
        }))}
      />
    </div>
  );
}

interface StaffPersonProps {
  storeId: string;
  row: StaffView;
  pinInfo: PinInfo | null;
  onPinChange: (staffId: string, info: PinInfo | null) => void;
  age: number;
  levelText: string | null;
  // The areas they work in, empty when they can work anywhere
  areaNames: string;
  // The part timer's agreed (or guaranteed) shifts line, null for anyone else
  agreedText: string | null;
  agreedLabel: string;
  deleting: boolean;
  onBack: () => void;
  onEdit: (row: StaffView) => void;
  onOpenStanding: () => void;
  onDelete: (row: StaffView) => void;
  onInvite: (row: StaffView) => void;
  onResent: (saved: StaffView) => void;
  onRemoved: (row: StaffView) => void;
  onProblem: (message: string) => void;
}

function Muted({ words }: { words: string }) {
  return <span className="storeMutedCell">{words}</span>;
}

export function StaffPerson(props: StaffPersonProps) {
  const { storeId, row, age, levelText, agreedText, deleting } = props;
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  return (
    <div className="staffPerson">
      <BackLink words="All staff" onBack={props.onBack} />
      <div className="staffPersonHead">
        <OpenedHeading className="staffPersonName">{row.fullName}</OpenedHeading>
        <button type="button" className="primaryButton" onClick={() => props.onEdit(row)}>
          Edit details
        </button>
      </div>

      <div className="staffPersonCards">
        <div className="staffPersonSide">
          <section className="readCard staffPersonCard">
            <h3 className="cardTitle">Sign in</h3>
            <StaffSignInCell
              storeId={storeId}
              row={row}
              onInvite={props.onInvite}
              onResent={props.onResent}
              onRemoved={props.onRemoved}
              onProblem={props.onProblem}
            />
          </section>

          <section className="readCard staffPersonCard">
            <h3 className="cardTitle">Kiosk PIN</h3>
            <StaffPinCell
              storeId={storeId}
              staffId={row.staffId}
              fullName={row.fullName}
              info={props.pinInfo}
              onChange={props.onPinChange}
            />
          </section>
        </div>

        <section className="readCard staffPersonCard">
          <h3 className="cardTitle">Details</h3>
          <DetailLine label="Type">{row.employmentType ? EMPLOYMENT_TYPE_LABELS[row.employmentType] : <Muted words="Not set" />}</DetailLine>
          {agreedText && (
            <DetailLine label={props.agreedLabel}>
              <button type="button" className="linkButton staffAgreedLink" onClick={props.onOpenStanding}>
                {agreedText.replace(/^Guaranteed /, "")}
              </button>
            </DetailLine>
          )}
          <DetailLine label="Position">{row.positionTitle ?? <Muted words="Not set" />}</DetailLine>
          {props.areaNames !== "" && <DetailLine label="Areas">{props.areaNames}</DetailLine>}
          {row.certificates.length > 0 && (
            <DetailLine label="Certificates">
              <CertificateLines certificates={row.certificates} />
            </DetailLine>
          )}
          <DetailLine label="Level">{levelText ?? <Muted words="Not set" />}</DetailLine>
          <DetailLine label="Age">{age}</DetailLine>
          <DetailLine label="Max hours">{row.maxWeeklyHours ?? <Muted words="No cap" />}</DetailLine>
          <DetailLine label="Email">{row.contactEmail ?? <Muted words="Not set" />}</DetailLine>
          <DetailLine label="Phone">{row.contactPhone ? <CallLink phone={row.contactPhone} name={row.fullName} /> : <Muted words="Not set" />}</DetailLine>
        </section>
      </div>

      {confirmingDelete ? (
        <div className="storeRowActions staffPersonActions">
          <span className="staffSignInConfirm">
            Delete {row.fullName}? Their phone, email, PIN and sign in here go from the Staff list. Their name, birthday, job details and past hours stay in the owner's Records, since employers must keep employee records for 7 years.
          </span>
          <button type="button" className="dangerButtonFilled" disabled={deleting} onClick={() => props.onDelete(row)}>
            {deleting ? "Deleting" : "Yes, delete"}
          </button>
          <button type="button" className="secondaryButton" disabled={deleting} onClick={() => setConfirmingDelete(false)}>
            Keep
          </button>
        </div>
      ) : (
        <div className="storeRowActions staffPersonActions">
          <button type="button" className="dangerButton" onClick={() => setConfirmingDelete(true)}>
            Delete {row.fullName}
          </button>
        </div>
      )}
    </div>
  );
}
