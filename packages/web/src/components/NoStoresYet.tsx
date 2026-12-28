import { Link } from "react-router-dom";
import { OwnerContact } from "./OwnerContact";

// What every page about a store shows before there is one. An owner goes straight to the form, a manager to the owner.
export function NoStoresYet({ isOwner, ownerEmail, why, closed }: { isOwner: boolean; ownerEmail: string | null | undefined; why: string; closed?: "none" | "notLoaded" | "removedMaybe" }) {
  // A closed account can't add one
  if (closed) {
    return (
      <section className="readCard">
        <h2 className="cardTitle">{closed === "none" ? "Nothing to download" : "No stores here"}</h2>
        {closed === "none" && <p>This account has no stores, so there are no records.</p>}
        {closed === "notLoaded" && <p>Stores you removed didn't load, and they may have records. Reload the page to try again.</p>}
        {closed === "removedMaybe" && (
          <p>
            If you removed a store, you can still download its records. <Link to="/records">Open Records</Link>
          </p>
        )}
      </section>
    );
  }
  if (!isOwner) {
    return (
      <section className="readCard">
        <h2 className="cardTitle">No stores yet</h2>
        <p>
          The owner hasn't given you any stores to manage. <OwnerContact ownerEmail={ownerEmail} task="to add you to a store" />.
        </p>
      </section>
    );
  }
  return (
    <section className="readCard">
      <h2 className="cardTitle">Add a store first</h2>
      <p>{why}</p>
      <p>
        <Link className="primaryButton" to="/stores?add=1">
          Add your first store
        </Link>
      </p>
    </section>
  );
}
