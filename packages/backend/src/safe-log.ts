// Errors are logged by kind only. A message or stack can carry an email,
// a name or part of a request, and logs are kept, so none of that is written.
export function describeError(caught: unknown): string {
  if (typeof caught !== "object" || caught === null) return "unknown";
  const { name, code } = caught as { name?: unknown; code?: unknown };
  const parts = [typeof name === "string" ? name : "Error"];
  if (typeof code === "string") parts.push(code);
  return parts.join(" ");
}
