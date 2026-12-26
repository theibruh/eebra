import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { formatClockTime } from "@eebra/core/shift-math";
import { fetchShiftOffers, type ShiftOfferView } from "../../api-client";

// The store's shifts that need someone, for the Roster. The roster is still useful without them, so a failure stays quiet.
export function useRosterOffers(storeId: string, attempt: number): ShiftOfferView[] {
  const [found, setFound] = useState<{ storeId: string; offers: ShiftOfferView[] } | null>(null);
  useEffect(() => {
    if (!storeId) return;
    let abandoned = false;
    fetchShiftOffers(storeId)
      .then((offers) => !abandoned && setFound({ storeId, offers: offers.filter((offer) => offer.status === "open") }))
      .catch(() => undefined);
    return () => {
      abandoned = true;
    };
  }, [storeId, attempt]);
  return found?.storeId === storeId ? found.offers : [];
}

function askedWords(offer: ShiftOfferView): string {
  if (offer.asks.length === 0) return "Nobody asked yet";
  return offer.asks.length === 1 ? "1 person asked" : `${offer.asks.length} people asked`;
}

// One day's shifts that need someone, each opening the page where they are given out
export function DayOffers({ storeId, offers }: { storeId: string; offers: ShiftOfferView[] }) {
  return (
    <>
      {offers.map((offer) => (
        <Link key={offer.offerId} className={`rosterOffer${offer.asks.length > 0 ? " rosterOfferAsked" : ""}`} to={`/open-shifts?store=${encodeURIComponent(storeId)}`}>
          <span>
            {formatClockTime(offer.shift.startTime)} to {formatClockTime(offer.shift.endTime)}
          </span>
          {offer.shift.area && <span>{offer.shift.area.name}</span>}
          {offer.ownerName && <span>{offer.ownerName} can't work it</span>}
          <strong>{askedWords(offer)}</strong>
        </Link>
      ))}
    </>
  );
}
