import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import { call, dynamo, resetWorld, startServer, stopServer, takeErrors } from "./harness.ts";
import { buildWorld, type World } from "./world.ts";

// Slice D: bad input must always get a clear 4xx with a JSON error, never a 500, and never a stack trace or
// personal data in the answer or the logs. The sweeps over every route are in error-sweeps.ts.

describe("error handling", () => {
  let world: World;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    world = buildWorld();
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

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

  it("says it is busy, not broken, when the table is at its limit", async () => {
    const named = (name: string) => Object.assign(new Error("Throughput exceeds the limit for table eebra-test-table"), { name });
    const cancelled = (...codes: string[]) =>
      new TransactionCanceledException({ message: "Transaction cancelled", $metadata: {}, CancellationReasons: codes.map((Code) => ({ Code })) });
    const cases: [Error, number][] = [
      [named("ThrottlingException"), 503],
      [named("ProvisionedThroughputExceededException"), 503],
      [named("RequestLimitExceeded"), 503],
      [cancelled("None", "ThrottlingError"), 503],
      [cancelled("ProvisionedThroughputExceeded", "TransactionConflict"), 503],
      // Something else was wrong too, so trying again wouldn't help
      [cancelled("ThrottlingError", "ConditionalCheckFailed"), 500],
      [cancelled("None"), 500],
    ];
    for (const [failure, status] of cases) {
      dynamo.failNext("QueryCommand", failure);
      const reply = await call("GET", "/stores", { token: world.a.owner.token });
      assert.equal(reply.status, status, failure.name);
      assert.ok(!reply.text.includes("eebra-test-table"));
      assert.equal(takeErrors().length, 1);
    }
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
