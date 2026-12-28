import assert from "node:assert/strict";
import { test } from "node:test";
import { certificateState, readCertificates } from "./certificates.ts";

test("a certificate is good through its last day, and warns 30 days before", () => {
  const rsa = (expiresOn: string | null) => certificateState({ name: "RSA", expiresOn }, "2027-01-10");
  assert.equal(rsa("2027-01-09"), "ranOut");
  assert.equal(rsa("2027-01-10"), "soon");
  assert.equal(rsa("2027-02-09"), "soon");
  assert.equal(rsa("2027-02-10"), "fine");
  assert.equal(rsa(null), "fine");
});

test("reads a list, tidies names and refuses anything odd", () => {
  assert.deepEqual(readCertificates([{ name: "  First \n aid ", expiresOn: "2028-02-29" }, { name: "RSA", expiresOn: null }]), {
    ok: true,
    certificates: [{ name: "First aid", expiresOn: "2028-02-29" }, { name: "RSA", expiresOn: null }],
  });
  const bad: unknown[] = [
    null, {}, "RSA", ["RSA"], [null], [{ name: "", expiresOn: null }], [{ name: "x".repeat(41), expiresOn: null }], [{ name: "RSA" }],
    [{ name: "RSA", expiresOn: "2027-02-30" }], [{ name: "RSA", expiresOn: "1999-12-31" }], [{ name: "RSA", expiresOn: "9999-01-01" }],
    [{ name: "RSA", expiresOn: null }, { name: "rsa", expiresOn: null }], [{ name: "RSA", expiresOn: null, number: "123" }],
    Array.from({ length: 11 }, (_, at) => ({ name: `c${at}`, expiresOn: null })),
  ];
  for (const one of bad) assert.equal(readCertificates(one).ok, false, JSON.stringify(one));
});
