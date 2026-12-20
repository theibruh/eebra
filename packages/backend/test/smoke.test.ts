import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { call, resetWorld, seedOrg, seedStore, startServer, stopServer, takeErrors } from "./harness.ts";

describe("test kit smoke", () => {
  before(startServer);
  after(stopServer);
  beforeEach(resetWorld);
  afterEach(() => assert.deepEqual(takeErrors(), []));

  it("answers the health check without a token", async () => {
    const reply = await call("GET", "/health");
    assert.equal(reply.status, 200);
    assert.equal(reply.body.status, "ok");
  });

  it("signs in an owner and lists their store", async () => {
    const org = seedOrg();
    const storeId = seedStore(org, { name: "Shop one" });
    const reply = await call("GET", "/stores", { token: org.owner.token });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.stores.length, 1);
    assert.equal(reply.body.stores[0].storeId, storeId);
  });
});
