// The owner's free trial, card and plan
import type { BillingView, PlanKind } from "@eebra/core/billing";
import { callApi } from "./core";
import { forgetWhoAmI } from "./me";

export const fetchBilling = () => callApi<BillingView>("/billing");

// Every page asks who is signed in and where their trial stands, so each change makes the next page ask again
const change = (route: string, payload: unknown = {}) => callApi<BillingView>(`/billing${route}`, "POST", payload).finally(forgetWhoAmI);

// Back from Stripe's card page
export const finishCard = (sessionId: string) => change("/card/done", { sessionId });
// cents is the price on the screen, so nobody agrees to one amount and pays another
export const choosePlan = (plan: PlanKind, cents: number) => change("/plan", { plan, cents });
export const stopPlan = () => change("/stop");
export const keepPlan = () => change("/keep");
export const payNow = () => change("/pay");
export const refreshBilling = () => change("/refresh");

// Addresses of Stripe's own pages
export const cardPageFor = (abn: string) => callApi<{ url: string }>("/billing/card", "POST", { abn });
export const ownerPageFor = (only: "card" | null) => callApi<{ url: string }>("/billing/portal", "POST", { only });
