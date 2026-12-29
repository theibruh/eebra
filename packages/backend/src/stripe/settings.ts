// Billing is switched off until all four of these are set: Stripe's secret key, the secret Stripe signs its messages with,
// the website's address (Stripe sends people back to it) and a 32 byte key (base64) that scrambles the notes of who had a
// trial. Without them no route answers, no page shows it, nobody is asked for a card and no account closes by itself.

export interface StripeSettings {
  secretKey: string;
  messageSecret: string;
  website: string;
  noteKey: Buffer;
}

export function stripeSettings(): StripeSettings | null {
  const { STRIPE_SECRET_KEY: secretKey, STRIPE_MESSAGE_SECRET: messageSecret, WEBSITE_ADDRESS: website, TRIAL_NOTE_KEY: key } = process.env;
  if (!secretKey || !messageSecret || !website || !key) return null;
  // A secret that was never set holds the word "off"
  if (!/^(sk|rk)_(test|live)_/.test(secretKey) || !messageSecret.startsWith("whsec_") || !/^https?:\/\//.test(website)) return null;
  const noteKey = Buffer.from(key, "base64");
  return noteKey.length === 32 ? { secretKey, messageSecret, website: website.replace(/\/+$/, ""), noteKey } : null;
}
