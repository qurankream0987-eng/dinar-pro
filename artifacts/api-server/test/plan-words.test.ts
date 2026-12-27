/** The person's own plan, asked in everyday words, is read from the server and never left to the model. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import { account, request, server } from "./ads-harness";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
after(async () => {
  server.close();
  await pool.end();
});

test("PW-01 «باقتي» in its many forms shows the plan card; other people's plans and goods do not", async () => {
  const user = await account("plan-words");
  const say = async (message: string) => {
    const id = (await request("/ai/conversations", "POST", {}, user.cookie)).data.id as string;
    await request(`/ai/conversations/${id}/turns`, "POST", { message, idempotencyKey: randomUUID() }, user.cookie);
    return JSON.stringify((await request(`/ai/conversations/${id}`, "GET", undefined, user.cookie)).data);
  };
  for (const said of ["باقتي", "شو باقتي؟", "ما هي باقتي الحالية؟", "اشتراكي", "أنا على أي باقة؟", "بأي باقة أنا مشترك؟", "شو خطتي الحالية"])
    assert.match(await say(said), /أنت على الباقة المجانية/u, said);
  for (const said of ["باقة ورد", "بدي باقة إنترنت", "شو خطتي للسفر"]) assert.doesNotMatch(await say(said), /أنت على الباقة المجانية/u, said);
});
