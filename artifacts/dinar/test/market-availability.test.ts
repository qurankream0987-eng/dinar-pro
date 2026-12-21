import { test } from "node:test";
import assert from "node:assert/strict";
import { currencyName } from "@workspace/global";
import { isMarketAvailable, type Market } from "../src/account/Account";

const base = { isActive: true, status: "LIMITED", priceConfigured: false, unitPriceMinor: 0 } as unknown as Market;

test("market availability follows the server's marketOpen, not the legacy unit price", () => {
  assert.equal(isMarketAvailable({ ...base, marketOpen: true, operationMode: "FULL" }), true);
  assert.equal(isMarketAvailable({ ...base, marketOpen: false, operationMode: "CLOSED" }), false);
  assert.equal(isMarketAvailable({ ...base, priceConfigured: true, unitPriceMinor: 1000 }), true);
  assert.equal(isMarketAvailable(undefined), false);
});

test("currencyName never throws on a code Intl rejects", () => {
  assert.equal(currencyName("JOD"), "دينار أردني");
  assert.equal(currencyName(""), "");
  assert.equal(currencyName("JD"), "JD");
  assert.equal(currencyName(undefined as unknown as string), "");
});
