// Automatic click-through tests: builds the website, starts it with the real backend on an in memory table, and walks
// through Eebra as an owner, a manager, a staff member and the shop's tablet. Free, no AWS, no sign in needed.
//   pnpm --filter @eebra/web journeys             everything
//   pnpm --filter @eebra/web journeys clocking    only journeys with that word in the name
//   JOURNEY_SKIP_BUILD=1 keeps the website from the last run
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromePath, openBrowser } from "./browser.mjs";
import { journeys } from "./journeys.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const webFolder = join(here, "..");
const work = process.env.JOURNEY_FOLDER ?? join(tmpdir(), "eebra-journeys");
const siteFolder = join(work, "site");
const only = process.argv[2];
const PORTS = { api: 5299, site: 5283 };

if (!chromePath) {
  console.error("Google Chrome isn't installed here. Set CHROME_PATH to where it is.");
  process.exit(1);
}
mkdirSync(work, { recursive: true });
if (!process.env.JOURNEY_SKIP_BUILD || !existsSync(join(siteFolder, "index.html"))) {
  execFileSync(process.execPath, [fileURLToPath(import.meta.resolve("vite")).replace(/dist[\\/].*$/, "bin/vite.js"), "build", "--outDir", siteFolder, "--emptyOutDir", "--logLevel", "warn"], {
    cwd: webFolder,
    stdio: "inherit",
    env: { ...process.env, VITE_API_URL: `http://127.0.0.1:${PORTS.api}`, VITE_USER_POOL_ID: "ap-southeast-2_placeholder", VITE_USER_POOL_CLIENT_ID: "placeholderclientid" },
  });
}

let failed = 0;
for (const [title, journey] of Object.entries(journeys)) {
  if (only && !title.toLowerCase().includes(only.toLowerCase())) continue;
  const startedAt = Date.now();
  // A fresh server each time, so no journey leans on another's data
  const server = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", "./test/register.mjs", join(here, "server.mjs"), String(PORTS.api), String(PORTS.site), siteFolder], {
    cwd: join(webFolder, "../backend"),
    stdio: ["ignore", "pipe", "inherit"],
  });
  const people = [];
  let step = "starting";
  const ask = async (path, body) => (await fetch(`http://127.0.0.1:${PORTS.api}${path}`, { method: "POST", body: JSON.stringify(body ?? {}) })).json();
  try {
    await new Promise((resolve, reject) => {
      let said = "";
      server.stdout.on("data", (chunk) => {
        said += chunk;
        if (said.includes("api ready") && said.includes("site ready")) resolve();
      });
      server.once("exit", (code) => reject(new Error(`The server stopped (${code}). Is port ${PORTS.api} or ${PORTS.site} in use?`)));
    });
    await journey({
      server: ask,
      // Moves the server to this time today in Sydney
      at: (time) => {
        const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Sydney", hour: "2-digit", minute: "2-digit", second: "2-digit" });
        const seconds = (text) => text.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
        const wanted = seconds(`${time}:02`);
        const now = Date.now();
        let shiftSeconds = wanted - seconds(clock.format(now));
        // An hour out when the clocks change between now and then
        shiftSeconds += wanted - seconds(clock.format(now + shiftSeconds * 1000));
        return ask("/__clock", { shiftSeconds });
      },
      step: (words) => (step = words),
      open: async (name, size) => {
        const person = await openBrowser({ name, site: `http://localhost:${PORTS.site}`, ...size });
        people.push(person);
        return person;
      },
    });
    const crash = people.find((person) => person.crashes.length > 0);
    if (crash) throw new Error(`${crash.name}'s page crashed: ${crash.crashes[0]}`);
    console.log(`PASS  ${title} (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);
  } catch (caught) {
    failed += 1;
    console.log(`FAIL  ${title}, while: ${step}\n      ${caught.message}`);
    // Shows on the run's own page on GitHub, without opening the log
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=${title}, while ${step}::${caught.message.replace(/%/g, "%25").replace(/\r?\n/g, "%0A").slice(0, 900)}`);
    for (const person of people) {
      const file = join(work, `${title.replace(/\W+/g, "-")}-${person.name}.png`);
      await person.picture(file).then(() => console.log(`      ${person.name}'s screen: ${file}`), () => {});
    }
  } finally {
    await Promise.all(people.map((person) => person.close().catch(() => {})));
    if (server.exitCode === null) {
      const stopped = new Promise((resolve) => server.once("exit", resolve));
      server.kill();
      await stopped;
    }
  }
}
console.log(failed === 0 ? "All journeys passed" : `${failed} journeys failed`);
process.exit(failed === 0 ? 0 : 1);
