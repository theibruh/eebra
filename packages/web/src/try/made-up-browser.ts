// Keeps the try it version apart from the real Eebra on the same website: it has its own clock and its own storage, and
// no request of it ever leaves the browser. Someone signed in to Eebra in another tab isn't touched by it.

// The made up cafe lives on Thursday 21 January 2027, 2:20pm in Sydney
export const TODAY = "2027-01-21";
export const TIME_NOW = "14:20";
const START = `${TODAY}T${TIME_NOW}:00+11:00`;

export const RealDate = Date;

type Answer = (method: string, path: string, body: unknown) => Response;
let answer: Answer = () => new Response(null, { status: 503 });
export function answerWith(next: Answer): void {
  answer = next;
}

function madeUpStorage(): Storage {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(String(key)) ?? null,
    setItem: (key: string, value: string) => void kept.set(String(key), String(value)),
    removeItem: (key: string) => void kept.delete(String(key)),
    clear: () => kept.clear(),
    key: (index: number) => [...kept.keys()][index] ?? null,
    get length() {
      return kept.size;
    },
  };
  // The app lists what is kept with Object.keys, as real storage allows
  return new Proxy(storage, {
    ownKeys: () => [...kept.keys()],
    getOwnPropertyDescriptor: (_, key) => (kept.has(String(key)) ? { value: kept.get(String(key)), enumerable: true, configurable: true } : undefined),
  }) as unknown as Storage;
}

export function makeUpBrowser(): void {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    Object.defineProperty(window, name, { value: madeUpStorage(), configurable: true });
  }

  const shift = RealDate.parse(START) - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...parts: unknown[]) {
      if (parts.length > 0) super(...(parts as [number]));
      else super(RealDate.now() + shift);
    }
    static override now() {
      return RealDate.now() + shift;
    }
  } as DateConstructor;

  const realFetch = window.fetch.bind(window);
  const api = import.meta.env.VITE_API_URL.replace(/\/+$/, "");
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (!url.href.startsWith(`${api}/`)) {
      // The website's own files, and nothing else
      if (url.origin === window.location.origin) return realFetch(input, init);
      throw new TypeError("The try it version doesn't talk to other websites");
    }
    // As long as a quick real answer takes, so the page behaves as it does for real
    await new Promise((done) => setTimeout(done, 40));
    return answer(init?.method ?? "GET", url.href.slice(api.length), init?.body ? JSON.parse(String(init.body)) : {});
  };
}
