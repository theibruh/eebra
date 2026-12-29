import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resetWorld } from "./harness.ts";
import { buildWorld } from "./world.ts";
import { allRoutes } from "./routes-table.ts";

// The sign in, role, business and bad input sweeps only try the routes in routes-table.ts, so a route missing from it
// would go untested without anyone noticing. This reads the routes out of the source and checks each one is there.

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

function mountsByRouter(): Map<string, string> {
  const mounts = new Map<string, string>();
  for (const [, path, handlers] of source("app.ts").matchAll(/eebraApp\.use\("([^"]+)",\s*([^)]+)\)/g)) {
    for (const name of handlers!.split(",").map((part) => part.trim())) if (name.endsWith("Router")) mounts.set(name, path!);
  }
  // A router split over files mounts the others itself, at the same address
  for (const file of readdirSync(new URL("../src/routes/", import.meta.url))) {
    for (const [, parent, child] of source(`routes/${file}`).matchAll(/^(\w+Router)\.use\((\w+Router)\);/gm)) {
      const path = mounts.get(parent!);
      if (path) mounts.set(child!, path);
    }
  }
  return mounts;
}

test("every route of the API is in the table the security sweeps use", () => {
  resetWorld();
  const table = allRoutes(buildWorld());
  const mounts = mountsByRouter();
  const missing: string[] = [];
  let found = 0;
  for (const file of readdirSync(new URL("../src/routes/", import.meta.url))) {
    for (const [, router, method, path] of source(`routes/${file}`).matchAll(/^(\w+Router)\.(get|post|put|patch|delete)\(\s*"([^"]*)"/gm)) {
      const mount = mounts.get(router!);
      assert.ok(mount, `${router} in ${file} isn't mounted in app.ts`);
      found += 1;
      if (mount === "/health") continue;
      const full = `${mount}${path === "/" ? "" : path}`;
      const shape = new RegExp(`^${full.replace(/:\w+/g, "[^/]+")}$`);
      if (!table.some((route) => route.method === method!.toUpperCase() && shape.test(route.path.split("?")[0]!))) missing.push(`${method!.toUpperCase()} ${full}`);
    }
  }
  assert.ok(found > 60, `only ${found} routes were read from the source`);
  assert.deepEqual(missing, []);
});

test("every router behind a sign in has the check in front of it, and only the kiosk's, Stripe's and /health don't", () => {
  const open = [...source("app.ts").matchAll(/eebraApp\.use\("([^"]+)",\s*([^)]+)\)/g)].filter(([, , handlers]) => handlers!.includes("Router") && !handlers!.trim().startsWith("authGuard")).map(([, path]) => path);
  assert.deepEqual(open, ["/health", "/kiosk", "/stripe/messages"]);
});
