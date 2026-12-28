// Keeps a copy of the kiosk page and its files on the tablet, so it opens again after a power cut even before the
// Wi-Fi is back. It never touches the API: names, PINs and clock times are always asked for live and never kept.
const SHELF = "eebra-kiosk-1";
const PAGE = "/kiosk";
const PAGE_WAIT_MS = 4000;
// The same file must be found whichever headers it is asked for with (servers often answer "Vary: Origin")
const ANY = { ignoreVary: true };

// The tablet is already on the kiosk page when this starts, so the page is fetched once more to keep it from day one
self.addEventListener("install", (event) => {
  event.waitUntil(
    fetch(PAGE, { cache: "no-store" })
      .then((reply) => (reply.ok ? keepPage(reply) : undefined))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith("eebra-kiosk-") && name !== SHELF).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

// The page's own files, kept with it. Files of older versions are dropped once the new ones are all here.
async function keepPage(reply) {
  const shelf = await caches.open(SHELF);
  const html = await reply.clone().text();
  // What the page loads itself, and the kiosk's other files listed in its "kiosk-files" tag (see vite.config.ts)
  const wanted = [...new Set(html.match(/\/assets\/[^"\s]+/g) ?? [])];
  if (wanted.length === 0) return;
  for (const path of wanted) if (!(await shelf.match(path, ANY))) await shelf.add(path);
  await shelf.put(PAGE, reply);
  for (const request of await shelf.keys()) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/assets/") && !wanted.includes(path)) await shelf.delete(request);
  }
}

async function openPage(event) {
  const live = fetch(event.request).then((reply) => {
    if (reply.ok) event.waitUntil(keepPage(reply.clone()).catch(() => undefined));
    return reply;
  });
  event.waitUntil(live.catch(() => undefined));
  const kept = await (await caches.open(SHELF)).match(PAGE, ANY);
  if (!kept) return live;
  const slow = new Promise((resolve) => setTimeout(() => resolve(kept), PAGE_WAIT_MS));
  return Promise.race([live.then((reply) => (reply.ok ? reply : kept)).catch(() => kept), slow]);
}

async function openFile(request) {
  const kept = await (await caches.open(SHELF)).match(request, ANY);
  return kept ?? fetch(request);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && url.pathname === PAGE) event.respondWith(openPage(event));
  else if (url.pathname.startsWith("/assets/")) event.respondWith(openFile(request));
});
