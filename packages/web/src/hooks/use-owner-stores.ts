import { useCallback, useEffect, useState } from "react";
import { fetchStores, fetchWhoAmI, type StoreView, type WhoAmIPayload } from "../api-client";
import { keepStoreInHand, storeInHand } from "../store-in-hand";

export type OwnerStoresPhase = "loading" | "ready" | "failed";

export interface OwnerStoresState {
  phase: OwnerStoresPhase;
  failure: string;
  profile: WhoAmIPayload | null;
  isOwner: boolean;
  // Owners and managers can work on rosters, shifts and staff. Managers only get their own stores.
  canManage: boolean;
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
      // GET /stores gives owners every store and managers only theirs
      if (who.role === "owner" || who.role === "manager") {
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

  // Until the person picks a store on the page: the one they last worked in since opening Eebra, else the one they
  // chose in Settings, else the first, so there is no empty first render. A store they no longer run is skipped.
  const runs = (storeId: string | null | undefined) => stores.some((option) => option.storeId === storeId);
  const userId = profile?.userId;
  const selectedStoreId = [chosenStoreId, storeInHand(userId), profile?.homeStoreId].find(runs) ?? stores[0]?.storeId ?? "";

  const pickStore = useCallback(
    (nextStoreId: string) => {
      setChosenStoreId(nextStoreId);
      keepStoreInHand(userId, nextStoreId);
    },
    [userId],
  );

  const retry = useCallback(() => setAttemptCount((count) => count + 1), []);

  return {
    phase,
    failure,
    profile,
    isOwner: profile?.role === "owner",
    canManage: profile?.role === "owner" || profile?.role === "manager",
    stores,
    selectedStoreId,
    pickStore,
    retry,
  };
}