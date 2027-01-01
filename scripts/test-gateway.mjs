/*
 * Download-link gateway tests.
 *
 * Spawns real server processes (local JSON driver) on ephemeral ports with a
 * throwaway storage dir. Covers:
 *   - slug generation / uniqueness / reserved slugs
 *   - verify-captcha: dev mode, valid Turnstile (fake siteverify), invalid,
 *     missing token, missing slug, inactive slug
 *   - click counting and reset
 *   - verification cookie + /:slug/go redirect
 *   - destination never leaked in public HTML / /api/settings
 *   - studio CRUD auth (401/403 without cookie/CSRF)
 *   - /api/settings smartlink list
 *   - AdBlock flag throttle logic
 *   - gateway HTML ad slots (nothing rendered when unconfigured)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  generateSlug,
  generateUniqueSlug,
  isReservedGatewaySlug,
  isUsableGatewaySlug,
  parseSmartlinkUrls,
  shouldShowAdBlockModal,
  detectAdBlock,
  resolveGatewayDestination,
  ADBLOCK_PERIOD_MS,
} from "../shared/gateway.mjs";
import {
  createGatewayService,
  signVerifyToken,
  verifyVerifyToken,
  parseCookieHeader,
  validateSettingsPatch,
  verifyTurnstileToken,
} from "../server/gateway.mjs";
import { createStorage } from "../server/storage.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STARTUP_TIMEOUT_MS = 15000;
const TEST_ADMIN_PASSWORD = "test-admin-password-gw";

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function startServer({ env = {} } = {}) {
  const port = await freePort();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "coswaifus-gw-test-"));
  const storageDir = path.join(root, "storage");
  const clean = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("COSWAIFUS_") && !key.startsWith("UMBRA_") && key !== "PORT") clean[key] = value;
  }
  for (const key of ["TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY", "TURNSTILE_VERIFY_URL", "GATEWAY_BASE_URL"]) {
    delete clean[key];
  }
  const child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: REPO_ROOT,
    env: {
      ...clean,
      PORT: String(port),
      COSWAIFUS_STORAGE_DIR: storageDir,
      COSWAIFUS_BACKUP_ENABLED: "0",
      COSWAIFUS_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  let exited = false;
  const exitPromise = new Promise((resolve) => child.once("exit", () => ((exited = true), resolve())));
  const server = {
    port,
    base: `http://127.0.0.1:${port}`,
    storage: storageDir,
    child,
    log: () => output,
    async stop() {
      if (!exited) {
        child.kill("SIGTERM");
        const timer = setTimeout(() => !exited && child.kill("SIGKILL"), 5000);
        await exitPromise;
        clearTimeout(timer);
      }
      await fs.rm(root, { recursive: true, force: true });
    },
  };
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline && !exited) {
    try {
      const res = await fetch(`${server.base}/api/health`);
      if (res.ok) return server;
    } catch {
      /* not ready */
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  await server.stop();
  throw new Error(`server did not become ready on port ${port}\n${output}`);
}

async function login(server) {
  const res = await fetch(`${server.base}/api/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
  });
  const json = await res.json();
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie")];
  const cookie = cookies
    .filter(Boolean)
    .map((raw) => raw.split(";")[0])
    .find((pair) => pair.startsWith("coswaifus_admin=") || pair.startsWith("umbra_admin="));
  return { cookie, csrf: json.csrfToken };
}

function adminHeaders(auth, extra = {}) {
  return { cookie: auth.cookie, "x-coswaifus-csrf": auth.csrf, "content-type": "application/json", ...extra };
}

async function createLink(server, auth, body) {
  const res = await fetch(`${server.base}/api/gateway/links`, {
    method: "POST",
    headers: adminHeaders(auth),
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

/* ------------------------------------------------------------------ */
/* Pure helpers                                                        */
/* ------------------------------------------------------------------ */

test("slug generation: 6-8 chars, lowercase alnum, uniqueness, reserved skipped", async () => {
  for (let i = 0; i < 200; i += 1) {
    const slug = generateSlug();
    assert.match(slug, /^[a-z0-9]{6,8}$/);
  }
  assert.equal(generateSlug({ length: 8 }).length, 8);
  assert.throws(() => generateSlug({ length: 4 }), RangeError);
  assert.throws(() => generateSlug({ length: 9 }), RangeError);

  const taken = new Set(["aaaaaa", "aaaaab"]);
  let seq = 0;
  const unique = await generateUniqueSlug({
    isTaken: (candidate) => taken.has(candidate),
    random: () => {
      seq += 1;
      return seq <= 2 ? 0 : 0.5;
    },
  });
  assert.ok(!taken.has(unique));
  assert.match(unique, /^[a-z0-9]{6,8}$/);

  // A random function that always returns 0 would spell "aaaaaa"; a taken
  // candidate forces a retry, and reserved slugs are skipped by the helper.
  const allTaken = await generateUniqueSlug({ random: () => 0.5, isTaken: (c) => c === "gggggg" });
  assert.notEqual(allTaken, "gggggg");
  assert.ok(isReservedGatewaySlug("studio"));
  assert.ok(isReservedGatewaySlug("api"));
  assert.ok(!isUsableGatewaySlug("studio"));
  assert.ok(isUsableGatewaySlug("abc123"));
  assert.ok(!isUsableGatewaySlug("ab"));
  assert.ok(!isUsableGatewaySlug("abc-def"));
  assert.ok(!isUsableGatewaySlug("ABCDEF"));
});

test("smartlink parsing + settings patch validation", () => {
  assert.deepEqual(parseSmartlinkUrls("https://a.test/x\n\nhttps://b.test/y\nhttps://a.test/x\nnot-a-url"), [
    "https://a.test/x",
    "https://b.test/y",
  ]);
  const ok = validateSettingsPatch({
    global_smartlink_url: "https://a.test/x\nhttps://b.test/y",
    ad_banner_728x90: "abc123key",
    ad_native: "https://ads.test/native.js",
    adblock_modal_text: "Matikan adblock ya.",
  });
  assert.equal(ok.global_smartlink_url, "https://a.test/x\nhttps://b.test/y");
  assert.equal(ok.ad_banner_728x90, "abc123key");
  assert.throws(() => validateSettingsPatch({ global_smartlink_url: "javascript:alert(1)" }), /smartlink/);
  assert.throws(() => validateSettingsPatch({ ad_banner_728x90: "bad value with spaces" }), /kunci iklan/);
  assert.throws(() => validateSettingsPatch({ ad_native: "javascript:alert(1)" }), /URL script/);
  assert.throws(() => validateSettingsPatch({ adblock_modal_text: "   " }), /kosong/);
});

test("signed verification token: valid, wrong slug/destination, expired", () => {
  const secret = "test-secret";
  const now = 1_800_000_000;
  const token = signVerifyToken(secret, "abc123", "https://dest.test/file", now + 3600);
  assert.equal(verifyVerifyToken(secret, token, { slug: "abc123", destination: "https://dest.test/file", nowSeconds: now }), true);
  assert.equal(verifyVerifyToken(secret, token, { slug: "zzz999", destination: "https://dest.test/file", nowSeconds: now }), false);
  assert.equal(verifyVerifyToken(secret, token, { slug: "abc123", destination: "https://other.test/x", nowSeconds: now }), false);
  assert.equal(verifyVerifyToken("other-secret", token, { slug: "abc123", destination: "https://dest.test/file", nowSeconds: now }), false);
  assert.equal(verifyVerifyToken(secret, token, { slug: "abc123", destination: "https://dest.test/file", nowSeconds: now + 3601 }), false);
  assert.equal(verifyVerifyToken(secret, "garbage", { slug: "abc123", destination: "https://dest.test/file", nowSeconds: now }), false);
  const parsedCookies = parseCookieHeader("a=1; gw_verified_abc123=x%2Ey; q=v");
  assert.equal(parsedCookies.a, "1");
  assert.equal(parsedCookies.gw_verified_abc123, "x.y");
  assert.equal(parsedCookies.q, "v");
});

test("VIP destination resolver: prefers vip_direct_url when isVip", () => {
  const link = { destination_url: "https://dest.test/a", vip_direct_url: "https://vip.test/b" };
  assert.equal(resolveGatewayDestination(link), "https://dest.test/a");
  assert.equal(resolveGatewayDestination(link, { isVip: true }), "https://vip.test/b");
  assert.equal(resolveGatewayDestination({ destination_url: "https://dest.test/a" }, { isVip: true }), "https://dest.test/a");
  assert.equal(resolveGatewayDestination(null), null);
});

test("AdBlock throttle logic + probe timeout", async () => {
  const now = 1_800_000_000_000;
  assert.equal(shouldShowAdBlockModal({ now, lastShownAt: null }), true);
  assert.equal(shouldShowAdBlockModal({ now, lastShownAt: "" }), true);
  assert.equal(shouldShowAdBlockModal({ now, lastShownAt: "0" }), true);
  assert.equal(shouldShowAdBlockModal({ now, lastShownAt: String(now - 1000) }), false);
  assert.equal(shouldShowAdBlockModal({ now, lastShownAt: String(now - ADBLOCK_PERIOD_MS) }), true);
  assert.equal(shouldShowAdBlockModal({ now, lastShownAt: String(now + 5000) }), true);

  assert.equal(await detectAdBlock({ fetchImpl: async () => ({ ok: true }), timeoutMs: 50 }), false);
  assert.equal(await detectAdBlock({ fetchImpl: async () => { throw new Error("blocked"); }, timeoutMs: 50 }), true);
  assert.equal(await detectAdBlock({ fetchImpl: () => new Promise(() => {}), timeoutMs: 30 }), true);
  assert.equal(await detectAdBlock({ fetchImpl: null }), false);
});

test("Turnstile verifier: dev mode, valid, invalid, missing, network error", async () => {
  assert.deepEqual(await verifyTurnstileToken({ secret: "", token: "" }), { success: true, devMode: true });
  assert.equal((await verifyTurnstileToken({ secret: "s", token: "" })).success, false);
  assert.equal((await verifyTurnstileToken({ secret: "s", token: "  " })).success, false);

  let seenBody = "";
  const okFetch = async (_url, init) => {
    seenBody = String(init.body);
    return { ok: true, json: async () => ({ success: true }) };
  };
  assert.equal((await verifyTurnstileToken({ secret: "s", token: "tok", remoteip: "1.2.3.4", fetchImpl: okFetch })).success, true);
  assert.match(seenBody, /secret=s/);
  assert.match(seenBody, /response=tok/);
  assert.match(seenBody, /remoteip=1.2.3.4/);

  const badFetch = async () => ({ ok: true, json: async () => ({ success: false, "error-codes": ["invalid-input-response"] }) });
  const bad = await verifyTurnstileToken({ secret: "s", token: "tok", fetchImpl: badFetch });
  assert.equal(bad.success, false);
  assert.deepEqual(bad.errorCodes, ["invalid-input-response"]);

  const downFetch = async () => { throw new Error("offline"); };
  assert.equal((await verifyTurnstileToken({ secret: "s", token: "tok", fetchImpl: downFetch })).errorCodes[0], "network_error");
});

/* ------------------------------------------------------------------ */
/* Storage driver (local) gateway service unit tests                   */
/* ------------------------------------------------------------------ */

test("local storage driver: gateway links + settings persistence", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "coswaifus-gw-storage-"));
  try {
    const storage = createStorage(dir);
    await storage.init();
    await storage.load();
    const service = createGatewayService({ storage, env: {}, secret: "fixed-secret" });

    const created = await service.createLink({ destination_url: "https://dest.test/one", target_label: "TeraBox" });
    assert.match(created.slug, /^[a-z0-9]{6,8}$/);
    assert.equal(created.click_count, 0);
    assert.equal(created.is_active, true);

    const again = await service.createLink({ destination_url: "https://dest.test/two" });
    assert.notEqual(again.slug, created.slug);

    // Explicit slug + duplicate conflict
    const manual = await createLinkManual(service, "mycode1", "https://dest.test/three");
    assert.equal(manual.slug, "mycode1");
    await assert.rejects(() => createLinkManual(service, "mycode1", "https://dest.test/x"), /sudah dipakai/);

    // Update + click increment + reset + delete
    const updated = await service.updateLink(created.slug, { target_label: "Gofile", is_active: false });
    assert.equal(updated.target_label, "Gofile");
    assert.equal(updated.is_active, false);
    await assert.rejects(() => service.verifyCaptcha({ slug: created.slug, token: "" }), /tidak aktif/);
    await service.updateLink(created.slug, { is_active: true });
    const verified = await service.verifyCaptcha({ slug: created.slug, token: "" });
    assert.equal(verified.url, "https://dest.test/one");
    assert.equal(verified.click_count, 1);
    assert.equal((await service.verifyCaptcha({ slug: created.slug, token: "" })).click_count, 2);
    assert.equal((await service.resetClicks(created.slug)).click_count, 0);

    // Settings round-trip
    const saved = await service.updateSettings({
      global_smartlink_url: "https://smart.test/1\nhttps://smart.test/2",
      ad_banner_300x250: "key300x250",
    });
    assert.equal(saved.global_smartlink_url, "https://smart.test/1\nhttps://smart.test/2");
    const publicSettings = await service.getPublicSettings();
    assert.deepEqual(publicSettings.smartlink_urls, ["https://smart.test/1", "https://smart.test/2"]);
    assert.equal(publicSettings.ad_banner_300x250, undefined, "public settings never expose ad keys");

    await service.deleteLink(manual.slug);
    assert.equal(await service.getLink(manual.slug), null);

    // Persistence: a fresh storage instance reads the same gateway.json
    const reloaded = createStorage(dir);
    await reloaded.init();
    await reloaded.load();
    assert.equal((await reloaded.listLinks()).length, 2);
    assert.equal((await reloaded.getSettings()).global_smartlink_url, "https://smart.test/1\nhttps://smart.test/2");
    const onDisk = JSON.parse(await fs.readFile(path.join(dir, "gateway.json"), "utf8"));
    assert.equal(onDisk.links.length, 2);
    assert.equal(onDisk.settings.ad_banner_300x250, "key300x250");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function createLinkManual(service, slug, destination_url) {
  return service.createLink({ slug, destination_url });
}

/* ------------------------------------------------------------------ */
/* HTTP integration (local driver)                                     */
/* ------------------------------------------------------------------ */

test("gateway HTTP flow: studio CRUD auth, verify (dev mode), go redirect, settings", async () => {
  const server = await startServer();
  try {
    const auth = await login(server);
    assert.ok(auth.cookie, `login cookie missing\n${server.log()}`);

    // --- auth gates ---
    assert.equal((await fetch(`${server.base}/api/gateway/links`)).status, 401);
    assert.equal((await fetch(`${server.base}/api/gateway/settings`)).status, 401);
    const noCsrf = await fetch(`${server.base}/api/gateway/links`, {
      method: "POST",
      headers: { cookie: auth.cookie, "content-type": "application/json" },
      body: JSON.stringify({ destination_url: "https://dest.test/x" }),
    });
    assert.equal(noCsrf.status, 403);
    assert.equal((await noCsrf.json()).error.code, "csrf_required");
    const badToken = await fetch(`${server.base}/api/gateway/links`, {
      method: "POST",
      headers: { authorization: "Bearer wrong", "content-type": "application/json" },
      body: JSON.stringify({ destination_url: "https://dest.test/x" }),
    });
    assert.equal(badToken.status, 401);

    // --- create via studio API ---
    const created = await createLink(server, auth, {
      destination_url: "https://dest.test/secret-file.zip",
      target_label: "TeraBox",
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const slug = created.json.slug;
    assert.match(slug, /^[a-z0-9]{6,8}$/);
    assert.equal(created.json.click_count, 0);

    const invalid = await createLink(server, auth, { destination_url: "javascript:alert(1)" });
    assert.equal(invalid.status, 400);
    const taken = await createLink(server, auth, { destination_url: "https://dest.test/y", slug });
    assert.equal(taken.status, 409);

    // --- list ---
    const list = await fetch(`${server.base}/api/gateway/links`, { headers: adminHeaders(auth) });
    assert.equal(list.status, 200);
    const links = await list.json();
    assert.equal(links.length, 1);
    assert.equal(links[0].slug, slug);

    // --- public gateway page: no destination leak ---
    const page = await fetch(`${server.base}/${slug}`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /text\/html/);
    const html = await page.text();
    assert.match(html, /Menyiapkan tautan unduhan/);
    assert.match(html, /gw-countdown/);
    assert.match(html, /"countdownSeconds":15/);
    assert.match(html, /"captchaRequired":false/);
    assert.match(html, /gw-dev-note/);
    assert.ok(!html.includes("dest.test"), "destination must never appear in public HTML");
    assert.ok(!html.includes("secret-file.zip"));
    // No ad slots rendered when nothing is configured
    assert.ok(!html.includes("data-gw-ad"), "no ad slots when unconfigured");
    // CSP allows Turnstile
    assert.match(page.headers.get("content-security-policy"), /challenges\.cloudflare\.com/);

    // assets served
    assert.equal((await fetch(`${server.base}/gateway-assets/gateway.js`)).status, 200);
    assert.equal((await fetch(`${server.base}/gateway-assets/gateway.css`)).status, 200);

    // --- verify-captcha dev mode: missing token is accepted when no secret ---
    const verify = await fetch(`${server.base}/api/verify-captcha`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, token: "" }),
    });
    assert.equal(verify.status, 200);
    const verified = await verify.json();
    assert.equal(verified.url, "https://dest.test/secret-file.zip");
    assert.equal(verified.dev_mode, true);
    assert.equal(verified.verified, true);
    assert.equal(verified.click_count, 1);
    assert.deepEqual(verified.smartlink_urls, []);
    assert.equal(verified.cookie_max_age, 3600);
    assert.ok(verified.verify_token);
    const setCookie = verify.headers.getSetCookie().find((c) => c.startsWith(`gw_verified_${slug}=`));
    assert.ok(setCookie, "signed verification cookie must be set");
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Max-Age=3600/i);
    assert.match(setCookie, /SameSite=Lax/i);
    const cookiePair = setCookie.split(";")[0];

    // --- click counting ---
    await fetch(`${server.base}/api/verify-captcha`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, token: "anything" }),
    });
    const afterTwo = await (await fetch(`${server.base}/api/gateway/links`, { headers: adminHeaders(auth) })).json();
    assert.equal(afterTwo[0].click_count, 2);

    // --- go redirect: without cookie -> back to gateway ---
    const goNoCookie = await fetch(`${server.base}/${slug}/go`, { redirect: "manual" });
    assert.equal(goNoCookie.status, 302);
    assert.equal(goNoCookie.headers.get("location"), `/${slug}`);

    // tampered cookie -> back to gateway
    const goBadCookie = await fetch(`${server.base}/${slug}/go`, {
      redirect: "manual",
      headers: { cookie: `gw_verified_${slug}=tampered.value.here.sig` },
    });
    assert.equal(goBadCookie.status, 302);
    assert.equal(goBadCookie.headers.get("location"), `/${slug}`);

    // with cookie -> destination
    const goOk = await fetch(`${server.base}/${slug}/go`, {
      redirect: "manual",
      headers: { cookie: cookiePair },
    });
    assert.equal(goOk.status, 302);
    assert.equal(goOk.headers.get("location"), "https://dest.test/secret-file.zip");

    // token query parameter also works
    const goToken = await fetch(`${server.base}/${slug}/go?token=${encodeURIComponent(verified.verify_token)}`, {
      redirect: "manual",
    });
    assert.equal(goToken.status, 302);
    assert.equal(goToken.headers.get("location"), "https://dest.test/secret-file.zip");

    // --- error cases ---
    const missingSlug = await fetch(`${server.base}/api/verify-captcha`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "" }),
    });
    assert.equal(missingSlug.status, 400);
    const unknownSlug = await fetch(`${server.base}/api/verify-captcha`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "zzzz99", token: "" }),
    });
    assert.equal(unknownSlug.status, 404);
    assert.equal((await unknownSlug.json()).error.code, "link_not_found");
    const badSlugFormat = await fetch(`${server.base}/api/verify-captcha`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "ab", token: "" }),
    });
    assert.equal(badSlugFormat.status, 400);

    // --- /api/settings (public, no destination data) ---
    const settings0 = await fetch(`${server.base}/api/settings`);
    assert.equal(settings0.status, 200);
    assert.deepEqual((await settings0.json()).smartlink_urls, []);
    assert.equal((await fetch(`${server.base}/api/settings`)).headers.get("cache-control"), "no-store");

    // --- update settings via studio (smartlinks + ad keys + modal text) ---
    const patch = await fetch(`${server.base}/api/gateway/settings`, {
      method: "PATCH",
      headers: adminHeaders(auth),
      body: JSON.stringify({
        global_smartlink_url: "https://smart.test/1\nhttps://smart.test/2",
        ad_banner_728x90: "testkey728",
        ad_native: "https://ads.test/native.js",
        adblock_modal_text: "Mohon matikan AdBlock.",
      }),
    });
    assert.equal(patch.status, 200, await patch.text());
    const settingsAfter = await (await fetch(`${server.base}/api/settings`)).json();
    assert.deepEqual(settingsAfter.smartlink_urls, ["https://smart.test/1", "https://smart.test/2"]);

    const adminState = await (await fetch(`${server.base}/api/gateway/settings`, { headers: adminHeaders(auth) })).json();
    assert.equal(adminState.settings.ad_banner_728x90, "testkey728");
    assert.equal(adminState.settings.adblock_modal_text, "Mohon matikan AdBlock.");
    assert.equal(adminState.captcha.devMode, true);
    assert.equal(adminState.captcha.required, false);

    // public page now renders the configured ad slots only
    const html2 = await (await fetch(`${server.base}/${slug}`)).text();
    assert.match(html2, /data-gw-ad="banner"[^>]*data-gw-key="testkey728"/);
    assert.match(html2, /data-gw-ad="script"[^>]*data-gw-url="https:\/\/ads\.test\/native\.js"/);
    assert.match(html2, /Mohon matikan AdBlock\./);
    assert.match(html2, /"adsConfigured":true/);
    const csp2 = (await fetch(`${server.base}/${slug}`)).headers.get("content-security-policy");
    assert.match(csp2, /highperformanceformat\.com/);
    assert.match(csp2, /ads\.test/);

    // verify response now includes smartlinks
    const verify2 = await (await fetch(`${server.base}/api/verify-captcha`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, token: "" }),
    })).json();
    assert.deepEqual(verify2.smartlink_urls, ["https://smart.test/1", "https://smart.test/2"]);

    // --- update link: deactivate -> gateway 410 + verify rejects ---
    const off = await fetch(`${server.base}/api/gateway/links/${slug}`, {
      method: "PATCH",
      headers: adminHeaders(auth),
      body: JSON.stringify({ is_active: false, target_label: "Gofile" }),
    });
    assert.equal(off.status, 200);
    assert.equal((await off.json()).is_active, false);
    assert.equal((await fetch(`${server.base}/${slug}`)).status, 410);
    const inactiveVerify = await fetch(`${server.base}/api/verify-captcha`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, token: "" }),
    });
    assert.equal(inactiveVerify.status, 410);
    assert.equal((await inactiveVerify.json()).error.code, "link_inactive");
    // deactivated link's go also falls back to gateway
    const goInactive = await fetch(`${server.base}/${slug}/go`, { redirect: "manual", headers: { cookie: cookiePair } });
    assert.equal(goInactive.headers.get("location"), `/${slug}`);

    // --- reset clicks + delete ---
    const reset = await fetch(`${server.base}/api/gateway/links/${slug}/reset-clicks`, {
      method: "POST",
      headers: adminHeaders(auth),
    });
    assert.equal(reset.status, 200);
    assert.equal((await reset.json()).click_count, 0);

    const del = await fetch(`${server.base}/api/gateway/links/${slug}`, {
      method: "DELETE",
      headers: adminHeaders(auth),
    });
    assert.equal(del.status, 200);
    assert.equal((await fetch(`${server.base}/${slug}`)).status, 404);
    assert.equal((await fetch(`${server.base}/api/verify-captcha`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, token: "" }),
    })).status, 404);
    assert.equal((await fetch(`${server.base}/api/gateway/links/${slug}`, {
      method: "PATCH",
      headers: adminHeaders(auth),
      body: JSON.stringify({ is_active: true }),
    })).status, 404);

    // existing SPA routes are not swallowed by the gateway handler
    const studio = await fetch(`${server.base}/studio`, { redirect: "manual" });
    assert.notEqual(studio.status, 404);
    assert.ok(!/Menyiapkan tautan unduhan/.test(await studio.text()));
  } finally {
    await server.stop();
  }
});

/* ------------------------------------------------------------------ */
/* HTTP integration (Turnstile required, fake siteverify)              */
/* ------------------------------------------------------------------ */

test("gateway HTTP flow with Turnstile: valid, invalid and missing tokens", async () => {
  let siteverifyCalls = 0;
  let lastForm = "";
  const siteverify = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      siteverifyCalls += 1;
      lastForm = Buffer.concat(chunks).toString("utf8");
      const params = new URLSearchParams(lastForm);
      const token = params.get("response");
      const secretOk = params.get("secret") === "test-turnstile-secret";
      const body = token === "good-token" && secretOk
        ? { success: true }
        : { success: false, "error-codes": ["invalid-input-response"] };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => siteverify.listen(0, "127.0.0.1", resolve));
  const siteverifyUrl = `http://127.0.0.1:${siteverify.address().port}/siteverify`;

  const server = await startServer({
    env: {
      TURNSTILE_SITE_KEY: "test-site-key",
      TURNSTILE_SECRET_KEY: "test-turnstile-secret",
      TURNSTILE_VERIFY_URL: siteverifyUrl,
      GATEWAY_BASE_URL: "https://gw.example.test/",
    },
  });
  try {
    const auth = await login(server);
    const created = await createLink(server, auth, {
      destination_url: "https://dest.test/captcha-file.zip",
      target_label: "Mega",
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const slug = created.json.slug;

    // admin state exposes the site key + configured base URL
    const state = await (await fetch(`${server.base}/api/gateway/settings`, { headers: adminHeaders(auth) })).json();
    assert.equal(state.captcha.required, true);
    assert.equal(state.captcha.siteKey, "test-site-key");
    assert.equal(state.captcha.devMode, false);
    assert.equal(state.baseUrl, "https://gw.example.test");

    // page embeds site key and requires captcha; destination still hidden
    const html = await (await fetch(`${server.base}/${slug}`)).text();
    assert.match(html, /"captchaRequired":true/);
    assert.match(html, /"turnstileSiteKey":"test-site-key"/);
    assert.ok(!html.includes("dest.test"));

    const verify = (body) =>
      fetch(`${server.base}/api/verify-captcha`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    // missing token -> 400, no siteverify call
    const before = siteverifyCalls;
    const missing = await verify({ slug, token: "" });
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).error.code, "captcha_required");
    assert.equal(siteverifyCalls, before, "missing token must not hit siteverify");

    // invalid token -> 400 captcha_invalid
    const invalid = await verify({ slug, token: "bad-token" });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, "captcha_invalid");
    assert.ok(siteverifyCalls > before);

    // valid token -> 200 with url, click_count 1, cookie set, dev_mode false
    const ok = await verify({ slug, token: "good-token" });
    assert.equal(ok.status, 200);
    const okJson = await ok.json();
    assert.equal(okJson.url, "https://dest.test/captcha-file.zip");
    assert.equal(okJson.dev_mode, false);
    assert.equal(okJson.click_count, 1);
    assert.ok(lastForm.includes("secret=test-turnstile-secret"));
    const setCookie = ok.headers.getSetCookie().find((c) => c.startsWith(`gw_verified_${slug}=`));
    assert.ok(setCookie);

    // go redirect works with cookie
    const go = await fetch(`${server.base}/${slug}/go`, {
      redirect: "manual",
      headers: { cookie: setCookie.split(";")[0] },
    });
    assert.equal(go.status, 302);
    assert.equal(go.headers.get("location"), "https://dest.test/captcha-file.zip");

    // invalid token did not increment clicks
    const links = await (await fetch(`${server.base}/api/gateway/links`, { headers: adminHeaders(auth) })).json();
    assert.equal(links[0].click_count, 1);
  } finally {
    await server.stop();
    siteverify.close();
  }
});
