// Pages a sign in may land on instead of the Dashboard, from /login?next=. A fixed list, so a link can never send
// someone who just signed in anywhere else.
const RETURN_PAGES: readonly string[] = ["/kiosks"];

export function pageAfterSignIn(query: URLSearchParams): string {
  const next = query.get("next");
  return next !== null && RETURN_PAGES.includes(next) ? next : "/";
}
