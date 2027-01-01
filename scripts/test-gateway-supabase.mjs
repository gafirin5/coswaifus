/*
 * Gateway storage against the Supabase (PostgREST) driver.
 *
 * A tiny fake PostgREST server emulates the `links` and `settings` tables
 * created by supabase/migrations/0002_gateway_links_settings.sql. Verifies the
 * same gateway service works through the Supabase store: slug uniqueness,
 * CRUD, click counting, settings upsert, and the public verify/go flow.
 *
 * Run: node --test scripts/test-gateway-supabase.mjs
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { loadSupabaseConfig, createSupabaseStore } = await import("../server/supabase-store.mjs");
const { createGatewayService } = await import("../server/gateway.mjs");

const SERVICE_KEY = "test-service-key";
const links = [];
const settings = [];

function json(res, body, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function parseFilters(searchParams) {
  const out = {};
  for (const [k, v] of searchParams.entries()) {
    if (["select", "order", "limit", "offset", "on_conflict"].includes(k)) continue;
    out[k] = v;
  }
  return out;
}

function matches(row, filters) {
  for (const [col, expr] of Object.entries(filters)) {
    const [op, ...rest] = expr.split(".");
    const expected = rest.join(".");
    if (op === "eq" && String(row[col] ?? "") !== expected) return false;
  }
  return true;
}

const mock = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const table = decodeURIComponent(url.pathname.replace(/^\/rest\/v1\//, ""));
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    if (req.headers.apikey !== SERVICE_KEY && !(req.headers.authorization || "").includes(SERVICE_KEY)) {
      json(res, [{ code: "42501", message: "not authorized" }], 401);
      return;
    }
    const store = table === "links" ? links : table === "settings" ? settings : null;
    const filters = parseFilters(url.searchParams);
    if (!store) {
      // Catalog views are not relevant to the gateway test; behave like an empty view.
      return json(res, [], req.method === "GET" ? 200 : 404);
    }
    if (req.method === "GET") {
      let rows = store.filter((r) => matches(r, filters));
      if (url.searchParams.get("order") === "created_at.desc") {
        rows = [...rows].sort((a, b) => Number(b.created_at) - Number(a.created_at));
      }
      return json(res, rows);
    }
    if (req.method === "POST") {
      const rows = Array.isArray(body) ? body : [body];
      const onConflict = url.searchParams.get("on_conflict");
      const out = [];
      for (const row of rows) {
        if (table === "links") {
          if (links.some((r) => r.slug === row.slug)) {
            return json(res, [{ code: "23505", message: "duplicate key value violates unique constraint" }], 409);
          }
          links.push({ ...row });
          out.push({ ...row });
        } else if (table === "settings") {
          const existing = settings.find((r) => r.key === row.key);
          if (existing && onConflict === "key") existing.value = row.value;
          else if (!existing) settings.push({ ...row });
          else return json(res, [{ code: "23505", message: "duplicate key" }], 409);
          out.push({ ...row });
        }
      }
      return json(res, out);
    }
    if (req.method === "PATCH") {
      const updated = [];
      for (const row of store.filter((r) => matches(r, filters))) {
        Object.assign(row, body ?? {});
        updated.push({ ...row });
      }
      return json(res, updated);
    }
    if (req.method === "DELETE") {
      const removed = store.filter((r) => matches(r, filters));
      for (let i = store.length - 1; i >= 0; i -= 1) {
        if (matches(store[i], filters)) store.splice(i, 1);
      }
      return json(res, removed);
    }
    json(res, []);
  });
});

let baseUrl;
let tmpRoot;

before(async () => {
  await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${mock.address().port}`;
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "coswaifus-gw-supa-"));
});

after(() => {
  mock.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function makeStore() {
  const config = loadSupabaseConfig({
    COSWAIFUS_DATA_DRIVER: "supabase",
    COSWAIFUS_SUPABASE_URL: baseUrl,
    COSWAIFUS_SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
    COSWAIFUS_STORAGE_DIR: path.join(tmpRoot, "storage"),
  });
  return createSupabaseStore(config, null, "supabase");
}

test("supabase gateway: CRUD, click counting, settings, verify + go", async () => {
  links.length = 0;
  settings.length = 0;
  const store = makeStore();
  await store.init();
  await store.load();
  const gateway = createGatewayService({ storage: store, env: {}, secret: "fixed-secret" });

  // auto slug + uniqueness
  const first = await gateway.createLink({ destination_url: "https://dest.test/a.zip", target_label: "TeraBox" });
  const second = await gateway.createLink({ destination_url: "https://dest.test/b.zip" });
  assert.match(first.slug, /^[a-z0-9]{6,8}$/);
  assert.notEqual(first.slug, second.slug);
  assert.equal(first.click_count, 0);
  assert.equal(first.is_active, true);

  // explicit slug conflict
  const manual = await gateway.createLink({ slug: "mycode2", destination_url: "https://dest.test/c.zip" });
  assert.equal(manual.slug, "mycode2");
  await assert.rejects(() => gateway.createLink({ slug: "mycode2", destination_url: "https://dest.test/d.zip" }), /sudah dipakai/);

  // list ordered newest first
  const all = await gateway.listLinks();
  assert.equal(all.length, 3);
  assert.equal(all[0].slug, manual.slug);

  // verify increments click_count and returns the destination
  const v1 = await gateway.verifyCaptcha({ slug: first.slug, token: "" });
  assert.equal(v1.url, "https://dest.test/a.zip");
  assert.equal(v1.click_count, 1);
  const v2 = await gateway.verifyCaptcha({ slug: first.slug, token: "" });
  assert.equal(v2.click_count, 2);
  assert.equal((await store.getLink(first.slug)).click_count, 2);

  // go redirect with signed token
  const go = await gateway.resolveGoRedirect({
    slug: first.slug,
    cookieHeader: `gw_verified_${first.slug}=${v2.verify_token}`,
  });
  assert.equal(go.redirect, "https://dest.test/a.zip");
  assert.equal(go.verified, true);
  const goNoCookie = await gateway.resolveGoRedirect({ slug: first.slug, cookieHeader: "" });
  assert.equal(goNoCookie.redirect, `/${first.slug}`);
  assert.equal(goNoCookie.verified, false);

  // update: deactivate + label, then verify rejects
  const off = await gateway.updateLink(first.slug, { is_active: false, target_label: "Gofile" });
  assert.equal(off.is_active, false);
  assert.equal(off.target_label, "Gofile");
  await assert.rejects(() => gateway.verifyCaptcha({ slug: first.slug, token: "" }), /tidak aktif/);
  await gateway.updateLink(first.slug, { is_active: true });

  // reset clicks
  assert.equal((await gateway.resetClicks(first.slug)).click_count, 0);

  // settings upsert + read
  const saved = await gateway.updateSettings({
    global_smartlink_url: "https://smart.test/1\nhttps://smart.test/2",
    ad_banner_728x90: "key728",
    adblock_modal_text: "Matikan AdBlock.",
  });
  assert.equal(saved.global_smartlink_url, "https://smart.test/1\nhttps://smart.test/2");
  assert.equal(saved.ad_banner_728x90, "key728");
  assert.deepEqual((await gateway.getPublicSettings()).smartlink_urls, ["https://smart.test/1", "https://smart.test/2"]);
  // second update merges (upsert on key)
  await gateway.updateSettings({ ad_banner_728x90: "key728b" });
  assert.equal((await gateway.getSettings()).ad_banner_728x90, "key728b");
  assert.equal(settings.length, 3);

  // verify response carries smartlinks
  const v3 = await gateway.verifyCaptcha({ slug: second.slug, token: "" });
  assert.deepEqual(v3.smartlink_urls, ["https://smart.test/1", "https://smart.test/2"]);

  // delete
  await gateway.deleteLink(manual.slug);
  assert.equal(await gateway.getLink(manual.slug), null);
  await assert.rejects(() => gateway.deleteLink(manual.slug), /tidak ditemukan/);

  // migration file exists and declares both tables
  const sql = fs.readFileSync(path.resolve("supabase/migrations/0002_gateway_links_settings.sql"), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS links/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS settings/);
});
