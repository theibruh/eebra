// Runs the roster optimiser away from the page, so a big store never freezes the screen while it looks.
// The page sends one OptimiserInput and gets back one OptimiserResult (or a message if it failed).
import { optimiseRoster, type OptimiserInput, type OptimiserResult } from "@eebra/core/optimiser";

export type OptimiserReply = { ok: true; result: OptimiserResult } | { ok: false; message: string };

const scope = self as unknown as {
  addEventListener(type: "message", listener: (event: MessageEvent<OptimiserInput>) => void): void;
  postMessage(message: OptimiserReply): void;
};

scope.addEventListener("message", (event) => {
  try {
    scope.postMessage({ ok: true, result: optimiseRoster(event.data) });
  } catch (caught) {
    scope.postMessage({ ok: false, message: caught instanceof Error ? caught.message : "The suggestion failed" });
  }
});
