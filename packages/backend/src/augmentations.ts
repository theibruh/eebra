import type { AuthenticatedContext } from "@eebra/core/types";

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedContext;
    }
  }
}