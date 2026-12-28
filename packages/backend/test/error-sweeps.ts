import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { call, resetWorld, startServer, stopServer, takeErrors } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";
import { allRoutes } from "./routes-table.ts";

// The long bad input sweeps over every route, each run by a small test file of its own so they go side by side
// (every test file is its own process with its own in memory table). See errors.test.ts for the short ones.

const JUNK_BODIES: { label: string; raw: string; contentType?: string }[] = [
  { label: "broken JSON", raw: "{not json" },
  { label: "empty text with JSON header", raw: "" },
  { label: "a bare number", raw: "5" },
  { label: "a bare string", raw: '"hello"' },
  { label: "null", raw: "null" },
  { label: "an array", raw: "[1,2,3]" },
  { label: "an array of objects", raw: '[{"name":"x"}]' },
  { label: "deep nesting", raw: `${"[".repeat(500)}${"]".repeat(500)}` },
  { label: "JSON sent as plain text", raw: '{"name":"x"}', contentType: "text/plain" },
  { label: "form encoded", raw: "name=x&templateId=y", contentType: "application/x-www-form-urlencoded" },
  { label: "a prototype pollution try", raw: '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}' },
  { label: "unicode junk", raw: '{"name":"\\u0000\\ud83d\\udca5","email":"\\u202e"}' },
];

const JUNK_VALUES: unknown[] = [
  null,
  true,
  false,
  0,
  -1,
  1.5,
  9007199254740993,
  "",
  "   ",
  "x".repeat(5000),
  "<script>alert(1)</script>",
  "\u0000",
  "💥",
  [],
  [[]],
  ["a"],
  {},
  { a: 1 },
  { __proto__: { polluted: true } },
];

const JUNK_SEGMENTS = ["%00", "..%2F..%2Fetc", "x".repeat(300), "null", "undefined", "__proto__", "constructor", "%E0%A4%A", "%20", "a%2Fb"];

export function oddBodySweep(): void {
  describe("odd bodies", () => {
    let world: World;
    before(startServer);
    after(stopServer);
    beforeEach(() => {
      resetWorld();
      world = buildWorld();
    });
    afterEach(() => assert.deepEqual(takeErrors(), []));

    it("answers broken or odd bodies on every route with a 4xx and a JSON error", async () => {
      for (const route of allRoutes(world)) {
        if (route.method === "GET" || route.method === "DELETE") continue;
        for (const junk of JUNK_BODIES) {
          resetWorld();
          world = buildWorld();
          const fresh = allRoutes(world).find((candidate) => candidate.label === route.label)!;
          const reply = await call(fresh.method, fresh.path, {
            token: world.a.owner.token,
            rawBody: junk.raw,
            headers: { "content-type": junk.contentType ?? "application/json" },
          });
          assert.ok(reply.status < 500, `${route.label} with ${junk.label} gave ${reply.status}: ${reply.text.slice(0, 200)}`);
          if (reply.status >= 400) {
            assert.equal(typeof reply.body?.error, "string", `${route.label} with ${junk.label} gave a non JSON error: ${reply.text.slice(0, 200)}`);
            assert.ok(!/at .*\.(ts|js):\d+/.test(reply.text), "no stack trace in the answer");
          }
        }
      }
      assert.equal(({} as Record<string, unknown>).polluted, undefined, "the prototype was not polluted");
    });
  });
}

// Every field of every body, shared out: part 0 to parts minus 1, one test file each
export function oddValueSweep(part: number, parts: number): void {
  describe("odd values", () => {
    let world: World;
    before(startServer);
    after(stopServer);
    beforeEach(() => {
      resetWorld();
      world = buildWorld();
    });
    afterEach(() => assert.deepEqual(takeErrors(), []));

    it(`never 500s when one field of a valid body is replaced by odd values (part ${part + 1} of ${parts})`, async () => {
      let fieldNumber = 0;
      for (const route of allRoutes(world)) {
        const body = route.body;
        if (typeof body !== "object" || body === null) continue;
        for (const key of Object.keys(body)) {
          fieldNumber += 1;
          if (fieldNumber % parts !== part) continue;
          for (const junk of JUNK_VALUES) {
            resetWorld();
            world = buildWorld();
            const fresh = allRoutes(world).find((candidate) => candidate.label === route.label)!;
            const changed = { ...(fresh.body as Record<string, unknown>), [key]: junk };
            const reply = await call(fresh.method, fresh.path, { token: world.a.owner.token, body: changed });
            const shown = JSON.stringify(junk)?.slice(0, 40);
            assert.ok(reply.status < 500, `${route.label} with ${key}=${shown} gave ${reply.status}: ${reply.text.slice(0, 200)}`);
            if (reply.status >= 400) assert.equal(typeof reply.body?.error, "string", `${route.label} ${key}=${shown}: ${reply.text.slice(0, 120)}`);
          }
        }
      }
      assert.deepEqual(takeErrors(), []);
    });
  });
}

export function oddAddressSweep(): void {
  describe("odd addresses", () => {
    let world: World;
    before(startServer);
    after(stopServer);
    beforeEach(() => {
      resetWorld();
      world = buildWorld();
    });
    afterEach(() => assert.deepEqual(takeErrors(), []));

    it("never 500s when an id in the address is odd", async () => {
      for (const route of allRoutes(world)) {
        const segments = route.path.split("?")[0]!.split("/");
        for (let index = 1; index < segments.length; index += 1) {
          // Only the id like parts are worth replacing
          if (!/^[0-9A-HJKMNP-TV-Z]{26}$|^[0-9a-f-]{36}$|^\d{4}-\d{2}-\d{2}$/.test(segments[index]!)) continue;
          for (const junk of JUNK_SEGMENTS) {
            resetWorld();
            world = buildWorld();
            const fresh = allRoutes(world).find((candidate) => candidate.label === route.label)!;
            const parts = fresh.path.split("?");
            const freshSegments = parts[0]!.split("/");
            freshSegments[index] = junk;
            const path = freshSegments.join("/") + (parts[1] ? `?${parts[1]}` : "");
            const reply = await call(fresh.method, path, { token: world.a.owner.token, body: fresh.body });
            assert.ok(reply.status < 500, `${route.label} with ${junk} at ${index} gave ${reply.status}: ${reply.text.slice(0, 200)}`);
          }
        }
      }
    });
  });
}
