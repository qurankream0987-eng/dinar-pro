import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InstallAppCard } from "@/components/InstallAppCard";
import { installableApp, installState, siteWorker } from "@/lib/app-install";

const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)";
const ANDROID = "Mozilla/5.0 (Linux; Android 16)";

test("APP-1: off by default; the card appears only where installing is possible", () => {
  assert.equal(installableApp, false);
  assert.equal(renderToStaticMarkup(<InstallAppCard />), "");
  const state = (over: object) => installState({ app: true, standalone: false, prompt: false, userAgent: ANDROID, touchPoints: 5, ...over });
  assert.equal(state({}), "HIDDEN", "the browser has not offered it");
  assert.equal(state({ prompt: true }), "READY");
  assert.equal(state({ userAgent: PHONE }), "IOS_STEPS");
  assert.equal(state({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" }), "IOS_STEPS", "an iPad names itself a Mac");
  assert.equal(state({ userAgent: PHONE, standalone: true }), "HIDDEN", "already installed");
  assert.equal(state({ app: false, prompt: true }), "HIDDEN");
  assert.match(renderToStaticMarkup(<InstallAppCard state="READY" />), /تثبيت جاسم/);
  assert.match(renderToStaticMarkup(<InstallAppCard state="IOS_STEPS" />), /إضافة إلى الشاشة الرئيسية/);
});

test("APP-2: the manifest names Jassim and its icons exist; notifications use the app's own worker", () => {
  const manifest = JSON.parse(readFileSync("public/app.webmanifest", "utf8"));
  assert.deepEqual([manifest.short_name, manifest.dir, manifest.display, manifest.start_url], ["جاسم", "rtl", "standalone", "/"]);
  for (const icon of manifest.icons) assert.ok(existsSync(`public${icon.src}`), icon.src);
  assert.deepEqual([siteWorker(true), siteWorker(false)], ["/app-sw.js", "/push-sw.js"]);
  assert.match(readFileSync("src/push/pushClient.ts", "utf8"), /register\(siteWorker\(\)/);
  assert.match(readFileSync("public/app-sw.js", "utf8"), /importScripts\("\/push-sw\.js"\)/);
});

test("APP-3: the worker stores built files and the offline page only, never pages or API answers", async () => {
  const handlers: Record<string, (event: any) => void> = {};
  const stored = new Map<string, Response>([["/offline.html", new Response("offline")]]);
  const path = (request: any) => new URL(typeof request === "string" ? request : request.url, "https://jassimai.com").pathname;
  const cache = {
    addAll: async () => {}, match: async (r: any) => stored.get(path(r))?.clone(), put: async (r: any, v: Response) => void stored.set(path(r), v),
    keys: async () => [...stored.keys()].map((url) => ({ url: `https://jassimai.com${url}` })), delete: async (r: any) => stored.delete(path(r)),
  };
  let network: (url: string) => Promise<Response> = async () => new Response("x", { headers: { "content-type": "text/javascript" } });
  let asked = 0;
  const self = { location: { origin: "https://jassimai.com" }, addEventListener: (type: string, run: any) => { handlers[type] = run; }, skipWaiting() {}, clients: { claim() {} }, registration: {} };
  vm.runInNewContext(readFileSync("public/app-sw.js", "utf8"), {
    self, URL, Response, importScripts() {}, caches: { open: async () => cache, match: cache.match, keys: async () => [], delete: async () => true },
    fetch: async (request: any) => { asked += 1; return network(request.url); },
  });
  const go = async (url: string, over: object = {}) => {
    let answer: Promise<Response> | undefined;
    const work: Promise<unknown>[] = [];
    handlers.fetch!({ request: { url: `https://jassimai.com${url}`, method: "GET", mode: "cors", headers: new Headers(), ...over }, respondWith: (r: any) => { answer = r; }, waitUntil: (w: any) => work.push(w) });
    const response = await answer;
    await Promise.all(work);
    return response;
  };
  assert.equal(await go("/api/orders"), undefined, "the API is left to the browser");
  assert.equal(await go("/assets/a.js", { method: "POST" }), undefined);
  await go("/assets/a.js");
  await go("/assets/a.js");
  assert.equal(asked, 1, "the second load is from the device");
  await go("/orders", { mode: "navigate" });
  assert.equal(stored.has("/orders"), false);
  network = async () => new Response("<html>", { headers: { "content-type": "text/html" } });
  await go("/assets/gone.js");
  assert.equal(stored.has("/assets/gone.js"), false, "a page sent in place of a file is not kept");
  network = async () => { throw new TypeError("offline"); };
  assert.equal(await (await go("/orders", { mode: "navigate" }))!.text(), "offline");
  network = async () => new Response("x", { headers: { "content-type": "text/javascript" } });
  for (let i = 0; i < 160; i += 1) await go(`/assets/f${i}.js`);
  assert.equal([...stored.keys()].filter((key) => key.startsWith("/assets/")).length, 150);
  assert.ok(stored.has("/offline.html"));
});

test("APP-HOME: the welcome screen's round button shows only where Jassim can be installed", async () => {
  const { InstallAppButton } = await import("../src/components/InstallAppCard");
  const draw = (state: "HIDDEN" | "READY" | "IOS_STEPS") => renderToStaticMarkup(<InstallAppButton state={state} />);
  assert.equal(draw("HIDDEN"), "");
  for (const state of ["READY", "IOS_STEPS"] as const) assert.match(draw(state), /ثبّت جاسم كتطبيق/);
  const installed = installState({ app: true, standalone: false, prompt: true, userAgent: ANDROID, touchPoints: 5, installed: true });
  assert.equal(installed, "HIDDEN", "installed on this device: no button, even if the browser offers it again");
  assert.equal(installState({ app: true, standalone: false, prompt: false, userAgent: PHONE, touchPoints: 5, installed: true }), "HIDDEN", "«أضفته» on an iPhone");
  const css = readFileSync("src/pages/PremiumMaterials.css", "utf8");
  assert.doesNotMatch(css, /\.home-install\s*\{[^}]*position:\s*absolute/u, "in the page flow, not floating over the corner");
  assert.doesNotMatch(css, /\.home-install\s*\{\s*display:\s*none/u, "shown on wide screens too");
});
