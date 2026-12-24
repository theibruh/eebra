import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { call, dynamo, resetWorld, startServer, stopServer, takeErrors } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";
import { allRoutes } from "./routes-table.ts";

// Slice D: bad input must always get a clear 4xx with a JSON error, never a 500, and never a stack trace or
// personal data in the answer or the logs.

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

describe("error handling", () => {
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

  it("never 500s when one field of a valid body is replaced by odd values", async () => {
    for (const route of allRoutes(world)) {
      const body = route.body;
      if (typeof body !== "object" || body === null) continue;
      for (const key of Object.keys(body)) {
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

  it("answers an unknown address with a JSON 404", async () => {
    for (const [method, path] of [
      ["GET", "/nope"],
      ["GET", "/stores/not-a-store/unknown"],
      ["PUT", "/stores"],
      ["POST", "/me"],
      ["DELETE", "/attention"],
    ] as const) {
      const reply = await call(method, path, { token: world.a.owner.token });
      assert.equal(reply.status, 404, `${method} ${path}`);
      assert.equal(typeof reply.body?.error, "string", `${method} ${path}: ${reply.text.slice(0, 100)}`);
    }
  });

  it("refuses a body over the size limit with 413, not a 500", async () => {
    const reply = await call("POST", "/stores", {
      token: world.a.owner.token,
      rawBody: JSON.stringify({ name: "x".repeat(300_000) }),
    });
    assert.equal(reply.status, 413);
    assert.equal(typeof reply.body?.error, "string");
  });

  it("answers broken JSON with 400 on a route that needs no sign in checks first", async () => {
    const reply = await call("POST", "/stores", { token: world.a.owner.token, rawBody: "{oops" });
    assert.equal(reply.status, 400);
    assert.match(reply.body.error, /JSON/i);
  });

  it("does not leak internals when something truly unexpected fails", async () => {
    dynamo.failNext("QueryCommand", new Error("secret table name eebra-test-table and an internal path /var/task/index.js"));
    const reply = await call("GET", "/stores", { token: world.a.owner.token });
    assert.equal(reply.status, 500);
    assert.deepEqual(reply.body, { error: "Internal server error" });
    assert.ok(!reply.text.includes("secret"));
    // The log keeps the detail for Ibrahim, and holds no request body or token
    const logs = takeErrors();
    assert.equal(logs.length, 1);
    assert.ok(!logs[0]!.includes(world.a.owner.token));
  });

  it("keeps personal details out of the logs when a request fails", async () => {
    dynamo.failNext("TransactWriteCommand", new Error("boom"));
    const reply = await call("POST", `/stores/${world.storeA1}/staff`, {
      token: world.a.owner.token,
      body: { fullName: "Secret Person", dateOfBirth: "1990-02-03", employmentType: "casual", contactEmail: "secret.person@example.com", contactPhone: "0400 000 000" },
    });
    assert.equal(reply.status, 500);
    const logged = takeErrors().join("\n");
    for (const secret of ["Secret Person", "1990-02-03", "secret.person@example.com", "0400 000 000", world.a.owner.token]) {
      assert.ok(!logged.includes(secret), `the log must not hold ${secret}`);
    }
  });
});
