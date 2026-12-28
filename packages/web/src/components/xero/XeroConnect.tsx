import { useState } from "react";
import { chooseXeroBusiness, disconnectXero, letManagersSend, startXeroConnect, type XeroConnectionView } from "../../api-client";

// The connection itself: connecting, picking a business, letting managers send, and disconnecting. The owner's.

interface XeroConnectProps {
  storeId: string;
  storeName: string;
  view: XeroConnectionView;
  onChange: (view: XeroConnectionView) => void;
}

function useAction() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setProblem("");
    try {
      await work();
    } catch (caught) {
      setProblem(caught instanceof Error ? caught.message : "Something went wrong.");
    }
    setBusy(false);
  }
  const problemLine = problem && (
    <p className="bannerProblem" role="alert">
      {problem}
    </p>
  );
  return { busy, run, problemLine };
}

export function XeroConnect({ storeId, storeName, view, onChange }: XeroConnectProps) {
  const { busy, run, problemLine } = useAction();
  const [picked, setPicked] = useState("");
  const again = view.status === "reconnect";
  const connect = () =>
    run(async () => {
      const { url } = await startXeroConnect(storeId);
      window.location.assign(url);
      // Stays pressed while the browser leaves for Xero
      await new Promise((resolve) => setTimeout(resolve, 5000));
    });

  if (!view.isOwner) {
    return (
      <section className="readCard">
        <h2 className="cardTitle">{again ? "Xero needs signing in to again" : "Xero isn't connected"}</h2>
        <p>Only the owner can connect {storeName} to Xero. Ask them to open this page.</p>
      </section>
    );
  }
  if (view.status === "choosing") {
    return (
      <section className="readCard">
        <h2 className="cardTitle">Which Xero business pays {storeName}?</h2>
        <fieldset className="xeroChoices" disabled={busy}>
          <legend className="visuallyHidden">Xero business</legend>
          {view.choices!.map((choice) => (
            <label key={choice.tenantId}>
              <input type="radio" name="xeroBusiness" checked={picked === choice.tenantId} onChange={() => setPicked(choice.tenantId)} />
              {choice.name}
            </label>
          ))}
        </fieldset>
        {problemLine}
        <div className="storeFormActions">
          <button type="button" className="primaryButton" disabled={busy || !picked} onClick={() => void run(async () => onChange(await chooseXeroBusiness(storeId, picked)))}>
            {busy ? "Saving" : "Use this business"}
          </button>
          <button type="button" className="secondaryButton" disabled={busy} onClick={() => void run(async () => onChange(await disconnectXero(storeId)))}>
            Cancel
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="readCard xeroIntro">
      <h2 className="cardTitle">{again ? "Connect Xero again" : "Send worked hours to Xero"}</h2>
      {again ? (
        <p>Xero stopped letting Eebra in to {view.businessName}. Sign in again and carry on where you were. Your matched names and what was sent are still here.</p>
      ) : (
        <>
          <p>No more typing timesheets. Eebra sends each person's approved hours for {storeName} to Xero as a draft, split by kind of pay.</p>
          <ul>
            <li>You sign in on Xero's own page. Eebra never sees your password</li>
            <li>Eebra reads names, pay items and pay calendars, and writes draft timesheets. It never keeps tax file numbers, bank details or addresses</li>
            <li>Nobody is paid until you approve the timesheets in Xero</li>
          </ul>
        </>
      )}
      {view.endInXero && <p className="bannerNotice">Disconnected here. Eebra's sign in had already ended, so look in Xero under Settings, then Connected apps. If Eebra is still there, disconnect it.</p>}
      {view.hasRoom === false && <p className="bannerNotice">Eebra can't connect another Xero business right now. Contact Eebra support and we'll make room.</p>}
      {problemLine}
      <div className="storeFormActions">
        <button type="button" className="primaryButton" disabled={busy || view.hasRoom === false} onClick={() => void connect()}>
          {busy ? "Opening Xero" : again ? "Connect Xero again" : "Connect Xero"}
        </button>
        {again && <XeroDisconnect storeId={storeId} view={view} onChange={onChange} />}
      </div>
    </section>
  );
}

function XeroDisconnect({ storeId, view, onChange }: Omit<XeroConnectProps, "storeName">) {
  const { busy, run, problemLine } = useAction();
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className="secondaryButton" onClick={() => setAsking(true)}>
        Disconnect Xero
      </button>
    );
  }
  return (
    <div className="xeroConfirm" role="group" aria-label="Disconnect Xero">
      <p>Disconnect {view.businessName}? Timesheets already in Xero stay there, and your matched names are kept.</p>
      {problemLine}
      <div className="storeFormActions">
        <button type="button" className="dangerButton" disabled={busy} onClick={() => void run(async () => onChange(await disconnectXero(storeId)))}>
          {busy ? "Disconnecting" : "Yes, disconnect"}
        </button>
        <button type="button" className="secondaryButton" disabled={busy} onClick={() => setAsking(false)}>
          Keep
        </button>
      </div>
    </div>
  );
}

// Under the page's main work, since it is touched once a year
export function XeroSettings({ storeId, view, onChange, onReadAgain, reading }: Omit<XeroConnectProps, "storeName"> & { onReadAgain: () => void; reading: boolean }) {
  const { busy, run, problemLine } = useAction();
  return (
    <details className="howBlock xeroSettings">
      <summary>Xero settings</summary>
      <p>
        Connected to {view.businessName}
        {view.connectedByEmail && ` by ${view.connectedByEmail}`}.
      </p>
      {view.isOwner && (
        <label className="xeroTick">
          <input type="checkbox" checked={view.managersMaySend === true} disabled={busy} onChange={(event) => void run(async () => onChange(await letManagersSend(storeId, event.target.checked)))} />
          Managers may send
        </label>
      )}
      {problemLine}
      <div className="storeFormActions">
        <button type="button" className="secondaryButton" disabled={reading} onClick={onReadAgain}>
          {reading ? "Reading from Xero" : "Read names from Xero again"}
        </button>
        {view.isOwner && <XeroDisconnect storeId={storeId} view={view} onChange={onChange} />}
      </div>
      <p className="xeroQuiet">Read them again after you add someone, a pay item or a pay calendar in Xero.</p>
    </details>
  );
}
