import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { call, dynamo, resetWorld, seedOrg, seedStore, seedTemplate, startServer, stopServer, takeErrors, type Org } from "./harness.ts";

describe("shift templates", () => {
  let org: Org;
  let token: string;
  let storeId: string;
  let base: string;
  before(startServer);
  after(stopServer);
  beforeEach(() => {
    resetWorld();
    org = seedOrg();
    token = org.owner.token;
    storeId = seedStore(org);
    base = `/stores/${storeId}/shift-templates`;
  });
  afterEach(() => assert.deepEqual(takeErrors(), []));

  it("creates a template and works out paid minutes and AM or PM", async () => {
    const reply = await call("POST", base, { token, body: { name: " Open ", startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: 30 } });
    assert.equal(reply.status, 201, reply.text);
    assert.equal(reply.body.name, "Open");
    assert.equal(reply.body.paidMinutes, 450);
    assert.equal(reply.body.crossesMidnight, false);
  });

  it("handles a shift that runs past midnight", async () => {
    const reply = await call("POST", base, { token, body: { name: "Close", startTime: "18:00", endTime: "02:00", unpaidBreakMinutes: 0 } });
    assert.equal(reply.status, 201, reply.text);
    assert.equal(reply.body.crossesMidnight, true);
    assert.equal(reply.body.paidMinutes, 480);
  });

  for (const [label, body] of [
    ["no name", { startTime: "06:00", endTime: "14:00" }],
    ["a blank name", { name: " ", startTime: "06:00", endTime: "14:00" }],
    ["a name over 60 characters", { name: "x".repeat(61), startTime: "06:00", endTime: "14:00" }],
    ["no times", { name: "x" }],
    ["a start that is not a time", { name: "x", startTime: "6am", endTime: "14:00" }],
    ["a start of 24:00", { name: "x", startTime: "24:00", endTime: "14:00" }],
    ["an hour of 25", { name: "x", startTime: "25:00", endTime: "14:00" }],
    ["a minute of 60", { name: "x", startTime: "06:60", endTime: "14:00" }],
    ["the same start and end", { name: "x", startTime: "06:00", endTime: "06:00" }],
    ["a break as long as the shift", { name: "x", startTime: "06:00", endTime: "06:30", unpaidBreakMinutes: 30 }],
    ["a break over 120", { name: "x", startTime: "06:00", endTime: "20:00", unpaidBreakMinutes: 121 }],
    ["a negative break", { name: "x", startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: -5 }],
    ["a fractional break", { name: "x", startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: 2.5 }],
    ["a break that is text", { name: "x", startTime: "06:00", endTime: "14:00", unpaidBreakMinutes: "30" }],
  ] as const) {
    it(`refuses ${label}`, async () => {
      const reply = await call("POST", base, { token, body });
      assert.equal(reply.status, 400, reply.text);
      assert.equal(dynamo.partition(`STORE#${storeId}`, "TEMPLATE#").length, 0);
    });
  }

  it("lists templates earliest start first", async () => {
    seedTemplate(org, storeId, { name: "Late", startTime: "15:00", endTime: "22:00" });
    seedTemplate(org, storeId, { name: "Early", startTime: "06:00", endTime: "14:00" });
    const reply = await call("GET", base, { token });
    assert.deepEqual(reply.body.templates.map((template: { name: string }) => template.name), ["Early", "Late"]);
  });

  it("lists more templates than fit on one page", async () => {
    for (let count = 0; count < 20; count += 1) seedTemplate(org, storeId, { name: `T${count}` });
    const reply = await call("GET", base, { token });
    assert.equal(reply.body.templates.length, 20);
  });

  describe("edit", () => {
    let templateId: string;
    beforeEach(() => {
      templateId = seedTemplate(org, storeId, { startTime: "09:00", endTime: "17:00", unpaidBreakMinutes: 30 });
    });

    it("checks a changed time against the saved ones", async () => {
      const ok = await call("PATCH", `${base}/${templateId}`, { token, body: { endTime: "13:00" } });
      assert.equal(ok.status, 200, ok.text);
      assert.equal(ok.body.paidMinutes, 210);
      const bad = await call("PATCH", `${base}/${templateId}`, { token, body: { endTime: "09:00" } });
      assert.equal(bad.status, 400);
      const short = seedTemplate(org, storeId, { startTime: "09:00", endTime: "10:00", unpaidBreakMinutes: 0 });
      const breakTooLong = await call("PATCH", `${base}/${short}`, { token, body: { unpaidBreakMinutes: 100 } });
      assert.equal(breakTooLong.status, 400, "a 100 minute break in a one hour shift");
    });

    it("renames without reading the times", async () => {
      const reply = await call("PATCH", `${base}/${templateId}`, { token, body: { name: "Renamed" } });
      assert.equal(reply.status, 200);
      assert.equal(reply.body.startTime, "09:00");
    });

    it("refuses empty changes, bad ids, and a template that isn't there", async () => {
      assert.equal((await call("PATCH", `${base}/${templateId}`, { token, body: {} })).status, 400);
      assert.equal((await call("PATCH", `${base}/bad`, { token, body: { name: "x" } })).status, 400);
      const ghost = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
      assert.equal((await call("PATCH", `${base}/${ghost}`, { token, body: { name: "x" } })).status, 404);
      assert.equal((await call("PATCH", `${base}/${ghost}`, { token, body: { endTime: "13:00" } })).status, 404);
      assert.equal(dynamo.partition(`STORE#${storeId}`, `TEMPLATE#${ghost}`).length, 0, "no empty record appeared");
    });

    it("never lets two quick edits leave a shift whose break is longer than the shift", async () => {
      // One edit shortens the shift while another lengthens the break; each is valid against the saved record,
      // but together they are not. The second to land must be refused.
      dynamo.onCommand((command, input) => {
        const update = (input.TransactItems as { Update?: { ExpressionAttributeValues?: Record<string, unknown> } }[] | undefined)?.[0]?.Update;
        if (command === "TransactWriteCommand" && String(update?.ExpressionAttributeValues?.[":value0"]) === "100") {
          const saved = dynamo.get(`STORE#${storeId}`, `TEMPLATE#${templateId}`)!;
          dynamo.put({ ...saved, endTime: "10:00", updatedAt: "2099-01-01T00:00:00.000Z" });
        }
      });
      const reply = await call("PATCH", `${base}/${templateId}`, { token, body: { unpaidBreakMinutes: 100 } });
      assert.equal(reply.status, 409, reply.text);
      const saved = dynamo.get(`STORE#${storeId}`, `TEMPLATE#${templateId}`)!;
      assert.equal(saved.unpaidBreakMinutes, 30);
    });
  });

  it("deletes a template, 404 the second time, and never another store's", async () => {
    const templateId = seedTemplate(org, storeId);
    const other = seedStore(org);
    const foreign = seedTemplate(org, other);
    assert.equal((await call("DELETE", `${base}/${foreign}`, { token })).status, 404);
    assert.ok(dynamo.get(`STORE#${other}`, `TEMPLATE#${foreign}`));
    assert.equal((await call("DELETE", `${base}/${templateId}`, { token })).status, 204);
    assert.equal((await call("DELETE", `${base}/${templateId}`, { token })).status, 404);
  });
});
