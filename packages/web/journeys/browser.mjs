// Drives a real Chrome the way a person would: it looks for words on the screen, scrolls to them and clicks the mouse
// there. A button that is missing, greyed out or behind something else fails, as it would for them. No packages needed.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROMES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];
export const chromePath = CHROMES.find((path) => path && existsSync(path));

const PATIENCE = 10000;
// Longer than anything Chrome should take to answer, so a Chrome that died fails the run instead of hanging it
const ANSWER_WAIT = 30000;
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Runs in the page. Finds things by the words a person sees.
const FINDER = `window.journey = {
  words: (e) => (e.innerText ?? "").replace(/\\s+/g, " ").trim(),
  screen: () => {
    let text = document.body?.innerText ?? "";
    for (const list of document.querySelectorAll("select")) if (list.innerText) text = text.replace(list.innerText, () => list.selectedOptions[0]?.text ?? "");
    return text.replace(/\\s+/g, " ");
  },
  shown: (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden",
  matches: (text, want) => want.startsWith("~") ? text.includes(want.slice(1)) : text === want,
  scope: (inside) => {
    if (!inside) return [document.body];
    return [...document.querySelectorAll(inside.css ?? "li,tr,article,section,form,fieldset,div")].filter((e) => journey.shown(e) && journey.words(e).includes(inside.has ?? ""))
      .sort((a, b) => journey.words(a).length - journey.words(b).length);
  },
  button: (want, inside) => {
    for (const area of journey.scope(inside)) {
      const found = [...area.querySelectorAll("button,a,summary,[role=button],[role=tab]")].filter(journey.shown).filter((e) => journey.matches(journey.words(e), want) || journey.matches(e.getAttribute("aria-label") ?? "", want));
      if (found[0]) return found[0];
    }
  },
  field: (want, inside) => {
    for (const area of journey.scope(inside)) {
      for (const label of [...area.querySelectorAll("label")].filter(journey.shown)) {
        const own = (label.querySelector("span") ?? label);
        if (!journey.matches(journey.words(label), want) && !journey.matches(journey.words(own), want)) continue;
        const field = label.control ?? label.querySelector("input,select,textarea");
        if (field) return field;
      }
      const named = [...area.querySelectorAll("input,select,textarea")].filter(journey.shown).find((e) => journey.matches(e.getAttribute("aria-label") ?? "", want) || journey.matches(e.placeholder ?? "", want));
      if (named) return named;
    }
  },
  type: (e, value) => {
    const kind = e.tagName === "SELECT" ? HTMLSelectElement : e.tagName === "TEXTAREA" ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(kind.prototype, "value").set.call(e, value);
    e.dispatchEvent(new Event("input", { bubbles: true }));
    e.dispatchEvent(new Event("change", { bubbles: true }));
  },
};`;

export async function openBrowser(options) {
  const folder = mkdtempSync(join(tmpdir(), "eebra-journey-"));
  const chrome = spawn(
    chromePath,
    ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${folder}`, `--window-size=${options.width},${options.height}`, "--no-first-run", "--disable-gpu", ...(process.env.CI ? ["--no-sandbox"] : []), "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  async function stop() {
    if (chrome.pid !== undefined && chrome.exitCode === null && chrome.signalCode === null) {
      const gone = new Promise((resolve) => chrome.once("exit", resolve));
      chrome.kill();
      await gone;
    }
    // Windows can hold the files a moment longer
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  try {
    return await drive(chrome, stop, options);
  } catch (caught) {
    await stop();
    throw caught;
  }
}

async function drive(chrome, stop, { width, height, touch, site, name }) {
  const port = await new Promise((resolve, reject) => {
    let said = "";
    const late = setTimeout(() => reject(new Error(`Chrome didn't start: ${said.slice(0, 300)}`)), 30000);
    chrome.once("error", reject);
    chrome.once("exit", () => reject(new Error(`Chrome stopped while starting: ${said.slice(0, 300)}`)));
    chrome.stderr.on("data", (chunk) => {
      said += chunk;
      const ready = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(said);
      if (!ready) return;
      clearTimeout(late);
      resolve(ready[1]);
    });
  });
  let tab;
  for (let tries = 0; !tab && tries < 50; tries++) {
    tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((target) => target.type === "page");
    if (!tab) await pause(100);
  }
  if (!tab) throw new Error("Chrome started without a page");
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("Chrome wouldn't connect"));
  });
  let count = 0;
  const waiting = new Map();
  const crashes = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      waiting.get(message.id)?.resolve(message);
      waiting.delete(message.id);
    } else if (message.method === "Fetch.requestPaused") {
      // Signing out tells Amazon. These sign ins are made up, so that stays on this computer.
      void send("Fetch.fulfillRequest", { requestId: message.params.requestId, responseCode: 200, responseHeaders: [{ name: "access-control-allow-origin", value: "*" }, { name: "access-control-allow-headers", value: "*" }], body: "e30=" }).catch(() => {});
    } else if (message.method === "Runtime.exceptionThrown") {
      crashes.push((message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text).slice(0, 300));
    }
  };
  let closed = false;
  socket.onclose = () => {
    closed = true;
    for (const { reject } of waiting.values()) reject(new Error("Chrome closed"));
    waiting.clear();
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (closed) return reject(new Error("Chrome closed"));
      const id = ++count;
      const late = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`Chrome didn't answer ${method}`));
      }, ANSWER_WAIT);
      const settle = (done) => (answer) => {
        clearTimeout(late);
        done(answer);
      };
      waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const run = async (expression) => {
    const { result } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "The page refused");
    return result?.result?.value;
  };

  await send("Runtime.enable");
  await send("Page.enable");
  await send("Fetch.enable", { patterns: [{ urlPattern: "*amazonaws.com*" }, { urlPattern: "*amazoncognito.com*" }] });
  await send("Emulation.setTimezoneOverride", { timezoneId: "Australia/Sydney" });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: FINDER });
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: touch });
  await send("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 5 });

  const j = JSON.stringify;
  // The words on the page. A list only shows the choice picked, not the ones it offers.
  const screen = () => run("journey.screen()");

  async function until(what, check, patience = PATIENCE) {
    const end = Date.now() + patience;
    let last = "";
    while (Date.now() < end) {
      try {
        const answer = await check();
        if (answer === true) return;
        last = answer || "";
      } catch (caught) {
        // The page was moving to another address
        last = caught.message.split("\n")[0];
      }
      await pause(60);
    }
    throw new Error(`${what}${last ? ` (${last})` : ""}`);
  }

  // Waits for the element to be there, usable and standing still, then says where its middle is
  async function spotOf(what, finder) {
    let before = "";
    let spot;
    await until(what, async () => {
      const found = await run(`(() => {
        const e = ${finder};
        if (!e) return null;
        if (e.disabled) return "greyed out";
        const box = e.getBoundingClientRect();
        if (box.top < 80 || box.bottom > innerHeight - 80) e.scrollIntoView({ block: "center", behavior: "instant" });
        const now = e.getBoundingClientRect(), x = now.left + now.width / 2, y = now.top + now.height / 2;
        const top = document.elementFromPoint(x, y);
        if (!top || !(e.contains(top) || e.labels?.[0]?.contains(top))) return "covered by " + (top ? top.className || top.tagName : "nothing");
        return { x, y };
      })()`);
      if (found === null) return "not on the screen";
      if (typeof found === "string") return found;
      const here = `${Math.round(found.x)},${Math.round(found.y)}`;
      if (here !== before) {
        before = here;
        return "still moving";
      }
      spot = found;
      return true;
    });
    return spot;
  }

  async function clickAt({ x, y }, times = 1) {
    for (let round = 1; round <= times; round++) {
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: round });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: round });
    }
  }

  const person = {
    name,
    crashes,
    run,
    screen,
    async signIn(sub) {
      const token = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(j({ sub, username: sub, exp: 4000000000, iat: 1, token_use: "access" })).toString("base64url")}.x`;
      const base = "CognitoIdentityServiceProvider.placeholderclientid";
      await person.go("/login");
      await run(`localStorage.clear(); localStorage.setItem("${base}.LastAuthUser", "${sub}"); for (const [key, value] of Object.entries({ accessToken: "${token}", idToken: "${token}", refreshToken: "x", clockDrift: "0" })) localStorage.setItem("${base}.${sub}." + key, value)`);
    },
    async go(path) {
      await send("Page.navigate", { url: site + path });
      await until(`${path} didn't open`, async () => (await run("document.readyState === 'complete' && !!document.querySelector('h1,h2,button') && !/Loading /.test(document.body.innerText)")) || "still loading");
    },
    click: async (words, inside) => clickAt(await spotOf(`Can't press "${words}"`, `journey.button(${j(words)}, ${j(inside ?? null)})`)),
    doubleClick: async (words, inside) => clickAt(await spotOf(`Can't press "${words}"`, `journey.button(${j(words)}, ${j(inside ?? null)})`), 2),
    async fill(label, value, inside) {
      const finder = `journey.field(${j(label)}, ${j(inside ?? null)})`;
      await spotOf(`Can't fill in "${label}"`, finder);
      await run(`journey.type(${finder}, ${j(value)})`);
    },
    tick: async (label, inside) => {
      const finder = `journey.field(${j(label)}, ${j(inside ?? null)})`;
      await until(`Can't tick "${label}"`, () => run(`(() => { const e = ${finder}; if (!e || e.disabled) return "not there"; if (!e.checked) e.click(); return true; })()`));
    },
    // Picks a choice from a list by its words
    async choose(label, option, inside) {
      const finder = `journey.field(${j(label)}, ${j(inside ?? null)})`;
      await until(`Can't choose "${option}" in "${label}"`, () =>
        run(`(() => { const e = ${finder}; if (!e) return "no such list"; if (e.disabled) return "greyed out"; const o = [...e.options].find((o) => journey.matches(o.text.trim(), ${j(option)})); if (!o) return "it offers " + [...e.options].map((o) => o.text).join(", "); journey.type(e, o.value); return true; })()`),
      );
    },
    sees: (...wanted) =>
      Promise.all(
        wanted.map((words) => until(`Can't see "${words}"`, async () => {
          const text = await screen();
          return text.includes(words) || `the screen says "${text.slice(0, 700)}"`;
        })),
      ),
    // For words that hold a time or an amount that can differ by a minute
    seesLike: (pattern) => until(`Can't see ${pattern}`, async () => pattern.test(await screen()) || `the screen says "${(await screen()).slice(0, 700)}"`),
    async seesNot(words, patience) {
      await until(`Still sees "${words}"`, async () => !(await screen()).includes(words), patience);
    },
    count: (words) => screen().then((text) => text.split(words).length - 1),
    // Things a phone must never do
    async fits() {
      const wrong = await run(`(() => {
        const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        if (wide > 0) return "the page scrolls sideways by " + wide;
        const small = [...document.querySelectorAll("button,select,summary")].filter((e) => journey.shown(e) && e.offsetHeight && e.offsetHeight < 43.5).map((e) => journey.words(e).slice(0, 30));
        return small.length ? "too small to tap: " + small.join(", ") : "";
      })()`);
      if (wrong) throw new Error(`${await run("location.pathname")}: ${wrong}`);
    },
    async picture(file) {
      const { result } = await send("Page.captureScreenshot", { format: "png" });
      writeFileSync(file, Buffer.from(result.data, "base64"));
    },
    async close() {
      socket.close();
      await stop();
    },
  };
  return person;
}
