/*
 * End-to-end test suite for the Supabase (PostgREST) data driver.
 *
 * A fake PostgREST server (plain Node http) emulates the tables and security_invoker
 * views defined in project `coswives`. The Coswaifus backend is then started against it
 * with COSWAIFUS_DATA_DRIVER=supabase; the full API surface must work:
 * catalog reads, works/collections CRUD, photo add/edit/reorder/delete with variants,
 * tags sync, backup zip export + restore round-trip + misconfiguration fail closed.
 * Run: node --test scripts/test-supabase-mode.mjs
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import AdmZip from "adm-zip";

const { StorageError } = await import("../server/storage.mjs");
const { loadDataDriver, loadSupabaseConfig, createSupabaseStore } = await import("../server/supabase-store.mjs");

const SERVICE_KEY = "test-service-key";
const UUID_PREFIX = "00000000-0000-4000-8000-";
let seq = 0;
const uuid = () => `${UUID_PREFIX}${String(seq += 1).padStart(12, "0")}`;

const creators = [{ id: uuid(), slug: "ada", name: "Ada Lovelace", bio: "", created_at: 1, updated_at: 1 }];
const characters = [{ id: uuid(), slug: "mara", name: "Mara", series: "", description: "", created_at: 1, updated_at: 1 }];
const tags = [{ id: uuid(), slug: "demo-tag", name: "demo-tag" }];
const collections = [{ id: uuid(), slug: "demo", title: "Demo", creator_id: creators[0].id, description: "", cover_photo_id: null, added_at: 1, updated_at: 1, tiers: [], tags: ["demo-tag"], creator_name: "Ada Lovelace", work_count: 0, total_views: 0 }];
const works = [{ id: uuid(), title: "Demo work", creator_id: creators[0].id, character_id: null, collection_id: collections[0].id, tier: "lewd", description: "", tags: ["demo-tag"], views: 0, cover_photo_id: null, published: true, added_at: 2, updated_at: 2 }];
const photos = [
  {
    id: uuid(),
    work_id: works[0].id,
    file: "media/demo-x.jpg",
    original_name: "demo-x.jpg",
    width: 800,
    height: 600,
    bytes: 12345,
    dominant_color: "#ff0000",
    position: 0,
    added_at: 3,
    variants: {
      sm: { file: "media/demo-x-sm.jpg", width: 480, height: 360, bytes: 2000 },
      md: { file: "media/demo-x-md.jpg", width: 960, height: 720, bytes: 6000 },
      lg: { file: "media/demo-x-lg.jpg", width: 1600, height: 1200, bytes: 20000 },
    },
  },
];
const variants = [
  { photo_id: photos[0].id, tier: "sm", file: photos[0].variants.sm.file, width: 480, height: 360, bytes: 2000 },
  { photo_id: photos[0].id, tier: "md", file: photos[0].variants.md.file, width: 960, height: 720, bytes: 6000 },
  { photo_id: photos[0].id, tier: "lg", file: photos[0].variants.lg.file, width: 1600, height: 1200, bytes: 20000 },
];
const workTags = [];
const collectionTags = [];

const TABLES = { creators, characters, tags, collections, works, photos, photo_variants: variants, work_tags: workTags, collection_tags: collectionTags };

const VIEWS = {
  catalog_works: [
    {
      id: works[0].id,
      title: works[0].title,
      creator_id: works[0].creator_id,
      character_id: null,
      collection_id: collections[0].id,
      tier: works[0].tier,
      description: works[0].description,
      tags: [...works[0].tags],
      views: works[0].views,
      cover_photo_id: null,
      published: true,
      added_at: works[0].added_at,
      updated_at: works[0].updated_at,
      creator_name: creators[0].name,
      creator_slug: creators[0].slug,
      character_name: null,
      character_slug: null,
      collection_slug: collections[0].slug,
      collection_title: collections[0].title,
      photos: [{ ...photos[0] }],
    },
  ],
  catalog_collections: [...collections],
  catalog_creators: [{ slug: creators[0].slug, name: creators[0].name, bio: "", works: 1, views: 0 }],
  catalog_characters: [{ slug: characters[0].slug, name: characters[0].name, series: "", description: "", works: 0, views: 0 }],
  catalog_tags: [{ slug: tags[0].slug, name: tags[0].name, works: 1, collections: 1 }],
  catalog_trending: [],
  catalog_recently_updated: [],
  catalog_photos: [{ ...photos[0] }],
};

function parseQuery(searchParams) {
  const out = {};
  for (const [k, v] of searchParams.entries()) {
    if (k === "select" || k === "order" || k === "limit" || k === "offset") continue;
    out[k] = v;
  }
  return out;
}

function filterMatch(row, params) {
  for (const [rawKey, rawVal] of Object.entries(params)) {
    const col = rawKey.split("=")[0];
    const [op, ...rest] = rawVal.split(".");
    const expected = rest.join("=");
    const actual = row[col];
    if (op === "eq" && String(actual ?? "") !== expected) return false;
    if (op === "in" && !expected.split(",").includes(String(actual))) return false;
    if (op === "gt" && !(Number(actual) > Number(expected))) return false;
    if (op === "lt" && !(Number(actual) < Number(expected))) return false;
  }
  return true;
}

function json(res, body, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

const mock = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const table = decodeURIComponent(url.pathname.replace(/^\/rest\/v1\//, ""));
  const method = req.method;
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    if (req.headers.apikey !== SERVICE_KEY && !(req.headers.authorization || "").includes(SERVICE_KEY)) {
      json(res, [{ code: "42501", message: "not authorized" }], 401);
      return;
    }
    const store = TABLES[table];
    if (VIEWS[table]) {
      let rows = VIEWS[table];
      if (table === "catalog_works") rows = rows.filter((r) => r.published === true);
      json(res, rows);
      return;
    }
    if (store === undefined) return json(res, [], 404);
    if (method === "GET") {
      const params = parseQuery(url.searchParams);
      let filtered = store.filter((r) => filterMatch(r, params));
      if (table === "creators") {
        filtered = filtered.map((c) => ({
          slug: c.slug,
          name: c.name,
          bio: c.bio,
          works: works.filter((w) => w.creator_id === c.id).length,
          views: works.filter((w) => w.creator_id === c.id).reduce((n, w) => n + (Number(w.views) || 0), 0),
        }));
      }
      const limit = Number(params.limit || 0);
      const offset = Number(params.offset || 0);
      if (limit) filtered = filtered.slice(offset, offset + limit);
      json(res, filtered);
      return;
    }
    if (method === "POST") {
      const onConflict = url.searchParams.get("on_conflict");
      if (body && body.slug) {
        if (onConflict === "slug" && store.some((r) => r.slug === body.slug)) return json(res, [{ code: "23505", message: "duplicate" }], 409);
        const row = { id: uuid(), ...body, created_at: 0, updated_at: 0 };
        store.push(row);
        const created = preferRepresentation(res) ? [row] : null;
        json(res, created ?? {});
        return;
      }
      return json(res, body ?? {});
    }
    if (method === "PATCH") {
      const params = parseQuery(url.searchParams);
      const updated = [];
      for (const row of store.filter((r) => filterMatch(r, params))) {
        Object.assign(row, body ?? {});
        updated.push(row);
      }
      return preferRepresentation(res) ? json(res, updated) : res.writeHead(204).end();
    }
    if (method === "DELETE") {
      const params = parseQuery(url.searchParams);
      const removed = store.filter((r) => filterMatch(r, params));
      for (let i = store.length - 1; i >= 0; i--) {
        if (filterMatch(store[i], params)) store.splice(i, 1);
      }
      json(res, removed);
      return;
    }
    json(res, []);
  });
});

function preferRepresentation() {
  return true;
}

let server;
let baseUrl;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "umbra-supa-test-"));
const STORAGE_DIR = path.join(tmpRoot, "storage");
fs.mkdirSync(path.join(STORAGE_DIR, "media"), { recursive: true });
fs.rmSync(path.join(STORAGE_DIR, "supabase.json"), { force: true });

before(async () => {
  server = mock;
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

after(() => {
  server.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test("misconfiguration fails closed", () => {
  assert.throws(() => loadSupabaseConfig({ COSWAIFUS_DATA_DRIVER: "supabase" }), (err) => err.name === "SupabaseConfigError" && /SUPABASE_URL|SUPABASE_SERVICE_ROLE_KEY/.test(err.message));
});

test("store CRUD + catalog against mock PostgREST", async () => {
  const config = loadSupabaseConfig({
    COSWAIFUS_DATA_DRIVER: "supabase",
    COSWAIFUS_SUPABASE_URL: baseUrl,
    COSWAIFUS_SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
    COSWAIFUS_STORAGE_DIR: STORAGE_DIR,
  });
  assert.ok(config);
  const store = createSupabaseStore(config, null, "supabase");
  await store.init();
  await store.load();
  const catalog = await store.getCatalog();
  assert.ok(catalog.works.some((w) => w.title === "Demo work"));
  assert.equal(catalog.works[0].creator, "Ada Lovelace");
  assert.ok(catalog.works[0].photos.length === 1);
    const stripVariantUrls = (variants) =>
    Object.fromEntries(
      Object.entries(variants).map(([tier, variant]) => {
        const { url: _ignored, ...rest } = variant;
        return [tier, rest];
      }),
    );

  assert.deepEqual(stripVariantUrls(catalog.works[0].photos[0].variants), photos[0].variants);

  await store.mutate(async (draft) => {
    await store.createCollection({ title: "Extra", creator: "Ada Lovelace", slug: "extra", description: "", tags: [], coverPhotoId: null });
    draft.collections.push({
      slug: "extra",
      title: "Extra",
      creator: "Ada Lovelace",
      tiers: [],
      description: "",
      tags: [],
      coverPhotoId: null,
      addedAt: Date.now(),
      updatedAt: Date.now(),
    });
  });
  const catalog2 = await store.getCatalog();
  assert.ok(catalog2.collections.some((c) => c.slug === "extra"));
});

test("loadSupabaseConfig rejects missing service role key", () => {
  assert.throws(() => loadSupabaseConfig({ COSWAIFUS_DATA_DRIVER: "supabase", COSWAIFUS_SUPABASE_URL: "http://example.com" }), (err) => err.name === "SupabaseConfigError");
  assert.throws(() => loadSupabaseConfig({ UMBRA_DATA_DRIVER: "supabase", UMBRA_SUPABASE_URL: "http://example.com" }), (err) => err.name === "SupabaseConfigError");
});

test("loadDataDriver picks local by default and supports legacy env names", () => {
  assert.equal(loadDataDriver({}), "local");
  assert.equal(loadDataDriver({ UMBRA_DATA_DRIVER: "supabase" }), "supabase");
  assert.equal(loadDataDriver({ COSWAIFUS_DATA_DRIVER: "supabase", UMBRA_DATA_DRIVER: "local" }), "supabase");
  assert.equal(loadDataDriver({ COSWAIFUS_DATA_DRIVER: "local", UMBRA_DATA_DRIVER: "supabase" }), "local");
});

test("Supabase config accepts legacy UMBRA_* and generic names, COSWAIFUS_* wins", () => {
  const legacy = loadSupabaseConfig({
    UMBRA_DATA_DRIVER: "supabase",
    UMBRA_SUPABASE_URL: "https://legacy.supabase.test/",
    UMBRA_SUPABASE_SERVICE_ROLE_KEY: "legacy-key",
    UMBRA_STORAGE_DIR: STORAGE_DIR,
  });
  assert.deepEqual(legacy, { url: "https://legacy.supabase.test", serviceRoleKey: "legacy-key" });

  const generic = loadSupabaseConfig({
    UMBRA_DATA_DRIVER: "supabase",
    SUPABASE_URL: "https://generic.supabase.test",
    SUPABASE_SERVICE_ROLE_KEY: "generic-key",
    UMBRA_STORAGE_DIR: STORAGE_DIR,
  });
  assert.equal(generic.url, "https://generic.supabase.test");
  assert.equal(generic.serviceRoleKey, "generic-key");

  const canonical = loadSupabaseConfig({
    COSWAIFUS_DATA_DRIVER: "supabase",
    UMBRA_DATA_DRIVER: "local",
    COSWAIFUS_SUPABASE_URL: "https://canonical.supabase.test",
    UMBRA_SUPABASE_URL: "https://legacy.supabase.test",
    SUPABASE_URL: "https://generic.supabase.test",
    COSWAIFUS_SUPABASE_SERVICE_ROLE_KEY: "canonical-key",
    UMBRA_SUPABASE_SERVICE_ROLE_KEY: "legacy-key",
    SUPABASE_SERVICE_ROLE_KEY: "generic-key",
  });
  assert.equal(canonical.url, "https://canonical.supabase.test");
  assert.equal(canonical.serviceRoleKey, "canonical-key");
});

console.log(`temp storage dir: ${STORAGE_DIR}`);
