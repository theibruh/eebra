import { Link } from "react-router-dom";
import { OwnerContact } from "./OwnerContact";

// What every page about a store shows before there is one. An owner goes straight to the form, a manager to the owner.
export function NoStoresYet({ isOwner, ownerEmail, why }: { isOwner: boolean; ownerEmail: string | null | undefined; why: string }) {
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
