import type { EmailWords } from "@eebra/core/billing-emails";

// How Eebra sends an email of its own. There is no sender until Amazon's email service (SES) is approved for the live
// account; useMailer gives it one. Until then nothing is sent, and since no account closes before its email went out
// (closesAt in core), no trial ends by surprise.
export type Mailer = (to: string, words: EmailWords) => Promise<void>;
let mailer: Mailer | null = null;
export function useMailer(next: Mailer | null): void {
  mailer = next;
}
export const currentMailer = (): Mailer | null => mailer;
