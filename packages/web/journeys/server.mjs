// The real backend code on the tests' in memory table, plus the built website, on this computer only. Nothing reaches AWS.
// run.mjs starts it. A sign in is an unsigned token holding the person's id, which only the tests' fake checker accepts.
import http from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";


const [apiPort, sitePort, siteFolder] = [Number(process.argv[2]), Number(process.argv[3]), resolve(process.argv[4])];

// Lets a journey move the server's clock, so a whole working day takes seconds
const RealDate = Date;
let clockShift = 0;
globalThis.Date = class extends RealDate {
  constructor(...parts) {
    if (parts.length === 0) super(RealDate.now() + clockShift);
    else super(...parts);
  }
  static now() {
    return RealDate.now() + clockShift;
  }
};

const testFolder = new URL("../../backend/test/", import.meta.url);
const backend = await import(new URL("harness.ts", testFolder).href);
const { TERMS_VERSION, NOTICE_VERSION } = await import(new URL("../../core/src/legal-versions.ts", import.meta.url).href);
// The tests switch billing on. Here it is off, as it is on the real website until launch, so nobody is asked for a card.
process.env.STRIPE_SECRET_KEY = "off";
backend.showErrorsForDebugging();
await backend.startServer();

// "down" answers 500 to everything, "lost" saves the change and then drops the connection before answering
let trouble = "none";

const readBody = async (request) => {
  let text = "";
  for await (const chunk of request) text += chunk;
  return text;
};

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization,content-type,x-eebra-kiosk",
  "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE",
};

function subOf(header) {
  try {
    return JSON.parse(Buffer.from(header.split(".")[1], "base64url").toString()).sub;
  } catch {
    return null;
  }
}

// The pretend Xero, with a sign in page that says yes at once
process.env.XERO_RETURN_URL = `http://localhost:${sitePort}/xero/return`;
backend.xero.install(`http://127.0.0.1:${apiPort}/__xero-login`);

let owner;

const controls = {
  // A business with an owner and nothing else, as it is right after sign up
  "/__owner": () => (owner ??= backend.seedOrg("owner").owner.sub),
  // A shop already set up through the real routes: one store, one shift, Ann rostered today with a PIN, and a tablet
  "/__shop": async ({ today }) => {
    const org = backend.seedOrg("shop");
    const ask = async (method, path, body) => {
      const reply = await backend.call(method, path, { token: org.owner.token, body });
      if (reply.status >= 300) throw new Error(`${method} ${path}: ${reply.status} ${reply.text}`);
      return reply.body;
    };
    const everyDay = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((day) => [day, { open: "09:00", close: "17:00", minStaff: 1 }]));
    const makeStore = (name) => ask("POST", "/stores", { name, address: "", awardCode: "MA000119", jurisdiction: "NSW", openingHours: everyDay });
    const { storeId } = await makeStore("Harbour Bistro");
    const other = await makeStore("Second Shop");
    const { templateId } = await ask("POST", `/stores/${storeId}/shift-templates`, { name: "Day", startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 });
    const { staffId } = await ask("POST", `/stores/${storeId}/staff`, { fullName: "Ann Nguyen", dateOfBirth: "1995-03-04", employmentType: "casual", classification: { awardCode: "MA000119", levelId: "L2" } });
    await ask("PUT", `/stores/${storeId}/pins/${staffId}`, { pin: "4821" });
    const weekPath = `/stores/${storeId}/rosters/${backend.mondayOf(today)}`;
    await ask("PUT", `${weekPath}/shifts/${today}/${staffId}`, { templateId });
    const { key } = await ask("POST", `/stores/${storeId}/kiosks`, { label: "Front counter" });
    const ann = backend.seedStaffLogin(org, { storeId, staffId }, "ann");
    const manager = backend.seedManager(org, [storeId], "manager");
    // A second person who can sign in, on no roster yet
    const second = await ask("POST", `/stores/${storeId}/staff`, { fullName: "Ben Okoro", dateOfBirth: "1992-06-07", employmentType: "casual", classification: { awardCode: "MA000119", levelId: "L2" } });
    const ben = backend.seedStaffLogin(org, { storeId, staffId: second.staffId }, "ben");
    // They have all been here before, so no first visit pop-up. "new business" goes through those for real.
    await ask("POST", "/me/agreement", { version: TERMS_VERSION });
    for (const { token } of [manager, ann, ben]) {
      const reply = await backend.call("POST", "/me/notice-seen", { token, body: { version: NOTICE_VERSION } });
      if (reply.status >= 300) throw new Error(`notice-seen: ${reply.status} ${reply.text}`);
    }
    return {
      storeId,
      otherStoreId: other.storeId,
      staffId,
      key,
      sub: org.owner.sub,
      ownerEmail: org.owner.email,
      managerSub: manager.sub,
      staffSub: ann.sub,
      staffEmail: ann.email,
      benSub: ben.sub,
    };
  },
  // Last week's hours for Ann and Ben, and a business in the pretend Xero that knows them. lose: how many people in, an answer gets lost
  "/__xero": async ({ storeId, sub, weekStart, lose }) => {
    const token = `tok:${sub}`;
    const people = (await backend.call("GET", `/stores/${storeId}/staff`, { token })).body;
    const staff = people.staff ?? people;
    for (const { staffId } of staff) {
      const reply = await backend.call("POST", `/stores/${storeId}/times`, { token, body: { staffId, reason: "Tablet was off", startDate: backend.addDaysTo(weekStart, 1), startTime: "09:00", finishDate: backend.addDaysTo(weekStart, 1), finishTime: "13:00", breaks: [] } });
      if (reply.status >= 300) throw new Error(reply.text);
    }
    backend.xero.addBusiness("Harbour Bistro Pty Ltd", staff.map((person) => person.fullName));
    backend.xero.trouble(/^POST \/Timesheets/, { how: "lostAfter" }, lose);
    return null;
  },
  "/__xeroSheets": () => backend.xero.businesses[0].timesheets.length,
  // The login made by an invite
  "/__login": ({ email }) => backend.cognito.find(email)?.sub ?? null,
  "/__clock": ({ shiftSeconds }) => {
    clockShift = shiftSeconds * 1000;
    return new Date().toISOString();
  },
  "/__trouble": ({ kind }) => (trouble = kind),
};

http
  .createServer(async (request, response) => {
    const send = (status, text) => response.writeHead(status, { ...CORS, "content-type": "application/json" }).end(status === 204 ? undefined : text);
    if (request.method === "OPTIONS") return send(204);
    if (request.url.startsWith("/__xero-login")) {
      const asked = new URL(request.url, "http://xero").searchParams;
      const back = new URLSearchParams({ code: backend.xero.code(asked.get("code_challenge")), state: asked.get("state") });
      return response.writeHead(302, { location: `${asked.get("redirect_uri")}?${back}` }).end();
    }
    const body = await readBody(request);
    const control = controls[request.url];
    if (control) return send(200, JSON.stringify((await control(body ? JSON.parse(body) : {})) ?? null));
    if (trouble === "down") return send(500, JSON.stringify({ error: "Something went wrong" }));
    const sub = subOf(request.headers.authorization ?? "");
    const kioskKey = request.headers["x-eebra-kiosk"];
    const reply = await backend.call(request.method, request.url, {
      token: sub ? `tok:${sub}` : null,
      rawBody: body || undefined,
      headers: kioskKey ? { "x-eebra-kiosk": kioskKey } : {},
    });
    // The change is saved, but the answer never arrives
    if (trouble === "lost" && request.method !== "GET") return response.destroy();
    send(reply.status, reply.text);
  })
  .listen(apiPort, "127.0.0.1", () => console.log("api ready"));

const TYPES = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".webmanifest": "application/manifest+json", ".json": "application/json", ".woff2": "font/woff2" };

http
  .createServer(async (request, response) => {
    // As on a slow phone: the pop-up is up before its words are
    if (request.url.includes("staff-notice")) await new Promise((done) => setTimeout(done, 1500));
    const wanted = join(siteFolder, normalize(new URL(request.url, "http://site").pathname));
    const found = wanted.startsWith(siteFolder) && existsSync(wanted) && statSync(wanted).isFile();
    // Any page address gives index.html, as the real website does
    const file = found ? wanted : join(siteFolder, "index.html");
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  })
  .listen(sitePort, "127.0.0.1", () => console.log("site ready"));
