import { useEffect, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AppFrame } from "../components/AppFrame";
import { FirstTimeTip } from "../components/FirstTimeTip";
import { KioskDevices } from "../components/KioskDevices";
import { KioskTurnOn } from "../components/KioskTurnOn";
import { OwnerContact } from "../components/OwnerContact";
import { StorePicker } from "../components/StorePicker";
import { fetchPins, fetchStaff } from "../api-client";
import { usePageTip } from "../hooks/use-first-tip";
import { useOwnerStores } from "../hooks/use-owner-stores";
import { useKioskHeadTags } from "../kiosk/kiosk-hooks";
import "./stores-page.css";
import "./kiosks-page.css";

type PinCount = { phase: "loading" } | { phase: "failed" } | { phase: "ready"; total: number; without: string[] };

// Names in full up to three, then a count
function namesWords(names: string[]): string {
  if (names.length > 3) return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function PinStep({ storeId }: { storeId: string }) {
  const [count, setCount] = useState<PinCount>({ phase: "loading" });
  useEffect(() => {
    let abandoned = false;
    setCount({ phase: "loading" });
    Promise.all([fetchStaff(storeId), fetchPins(storeId)])
      .then(([staff, pins]) => {
        if (abandoned) return;
        const having = new Set(pins.map((pin) => pin.staffId));
        setCount({ phase: "ready", total: staff.length, without: staff.filter((person) => !having.has(person.staffId)).map((person) => person.fullName) });
      })
      .catch(() => {
        if (!abandoned) setCount({ phase: "failed" });
      });
    return () => {
      abandoned = true;
    };
  }, [storeId]);

  const done = count.phase === "ready" && count.total > 0 && count.without.length === 0;
  return (
    <Step number={1} title="Give everyone a PIN" done={done}>
      {count.phase === "loading" && <p className="kioskPlain">Counting PINs</p>}
      {count.phase === "failed" && <p className="kioskPlain">Couldn't count the PINs just now. Open the Staff page to check them.</p>}
      {count.phase === "ready" && count.total === 0 && <p className="kioskPlain">This store has no staff yet. Add them first, then give each one a PIN.</p>}
      {count.phase === "ready" && count.total > 0 && (
        <>
          <p className="kioskPlain">
            <strong>
              {count.total - count.without.length} of {count.total}
            </strong>{" "}
            {count.total === 1 ? "person has" : "people have"} a PIN. Only people with a PIN show on the tablet.
          </p>
          {count.without.length > 0 && <p className="kioskPlain kioskQuiet">Still to do: {namesWords(count.without)}</p>}
        </>
      )}
      <Link className="secondaryButton" to={`/staff?store=${encodeURIComponent(storeId)}`}>
        {count.phase === "ready" && count.total === 0 ? "Add staff" : "Set PINs on the Staff page"}
      </Link>
    </Step>
  );
}

function Step({ number, title, done, children }: { number: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <li className="kioskStep">
      <span className={done ? "kioskStepMark kioskStepMark-done" : "kioskStepMark"} aria-hidden="true">
        {done ? "✓" : number}
      </span>
      <div className="kioskStepBody">
        <h2 className="cardTitle">{title}</h2>
        {children}
      </div>
    </li>
  );
}

// Setting up and looking after the wall tablets staff clock in on
export function KiosksPage() {
  const { phase, failure, profile, isOwner, canManage, stores, selectedStoreId, pickStore, retry } = useOwnerStores();
  const [searchParams, setSearchParams] = useSearchParams();
  // So "Add to Home Screen" from here opens the kiosk full screen
  useKioskHeadTags();

  // A link such as /kiosks?store=ID opens on that store once
  useEffect(() => {
    if (phase !== "ready") return;
    const linkStoreId = searchParams.get("store");
    if (!linkStoreId) return;
    if (stores.some((option) => option.storeId === linkStoreId)) pickStore(linkStoreId);
    setSearchParams({}, { replace: true });
  }, [phase, stores, searchParams, pickStore, setSearchParams]);

  const store = stores.find((option) => option.storeId === selectedStoreId);
  const ready = phase === "ready" && canManage;
  const tip = usePageTip(ready ? profile : null, [{ id: "kioskOnTablet", when: store !== undefined }]);

  return (
    <AppFrame activeLabel="Kiosk" title="Kiosk" subtitle={ready && store ? `Clock in tablets at ${store.name}` : ""} profile={profile}>
      {phase === "loading" && <p>Loading your stores</p>}

      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your stores</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}

      {phase === "ready" && !canManage && (
        <section className="readCard">
          <h2 className="cardTitle">Not available</h2>
          <p>Only owners and managers can set up a kiosk.</p>
        </section>
      )}

      {ready && !store && (
        <section className="readCard">
          <h2 className="cardTitle">No stores yet</h2>
          <p>
            {isOwner ? (
              <>
                Add a store first. <Link to="/stores">Go to stores</Link>
              </>
            ) : (
              <OwnerContact ownerEmail={profile?.ownerEmail} task="to add you to a store" />
            )}
          </p>
        </section>
      )}

      {ready && store && (
        <>
          {tip.tipId === "kioskOnTablet" && (
            <FirstTimeTip again={tip.again} onDismiss={tip.dismiss}>Open this page on the tablet itself. Step 2 turns whatever you're holding into the kiosk</FirstTimeTip>
          )}
          {stores.length > 1 && <StorePicker fieldId="kioskStoreSelect" stores={stores} value={selectedStoreId} onChange={pickStore} />}
          {/* A new key per store, so a half typed name never carries over to another store */}
          <ol className="kioskSteps" key={store.storeId}>
            <PinStep storeId={store.storeId} />
            <Step number={2} title="Turn this tablet into a kiosk">
              <KioskTurnOn store={store} isOwner={isOwner} ownerEmail={profile?.ownerEmail ?? null} />
            </Step>
            <Step number={3} title="Lock it and mount it">
              <p className="kioskPlain">Use a lockable wall or bench mount with the charger always in, then stop people leaving the screen:</p>
              <ul className="kioskHow">
                <li>
                  <strong>iPad:</strong> Settings, Accessibility, Guided Access. Turn it on, set a passcode, open the kiosk, triple click the top or home button and tap Start.
                </li>
                <li>
                  <strong>Android:</strong> search Settings for App pinning. Turn it on with "ask for PIN before unpinning", open the kiosk, then pin it from recent apps.
                </li>
                <li>Set the tablet's screen to never turn off.</li>
              </ul>
            </Step>
          </ol>
          <section className="kioskDevicesArea" key={`${store.storeId}|list`}>
            <h2 className="cardTitle">Kiosks at {store.name}</h2>
            <KioskDevices storeId={store.storeId} />
          </section>
        </>
      )}
    </AppFrame>
  );
}
