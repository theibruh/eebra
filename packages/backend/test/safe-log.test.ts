import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { describeError } from "../src/safe-log.ts";

describe("describeError", () => {
  it("names the kind of error and never its message", () => {
    const caught = Object.assign(new Error("sam@example.com 2001-02-03"), { name: "ValidationException" });
    assert.equal(describeError(caught), "ValidationException");
    assert.ok(!describeError(caught).includes("sam@"));
  });

  it("adds a string code when there is one", () => {
    assert.equal(describeError(Object.assign(new Error("x"), { code: "ECONNRESET" })), "Error ECONNRESET");
  });

  it("copes with things that are not errors", () => {
    assert.equal(describeError("sam@example.com"), "unknown");
    assert.equal(describeError(null), "unknown");
  });
});
