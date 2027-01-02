/** The start-up fingerprint of the Connect vault key: stable, equal to the one stored with each secret, never the key. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connectVaultKeyId, decryptConnectSecret, encryptConnectSecret } from "../src/connect/network";

test("the fingerprint names the key that wrote a secret and does not reveal it", () => {
  const key = randomBytes(32).toString("base64"), other = randomBytes(32).toString("base64");
  const stored = encryptConnectSecret("token", "integration", key);
  assert.equal(stored.split(".")[1], connectVaultKeyId(key));
  assert.match(connectVaultKeyId(key)!, /^[0-9a-f]{12}$/);
  assert.notEqual(connectVaultKeyId(key), connectVaultKeyId(other));
  assert.equal(decryptConnectSecret(stored, "integration", key), "token");
  assert.throws(() => decryptConnectSecret(stored, "integration", other));
});

test("a missing or malformed key has no fingerprint", () => {
  assert.equal(connectVaultKeyId(""), undefined);
  assert.equal(connectVaultKeyId('${{secret(43, "abc")}}='), undefined);
});
