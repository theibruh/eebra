import { REQUEST_KIND_LABELS, type RequestStatus } from "@eebra/core/staff-requests";
import type { RequestView } from "../api-client";
import { dayRangeLabel, stampLabel } from "../dates";
import "./request-parts.css";

const STATUS_WORDS: Record<RequestStatus, string> = {
  pending: "Waiting for an answer",
  approved: "Approved",
  rejected: "Not approved",
  cancelled: "Cancelled",
};

const STATUS_CLASS: Record<RequestStatus, string> = {
  pending: "statusPill-invited",
  approved: "statusPill-active",
  rejected: "statusPill-missing",
  cancelled: "statusPill-closed",
};

export function RequestStatusPill({ status }: { status: RequestStatus }) {
  return <span className={`statusPill ${STATUS_CLASS[status]}`}>{STATUS_WORDS[status]}</span>;
}

function daysWord(days: number): string {
  return days === 1 ? "1 day" : `${days} days`;
}

// The kind, the days, the note and everything that was decided about a request, shared by the
// staff page and the manager inbox. `heading` is who it is for on the manager's list.
export function RequestDetails({ request, heading }: { request: RequestView; heading?: string }) {
  return (
    <div className="requestDetails">
      <div className="requestTop">
        <div className="requestTitleBlock">
          {heading && <div className="requestWho">{heading}</div>}
          <div className="requestTitle">{REQUEST_KIND_LABELS[request.kind]}</div>
          <div className="requestDays">{dayRangeLabel(request.startDate, request.endDate)}</div>
        </div>
        <RequestStatusPill status={request.status} />
      </div>

      {request.note && <p className="requestNote">{request.note}</p>}

      <div className="requestFacts">
        {request.shortNotice && request.status === "pending" && (
          <span className="requestTag requestTagWarn">
            Short notice: {daysWord(request.daysGiven)} given, {daysWord(request.daysRequired)} needed
          </span>
        )}
        {request.createdByManager && <span className="requestTag">Entered by {request.createdByEmail}</span>}
      </div>

      {request.override && (
        <div className="requestOverride">
          <strong>Approved as an exception.</strong> {request.override.byEmail} approved it on{" "}
          {stampLabel(request.override.at)} with only {daysWord(request.override.daysGiven)} notice (the store needs{" "}
          {daysWord(request.override.daysRequired)}). Reason: {request.override.reason}
        </div>
      )}

      {request.status === "rejected" && (
        <p className="requestDecision">
          Not approved{request.decidedByEmail ? ` by ${request.decidedByEmail}` : ""}
          {request.decidedAt ? ` on ${stampLabel(request.decidedAt)}` : ""}.{request.decisionNote ? ` ${request.decisionNote}` : ""}
        </p>
      )}
      {request.status === "approved" && !request.override && request.decidedByEmail && (
        <p className="requestDecision">
          Approved by {request.decidedByEmail}
          {request.decidedAt ? ` on ${stampLabel(request.decidedAt)}` : ""}.{request.decisionNote ? ` ${request.decisionNote}` : ""}
        </p>
      )}
      {request.status === "cancelled" && (
        <p className="requestDecision">
          Cancelled{request.cancelledByEmail ? ` by ${request.cancelledByEmail}` : ""}
          {request.cancelledAt ? ` on ${stampLabel(request.cancelledAt)}` : ""}.{request.decisionNote ? ` ${request.decisionNote}` : ""}
        </p>
      )}
    </div>
  );
}
