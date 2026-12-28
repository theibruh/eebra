import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { fetchAuthSession, updatePassword } from "aws-amplify/auth";
import { saveMySettings, type MySettings } from "../api-client";
import { AppFrame } from "../components/AppFrame";
import { AccountCard } from "../components/CloseAccount";
import { MyPins } from "../components/MyPins";
import { PasswordField } from "../components/PasswordField";
import { forgetTips } from "../hooks/use-first-tip";
import { useOwnerStores } from "../hooks/use-owner-stores";
import { useSession } from "../session-keeper";
import { keepStoreInHand } from "../store-in-hand";
import "./stores-page.css";
import "../components/store-picker.css";
import "./settings-page.css";

// Each person's own settings, for every role. Settings of a store or the business stay on their own pages.

const ROLE_WORDS: Record<string, string> = { owner: "Owner", manager: "Manager", staff: "Staff" };
const PASSWORD_RULES = "Use 8 or more characters with upper and lower case letters and a number.";

function SettingsRow({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="settingsRow">
      <div className="settingsRowWords">
        <span>{title}</span>
        <small>{hint}</small>
      </div>
      {children}
    </div>
  );
}

function wordsOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : "Something went wrong. Try again";
}

export function SettingsPage() {
  const { phase, failure, profile, canManage, stores, retry } = useOwnerStores();
  const ready = phase === "ready" && profile !== null;
  return (
    <AppFrame activeLabel="Settings" title="Settings" subtitle={ready ? "Only for your own sign in" : ""} profile={profile}>
      {phase === "loading" && <p>Loading your settings</p>}
      {phase === "failed" && (
        <section className="readCard problemCard" role="alert">
          <h2 className="cardTitle">Could not load your settings</h2>
          <p>{failure}</p>
          <button type="button" className="secondaryButton" onClick={retry}>
            Try again
          </button>
        </section>
      )}
      {ready && (
        <div className="settingsStack">
          <ChoicesCards
            userId={profile.userId}
            start={{ showTips: profile.showTips !== false, homeStoreId: profile.homeStoreId ?? null, seenTips: profile.seenTips ?? [] }}
            stores={canManage && stores.length > 1 ? stores : []}
          />
          {profile.staffPlaces.length > 0 && <MyPins />}
          <SignInCard email={profile.email} role={ROLE_WORDS[profile.role] ?? profile.role} />
          {canManage && (
            <section className="settingsCard">
              <h2 className="cardTitle">Store settings</h2>
              <p>Each store keeps its own, on the Stores page.</p>
              <SettingsRow title="Opening hours, award, notice days and clock in rules" hint={profile.role === "owner" ? "Find the store there and press Edit to change them" : "Only the owner can change these"}>
                <Link className="secondaryButton" to="/stores">
                  Open Stores
                </Link>
              </SettingsRow>
            </section>
          )}
          <section className="settingsCard">
            <h2 className="cardTitle">Help</h2>
            <SettingsRow title="Answers and support" hint="Search for how to do something, or email Eebra support">
              <Link className="secondaryButton" to="/help">
                Open Help
              </Link>
            </SettingsRow>
          </section>
          {profile.role === "owner" && <AccountCard profile={profile} />}
        </div>
      )}
    </AppFrame>
  );
}

function ChoicesCards({ userId, start, stores }: { userId: string; start: MySettings; stores: { storeId: string; name: string }[] }) {
  const [settings, setSettings] = useState(start);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ card: "tips" | "store"; good: boolean; words: string } | null>(null);

  async function save(card: "tips" | "store", change: Parameters<typeof saveMySettings>[0], words: string) {
    setSaving(true);
    setNote(null);
    try {
      const saved = await saveMySettings(change);
      setSettings(saved);
      if (change.restartTips) forgetTips(userId);
      // Their new main store is where they expect to land next
      if (change.homeStoreId !== undefined) keepStoreInHand(userId, null);
      setNote({ card, good: true, words });
    } catch (caught) {
      setNote({ card, good: false, words: wordsOf(caught) });
    } finally {
      setSaving(false);
    }
  }

  const noteFor = (card: "tips" | "store") =>
    note?.card === card && (
      <p className={note.good ? "bannerNotice" : "bannerProblem"} role={note.good ? "status" : "alert"}>
        {note.words}
      </p>
    );
  const homeStoreId = stores.some((store) => store.storeId === settings.homeStoreId) ? settings.homeStoreId! : "";

  return (
    <>
      <section className="settingsCard">
        <h2 className="cardTitle">Tips</h2>
        <p>Short hints that show how each page works.</p>
        <SettingsRow title="Show tips" hint="New tips wait for Got it. Ones you've seen pop up for 4 seconds, once each time you open Eebra">
          <label className="settingsSwitch">
            <input
              type="checkbox"
              role="switch"
              aria-label="Show tips"
              checked={settings.showTips}
              disabled={saving}
              onChange={(event) => void save("tips", { showTips: event.target.checked }, event.target.checked ? "Tips are on" : "Tips are off")}
            />
            <span className="settingsTrack" aria-hidden="true" />
          </label>
        </SettingsRow>
        <SettingsRow title="Start the tips again" hint="For someone new using this sign in. The Get started list comes back too, if anything on it is left to do">
          <button type="button" className="secondaryButton" disabled={saving} onClick={() => void save("tips", { restartTips: true, showTips: true }, "Every tip will show again as you open each page")}>
            Start again
          </button>
        </SettingsRow>
        {noteFor("tips")}
      </section>
      {stores.length > 0 && (
        <section className="settingsCard">
          <h2 className="cardTitle">Your main store</h2>
          <p>The store that is already picked when you open Eebra. If you pick another one on a page, it stays picked until you sign out or close Eebra.</p>
          <div className="settingsRow">
            <label className="settingsRowWords" htmlFor="homeStore">
              <span>Open on</span>
            </label>
            <select
              id="homeStore"
              className="textField pickerSelect"
              value={homeStoreId}
              disabled={saving}
              onChange={(event) => void save("store", { homeStoreId: event.target.value || null }, "Saved")}
            >
              <option value="">First by name</option>
              {stores.map((store) => (
                <option key={store.storeId} value={store.storeId}>
                  {store.name}
                </option>
              ))}
            </select>
          </div>
          {noteFor("store")}
        </section>
      )}
    </>
  );
}

function describePasswordFailure(caught: unknown): string {
  const name = caught instanceof Error ? caught.name : "";
  if (name === "NotAuthorizedException") return "Your current password isn't right";
  if (name === "InvalidPasswordException" || name === "InvalidParameterException") return `That password is too weak. ${PASSWORD_RULES}`;
  if (name === "PasswordHistoryPolicyViolationException") return "You've used that password before. Choose another";
  if (name === "LimitExceededException" || name === "TooManyRequestsException") return "Too many tries. Wait a few minutes and try again";
  return "Could not change your password. Check your internet and try again";
}

function SignInCard({ email, role }: { email: string; role: string }) {
  const { leave } = useSession();
  const [open, setOpen] = useState<"password" | "everywhere" | null>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  const [changed, setChanged] = useState(false);

  function show(what: "password" | "everywhere" | null) {
    setOpen(what);
    setCurrent("");
    setNext("");
    setProblem("");
    setChanged(false);
  }

  async function changePassword(event: FormEvent) {
    event.preventDefault();
    // Trimmed like sign in, so a pasted space never ends up in the saved password
    const oldPassword = current.trim();
    const newPassword = next.trim();
    if (oldPassword === newPassword) return setProblem("The new password is the same as the current one");
    setWorking(true);
    setProblem("");
    try {
      await updatePassword({ oldPassword, newPassword });
      show(null);
      setChanged(true);
    } catch (caught) {
      setProblem(describePasswordFailure(caught));
    } finally {
      setWorking(false);
    }
  }

  async function leaveEverywhere() {
    setWorking(true);
    setProblem("");
    try {
      // Asks for a fresh sign in first: with no connection the other devices would quietly stay signed in
      const fresh = await fetchAuthSession({ forceRefresh: true });
      if (!fresh.tokens) throw new Error("No sign in");
      await leave(true);
    } catch {
      setProblem("Could not sign out your other devices. Check your internet and try again");
      setWorking(false);
    }
  }

  return (
    <section className="settingsCard">
      <h2 className="cardTitle">Your sign in</h2>
      <SettingsRow title={email} hint={role}>
        {null}
      </SettingsRow>
      <SettingsRow title="Password" hint="You need your current one to change it">
        {open !== "password" && (
          <button type="button" className="secondaryButton" disabled={working} onClick={() => show("password")}>
            Change password
          </button>
        )}
      </SettingsRow>
      {changed && (
        <p className="bannerNotice" role="status">
          Your password was changed
        </p>
      )}
      {open === "password" && (
        <form className="settingsForm" onSubmit={(event) => void changePassword(event)}>
          {/* Lets password managers save the new password against the right email */}
          <input type="email" autoComplete="username" value={email} readOnly hidden />
          <PasswordField fieldId="currentPassword" labelText="Current password" value={current} onValueChange={setCurrent} autoComplete="current-password" placeholder="" />
          <PasswordField fieldId="newPassword" labelText="New password" value={next} onValueChange={setNext} autoComplete="new-password" placeholder="" minLength={8} hintText={PASSWORD_RULES} />
          {problem && (
            <p className="bannerProblem" role="alert">
              {problem}
            </p>
          )}
          <div className="settingsButtons">
            <button type="submit" className="primaryButton" disabled={working}>
              {working ? "Saving" : "Save new password"}
            </button>
            <button type="button" className="secondaryButton" disabled={working} onClick={() => show(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <SettingsRow title="Sign out everywhere" hint="For a lost phone or a shared computer. Other devices can take up to an hour to sign out">
        {open === "everywhere" ? (
          <div className="settingsButtons">
            <button type="button" className="primaryButton" disabled={working} onClick={() => void leaveEverywhere()}>
              {working ? "Signing out" : "Yes, sign out everywhere"}
            </button>
            <button type="button" className="secondaryButton" disabled={working} onClick={() => show(null)}>
              Keep
            </button>
          </div>
        ) : (
          <button type="button" className="secondaryButton" disabled={working} onClick={() => show("everywhere")}>
            Sign out everywhere
          </button>
        )}
      </SettingsRow>
      {open === "everywhere" && problem && (
        <p className="bannerProblem" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
