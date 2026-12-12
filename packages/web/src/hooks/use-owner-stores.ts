import { useCallback, useEffect, useState } from "react";
import { fetchStores, fetchWhoAmI, type StoreView, type WhoAmIPayload } from "../api-client";

export type OwnerStoresPhase = "loading" | "ready" | "failed";

export interface OwnerStoresState {
  phase: OwnerStoresPhase;
  failure: string;
  profile: WhoAmIPayload | null;
  isOwner: boolean;
  stores: StoreView[];
  selectedStoreId: string;
  pickStore: (nextStoreId: string) => void;
  retry: () => void;
}

export function useOwnerStores(): OwnerStoresState {
  const [phase, setPhase] = useState<OwnerStoresPhase>("loading");
  const [failure, setFailure] = useState("");
  const [profile, setProfile] = useState<WhoAmIPayload | null>(null);
  const [stores, setStores] = useState<StoreView[]>([]);
  const [chosenStoreId, setChosenStoreId] = useState("");
  const [attemptCount, setAttemptCount] = useState(0);

  useEffect(() => {
    let abandoned = false;
    setPhase("loading");

    async function loadProfileAndStores() {
      const who = await fetchWhoAmI();
      if (abandoned) return;
      setProfile(who);
      if (who.role === "owner") {
        const fetchedStores = await fetchStores();
        if (abandoned) return;
        setStores([...fetchedStores].sort((left, right) => left.name.localeCompare(right.name)));
      }
      setPhase("ready");
    }

    loadProfileAndStores().catch((caught: unknown) => {
      if (abandoned) return;
      setFailure(caught instanceof Error ? caught.message : "Something went wrong.");
      setPhase("failed");
    });

    return () => {
      abandoned = true;
    };
  }, [attemptCount]);

  // Falls back to the first store until the person picks one, so there is no empty first render
  const selectedStoreId = stores.some((option) => option.storeId === chosenStoreId)
    ? chosenStoreId
    : (stores[0]?.storeId ?? "");

  const retry = useCallback(() => setAttemptCount((count) => count + 1), []);

  return {
    phase,
    failure,
    profile,
    isOwner: profile?.role === "owner",
    stores,
    selectedStoreId,
    pickStore: setChosenStoreId,
    retry,
  };
}