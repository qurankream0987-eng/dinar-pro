/**
 * 12-29 production chat review: tools this release can never run are not offered to the model.
 * Logs showed the dormant checkout review refused eight times after a paid model round each.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { pool } from "@workspace/db";
import { modelToolDefinitions } from "../src/ai/tool-registry";

after(() => pool.end());

const names = () => modelToolDefinitions().map((definition: any) => definition.function?.name ?? definition.name);

test("contact-first with direct orders: no checkout review and no cart tools are offered", () => {
  delete process.env.BDINAR_COMMERCE_MODE;
  process.env.DINAR_DIRECT_ORDERS = "true";
  delete process.env.DINAR_COMMERCE_V2;
  const offered = names();
  for (const name of ["reviewCheckout", "prepareCartChange", "readCart"]) assert.equal(offered.includes(name), false, name);
  for (const name of ["searchListings", "getResource", "compareListings", "prepareInquiryMessage", "readOrders"]) assert.equal(offered.includes(name), true, name);
});

test("the dormant checkout module, when turned on, is offered as before", () => {
  process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
  const offered = names();
  for (const name of ["reviewCheckout", "prepareCartChange", "readCart"]) assert.equal(offered.includes(name), true, name);
  delete process.env.BDINAR_COMMERCE_MODE;
});

test("the commerce v2 cart keeps its cart tools but not the dormant checkout review", () => {
  process.env.DINAR_COMMERCE_V2 = "true";
  process.env.DINAR_DEAL_THREAD = "true";
  const offered = names();
  assert.equal(offered.includes("prepareCartChange"), true);
  assert.equal(offered.includes("readCart"), true);
  assert.equal(offered.includes("reviewCheckout"), false);
  delete process.env.DINAR_COMMERCE_V2;
  delete process.env.DINAR_DEAL_THREAD;
});
