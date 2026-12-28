/*
 * End-to-end API tests for Coswaifus Archive.
 *
 * Each test group spawns its own server (server/index.mjs) on a free ephemeral
 * port with a throwaway COSWAIFUS_STORAGE_DIR, so the real ./storage directory and
 * any server already running on PORT=5173 are never touched.
 *
 * Run with:  node --test scripts/test-api.mjs
 * or:        npm test   (type-checks + builds first)
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { promises as fs } from "node:fs";
import { createAdminAuth } from "../server/auth.mjs";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const AdmZip = require("adm-zip");

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STARTUP_TIMEOUT_MS = 15000;
const STOP_TIMEOUT_MS = 8000;
const TEST_ADMIN_PASSWORD = "test-admin-password-7f3a";

/* ------------------------------------------------------------------ */
/* Fixtures (generated once, deterministic)                           */
/* ------------------------------------------------------------------ */

function noisePixels(width, height, seed = 0x12345678) {
  const buf = Buffer.alloc(width * height * 3);
  let s = seed >>> 0;
  for (let i = 0; i < buf.length; i += 1) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    buf[i] = s >>> 24;
  }
  return buf;
}

async function makeFixtures() {
  const rawWide = noisePixels(1700, 200);
  const wide = { raw: { width: 1700, height: 200, channels: 3 } };
  const png1700 = await sharp(rawWide, wide).png().toBuffer();
  const jpeg1700 = await sharp(rawWide, wide).jpeg({ quality: 92 }).toBuffer();
  const webp1700 = await sharp(rawWide, wide).webp({ quality: 85 }).toBuffer();

  const rawSquare = noisePixels(1200, 800, 0x0badf00d);
  const jpeg1200 = await sharp(rawSquare, { raw: { width: 1200, height: 800, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();

  const frames = Buffer.alloc(800 * 600 * 4 * 2);
  for (let y = 0; y < 1200; y += 1) {
    for (let x = 0; x < 800; x += 1) {
      const i = (y * 800 + x) * 4;
      const frame = y < 600 ? 0 : 1;
      frames[i] = (x + frame * 60) & 255;
      frames[i + 1] = (y + frame * 90) & 255;
      frames[i + 2] = 128;
      frames[i + 3] = 255;
    }
  }
  const gif800 = await sharp(frames, {
    raw: { width: 800, height: 1200, channels: 4, pageHeight: 600 },
  })
    .gif({ loop: 0, delay: [120, 120] })
    .toBuffer();

  const solidPng = await sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: 10, g: 20, b: 30 } },
  })
    .png()
    .toBuffer();

  const corruptPng = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(corruptPng, 0);
  corruptPng.write("IHDR", 12, "ascii");
  corruptPng.writeUInt32BE(800, 16);
  corruptPng.writeUInt32BE(600, 20);
  corruptPng[24] = 8;
  corruptPng[25] = 2;

  return {
    png1700,
    jpeg1700,
    webp1700,
    jpeg1200,
    gif800,
    solidPng,
    corruptPng,
    svg: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'></svg>", "utf8"),
    text: Buffer.from("this is definitely not an image\n", "utf8"),
  };
}

/* ------------------------------------------------------------------ */
/* Minimal ZIP writer (adm-zip sanitises "../" when writing)          */
/* ------------------------------------------------------------------ */

const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};

function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const body = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    const crc = zlib.crc32(body);
    const local = Buffer.concat([
      u32(0x04034b50),
      u16(20),
      u16(0x0800),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(body.length),
      u32(body.length),
      u16(nameBuf.length),
      u16(0),
      nameBuf,
      body,
    ]);
    const central = Buffer.concat([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0x0800),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(body.length),
      u32(body.length),
      u16(nameBuf.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      nameBuf,
    ]);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(centralBuf.length),
    u32(offset),
    u16(0),
  ]);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

/* ------------------------------------------------------------------ */
/* Server lifecycle + HTTP helpers                                    */
/* ------------------------------------------------------------------ */

const EMPTY_CATALOG = JSON.stringify({ version: 1, works: [], collections: [] });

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

const servers = new Set();
const tempDirs = new Set();

async function makeTempDir(prefix = "umbra-test-") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.add(dir);
  return dir;
}

async function removeTempDir(dir) {
  tempDirs.delete(dir);
  await fs.rm(dir, { recursive: true, force: true });
}

async function startServer({ storage, env = {}, autoAuth = true, injectPassword = true, legacy = false } = {}) {
  const port = await freePort();
  const storageDir = storage ?? path.join(await makeTempDir(), "storage");
  const clean = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("COSWAIFUS_") && !key.startsWith("UMBRA_") && key !== "PORT") clean[key] = value;
  }
  const prefix = legacy ? "UMBRA" : "COSWAIFUS";
  const childEnv = {
    ...clean,
    PORT: String(port),
    [`${prefix}_STORAGE_DIR`]: storageDir,
    [`${prefix}_BACKUP_ENABLED`]: "0",
    ...env,
  };
  const hasConfiguredPassword = ["COSWAIFUS_ADMIN_PASSWORD", "UMBRA_ADMIN_PASSWORD"].some(
    (key) => typeof childEnv[key] === "string" && childEnv[key].trim().length > 0,
  );
  const hasConfiguredToken = ["COSWAIFUS_ADMIN_TOKEN", "UMBRA_ADMIN_TOKEN"].some(
    (key) => typeof childEnv[key] === "string" && childEnv[key].trim().length > 0,
  );
  if (injectPassword && !hasConfiguredPassword && !hasConfiguredToken) {
    childEnv[`${prefix}_ADMIN_PASSWORD`] = TEST_ADMIN_PASSWORD;
  }
  const child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: REPO_ROOT,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });

  let exited = false;
  const exitPromise = new Promise((resolve) => {
    child.once("exit", () => {
      exited = true;
      resolve();
    });
  });

  const server = {
    port,
    base: `http://127.0.0.1:${port}`,
    storage: storageDir,
    mediaDir: path.join(storageDir, "media"),
    child,
    cookie: null,
    csrf: null,
    password: null,
    log: () => output,
    async stop() {
      servers.delete(server);
      if (!exited) {
        child.kill("SIGTERM");
        const timer = setTimeout(() => {
          if (!exited) child.kill("SIGKILL");
        }, STOP_TIMEOUT_MS);
        await exitPromise;
        clearTimeout(timer);
      }
    },
  };
  servers.add(server);

  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  let ready = false;
  while (Date.now() < deadline && !exited) {
    try {
      const res = await fetch(`${server.base}/api/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      /* not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  if (!ready) {
    await server.stop();
    throw new Error(`server did not become ready on port ${port}\n${output}`);
  }

  if (autoAuth) {
    const password =
      (typeof childEnv.COSWAIFUS_ADMIN_PASSWORD === "string" && childEnv.COSWAIFUS_ADMIN_PASSWORD.trim()) ||
      (typeof childEnv.UMBRA_ADMIN_PASSWORD === "string" && childEnv.UMBRA_ADMIN_PASSWORD.trim()) ||
      (typeof childEnv.COSWAIFUS_ADMIN_TOKEN === "string" && childEnv.COSWAIFUS_ADMIN_TOKEN.trim()) ||
      (typeof childEnv.UMBRA_ADMIN_TOKEN === "string" && childEnv.UMBRA_ADMIN_TOKEN.trim()) ||
      TEST_ADMIN_PASSWORD;
    const login = await loginAdmin(server, password);
    if (login.status !== 200 || !login.cookie || !login.csrfToken) {
      await server.stop();
      throw new Error(`auto login failed (${login.status}): ${login.text.slice(0, 300)}\n${output}`);
    }
    server.cookie = login.cookie;
    server.csrf = login.csrfToken;
    server.password = password;
  }
  return server;
}

function cookieFromResponse(res) {
  const list =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie")].filter(Boolean);
  const pairs = [];
  for (const raw of list) {
    const pair = raw.split(";")[0];
    if (!pair) continue;
    const [name] = pair.split("=");
    if (name === "coswaifus_admin" || name === "umbra_admin") pairs.push(pair);
  }
  return pairs.join("; ");
}

async function loginAdmin(server, password, { remember = false, headers = {} } = {}) {
  const res = await api(server, "POST", "/api/admin/login", {
    body: { password, remember },
    headers,
    anonymous: true,
  });
  return { ...res, cookie: cookieFromResponse(res), csrfToken: res.json?.csrfToken ?? null };
}

async function api(server, method, urlPath, { body, headers = {}, anonymous = false } = {}) {
  const finalHeaders = { ...headers };
  const lowerNames = new Set(Object.keys(finalHeaders).map((key) => key.toLowerCase()));
  const unsafe = !["GET", "HEAD", "OPTIONS"].includes(String(method).toUpperCase());
  const isLoginOrSession =
    urlPath === "/api/admin/login" || urlPath === "/api/admin/session";
  const hasExplicitAdmin = lowerNames.has("authorization") || lowerNames.has("x-admin-token");
  if (
    !anonymous &&
    server.cookie &&
    !isLoginOrSession &&
    !hasExplicitAdmin &&
    !lowerNames.has("cookie")
  ) {
    finalHeaders.cookie = server.cookie;
    if (unsafe && server.csrf && !lowerNames.has("x-coswaifus-csrf")) {
      finalHeaders["x-coswaifus-csrf"] = server.csrf;
    }
  }
  let payload;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    finalHeaders["content-type"] ??= "application/json";
    payload = typeof body === "string" ? body : JSON.stringify(body);
  }
  const res = await fetch(`${server.base}${urlPath}`, { method, headers: finalHeaders, body: payload });
  const buffer = Buffer.from(await res.arrayBuffer());
  let json;
  try {
    json = JSON.parse(buffer.toString("utf8"));
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, buffer, json, text: buffer.toString("utf8") };
}

function assertApiError(res, status, code) {
  assert.equal(res.status, status, `expected HTTP ${status}, got ${res.status}: ${res.text.slice(0, 300)}`);
  assert.ok(res.json?.error, `expected JSON error body, got: ${res.text.slice(0, 300)}`);
  assert.equal(res.json.error.code, code);
  assert.equal(typeof res.json.error.message, "string");
}

function rawRequest(server, rawPath, method = "GET", headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: server.port, path: rawPath, method, headers, timeout: 5000 },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            type: String(res.headers["content-type"] || ""),
            body,
          }),
        );
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

async function createWork(server, overrides = {}) {
  const res = await api(server, "POST", "/api/works", {
    body: { title: "Midnight Reverie", creator: "Nyx", tier: "lewd", ...overrides },
  });
  assert.equal(res.status, 201, res.text);
  return res.json;
}

function photosForm(entries) {
  const form = new FormData();
  for (const entry of entries) {
    form.append("photos", new Blob([entry.buf], { type: entry.type }), entry.name);
  }
  return form;
}

function backupForm(buf, { field = "backup", name = "backup.zip" } = {}) {
  const form = new FormData();
  form.append(field, new Blob([buf], { type: "application/zip" }), name);
  return form;
}

async function uploadPhotos(server, workId, entries) {
  return api(server, "POST", `/api/works/${workId}/photos`, { body: photosForm(entries) });
}

async function listMedia(server) {
  try {
    return (await fs.readdir(server.mediaDir)).sort();
  } catch {
    return [];
  }
}

async function listRoot(server) {
  return (await fs.readdir(server.storage)).sort();
}

async function readCatalog(server) {
  return JSON.parse(await fs.readFile(path.join(server.storage, "catalog.json"), "utf8"));
}

let fixturesPromise;
const fixtures = () => {
  fixturesPromise ??= makeFixtures();
  return fixturesPromise;
};

after(async () => {
  await Promise.all([...servers].map((server) => server.stop()));
  await Promise.all([...tempDirs].map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

process.once("exit", () => {
  for (const server of servers) {
    try {
      server.child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }
});

test("env: COSWAIFUS_* overrides UMBRA_* and legacy names still work", async (t) => {
  const { readEnv } = await import("../server/env.mjs");
  assert.equal(
    readEnv({ COSWAIFUS_STORAGE_DIR: "/canonical", UMBRA_STORAGE_DIR: "/legacy" }, "STORAGE_DIR"),
    "/canonical",
  );
  assert.equal(readEnv({ UMBRA_STORAGE_DIR: "/legacy" }, "STORAGE_DIR"), "/legacy");
  assert.equal(readEnv({ COSWAIFUS_PUBLIC_URL: "https://canonical.test", UMBRA_PUBLIC_URL: "https://legacy.test", PUBLIC_URL: "https://generic.test" }, "PUBLIC_URL", ["PUBLIC_URL"]), "https://canonical.test");
  assert.equal(readEnv({ UMBRA_PUBLIC_URL: "https://legacy.test", PUBLIC_URL: "https://generic.test" }, "PUBLIC_URL", ["PUBLIC_URL"]), "https://legacy.test");
  assert.equal(readEnv({ PUBLIC_URL: "https://generic.test" }, "PUBLIC_URL", ["PUBLIC_URL"]), "https://generic.test");
  const { resolvePublicUrl } = await import("../server/security.mjs");
  assert.equal(
    resolvePublicUrl({ COSWAIFUS_PUBLIC_URL: "https://canonical.test", UMBRA_PUBLIC_URL: "https://legacy.test", PUBLIC_URL: "https://generic.test" }),
    "https://canonical.test",
  );
  assert.equal(
    resolvePublicUrl({ UMBRA_PUBLIC_URL: "https://legacy.test", PUBLIC_URL: "https://generic.test" }),
    "https://legacy.test",
  );
  assert.equal(resolvePublicUrl({ PUBLIC_URL: "https://generic.test" }), "https://generic.test");
  assert.equal(
    resolvePublicUrl({ COSWAIFUS_PUBLIC_URL: "https://canonical.test/" }),
    "https://canonical.test",
  );
  assert.equal(resolvePublicUrl({}), "https://5173-agrfd4r2h3vu7sblwthpo6miky.instabox.tech");

  const { resolveBackupConfig, AUTO_BACKUP_FILE_RE } = await import("../server/backup-scheduler.mjs");
  const cfg = resolveBackupConfig({
    env: {
      COSWAIFUS_BACKUP_ENABLED: "0",
      UMBRA_BACKUP_ENABLED: "1",
      COSWAIFUS_BACKUP_KEEP: "3",
      UMBRA_BACKUP_KEEP: "9",
      COSWAIFUS_BACKUP_INTERVAL_HOURS: "6",
    },
    root: REPO_ROOT,
    storageDir: "/tmp/coswaifus-test-storage",
  });
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.keep, 3);
  assert.equal(cfg.intervalHours, 6);
  const legacyCfg = resolveBackupConfig({
    env: { UMBRA_BACKUP_ENABLED: "0", UMBRA_BACKUP_KEEP: "5" },
    root: REPO_ROOT,
    storageDir: "/tmp/coswaifus-test-storage",
  });
  assert.equal(legacyCfg.enabled, false);
  assert.equal(legacyCfg.keep, 5);
  assert.match("coswaifus-backup-20261227-161500.zip", AUTO_BACKUP_FILE_RE);
  assert.match("umbra-backup-20261227-161500.zip", AUTO_BACKUP_FILE_RE);
  assert.match("umbra-backup-20261227-161500-2.zip", AUTO_BACKUP_FILE_RE);
  assert.doesNotMatch("other.zip", AUTO_BACKUP_FILE_RE);

  await t.test("legacy UMBRA_* server env starts and authenticates", async () => {
    const server = await startServer({ legacy: true });
    try {
      assert.equal((await api(server, "GET", "/api/health")).status, 200);
      const created = await api(server, "POST", "/api/works", {
        body: { title: "Legacy env work", creator: "Nyx", tier: "innocent" },
      });
      assert.equal(created.status, 201, created.text);
      assert.ok((await listRoot(server)).includes("catalog.json"));
      const login = await api(server, "POST", "/api/admin/login", {
        body: { password: TEST_ADMIN_PASSWORD },
        anonymous: true,
      });
      assert.equal(login.status, 200, login.text);
    } finally {
      await server.stop();
    }
  });

  await t.test("canonical COSWAIFUS_ADMIN_PASSWORD wins over UMBRA_ADMIN_PASSWORD", async () => {
    const CANON = "canonical-admin-pass-11";
    const LEGACY = "legacy-admin-pass-22";
    const server = await startServer({
      env: { COSWAIFUS_ADMIN_PASSWORD: CANON, UMBRA_ADMIN_PASSWORD: LEGACY },
      autoAuth: false,
    });
    try {
      assertApiError(await loginAdmin(server, LEGACY), 401, "invalid_credentials");
      const ok = await loginAdmin(server, CANON);
      assert.equal(ok.status, 200, ok.text);
    } finally {
      await server.stop();
    }
  });
});

/* ------------------------------------------------------------------ */
/* Health, catalog, SPA fallback, unknown routes                      */
/* ------------------------------------------------------------------ */

test("health, empty catalog, SPA fallback and unknown routes", async (t) => {
  const dist = await makeTempDir("umbra-test-dist-");
  const indexHtml = "<!doctype html><title>Coswaifus Test Shell</title><div id=root></div>";
  await fs.mkdir(path.join(dist, "assets"), { recursive: true });
  await fs.writeFile(path.join(dist, "index.html"), indexHtml);
  await fs.writeFile(path.join(dist, "assets", "app-0123456789abcdef.js"), "console.log('asset');\n");
  const server = await startServer({ env: { COSWAIFUS_DIST_DIR: dist } });
  try {
    await t.test("GET /api/health", async () => {
      const res = await api(server, "GET", "/api/health");
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { ok: true });
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
      assert.equal(res.headers.get("x-powered-by"), null);
    });

    await t.test("empty catalog has every derived section", async () => {
      const res = await api(server, "GET", "/api/catalog");
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, {
        works: [],
        collections: [],
        creators: [],
        trending: [],
        recentlyUpdated: [],
        popularTags: [],
      });
      const works = await api(server, "GET", "/api/works");
      assert.equal(works.status, 200);
      assert.deepEqual(works.json, []);
      const collections = await api(server, "GET", "/api/collections");
      assert.equal(collections.status, 200);
      assert.deepEqual(collections.json, []);
      assert.deepEqual(await listRoot(server), [".restore-uploads", ".session-secret", "catalog.json", "media"]);
      assert.deepEqual(await readCatalog(server).then((c) => [c.works, c.collections]), [[], []]);
    });

    await t.test("SPA history fallback serves index.html for client routes", async () => {
      for (const route of ["/", "/archive", "/archive/works/midnight-reverie-abc123", "/studio", "/collections/velvet-hours"]) {
        const res = await api(server, "GET", route);
        assert.equal(res.status, 200, route);
        assert.match(String(res.headers.get("content-type")), /text\/html/);
        assert.equal(res.text, indexHtml, route);
        assert.equal(res.headers.get("cache-control"), "no-cache");
      }
    });

    await t.test("built assets are served with immutable caching", async () => {
      const res = await api(server, "GET", "/assets/app-0123456789abcdef.js");
      assert.equal(res.status, 200);
      assert.equal(res.text, "console.log('asset');\n");
      assert.equal(res.headers.get("cache-control"), "public, max-age=31536000, immutable");
      assertApiError(await api(server, "GET", "/assets/missing.js"), 404, "not_found");
    });

    await t.test("unknown API routes return JSON 404", async () => {
      assertApiError(await api(server, "GET", "/api/unknown"), 404, "not_found");
      assertApiError(await api(server, "GET", "/api"), 404, "not_found");
      assertApiError(await api(server, "GET", "/api/catalog/extra"), 404, "not_found");
      assertApiError(await api(server, "PUT", "/api/works"), 404, "not_found");
      assertApiError(await api(server, "DELETE", "/api/works"), 404, "not_found");
      assertApiError(await api(server, "GET", "/api/works/does-not-exist/extra"), 404, "not_found");
      const unknown = await api(server, "GET", "/api/unknown");
      assert.match(String(unknown.headers.get("content-type")), /application\/json/);
    });

    await t.test("unbuilt frontend returns 503 for page routes only", async () => {
      const bare = await startServer({ env: { COSWAIFUS_DIST_DIR: path.join(dist, "does-not-exist") } });
      try {
        const home = await api(bare, "GET", "/");
        assert.equal(home.status, 503);
        assert.match(home.text, /npm run build/);
        const deep = await api(bare, "GET", "/archive");
        assert.equal(deep.status, 503);
        assertApiError(await api(bare, "GET", "/missing.js"), 404, "not_found");
        assert.equal((await api(bare, "GET", "/api/health")).status, 200);
      } finally {
        await bare.stop();
      }
    });
  } finally {
    await server.stop();
    await removeTempDir(dist);
  }
});

/* ------------------------------------------------------------------ */
/* Works CRUD + validation                                            */
/* ------------------------------------------------------------------ */

test("works: create, read, update, validation and delete", async (t) => {
  const server = await startServer();
  try {
    let work;
    await t.test("POST /api/works creates a work with derived defaults", async () => {
      const res = await api(server, "POST", "/api/works", {
        body: {
          title: "  Midnight Reverie  ",
          creator: " Nyx ",
          tier: "lewd",
          description: "A quiet study in blue.",
          tags: ["#Night", " studio ", "night", "", "   "],
          views: 7,
        },
      });
      assert.equal(res.status, 201, res.text);
      work = res.json;
      assert.match(work.id, /^midnight-reverie-[0-9a-f]{6}$/);
      assert.equal(work.title, "Midnight Reverie");
      assert.equal(work.creator, "Nyx");
      assert.equal(work.tier, "lewd");
      assert.equal(work.description, "A quiet study in blue.");
      assert.deepEqual(work.tags, ["night", "studio"]);
      assert.equal(work.collectionSlug, null);
      assert.equal(work.views, 7);
      assert.deepEqual(work.photos, []);
      assert.equal(work.coverPhotoId, null);
      assert.equal("cover" in work, false);
      assert.equal(typeof work.addedAt, "number");
      assert.equal(typeof work.updatedAt, "number");
    });

    await t.test("POST /api/works applies defaults and rejects bad input", async () => {
      const minimal = await createWork(server, { title: "Plain Title", tier: "innocent", tags: undefined, views: undefined });
      assert.equal(minimal.description, "");
      assert.deepEqual(minimal.tags, []);
      assert.equal(minimal.views, 0);
      assert.notEqual(minimal.id, work.id);

      const base = { title: "Valid", creator: "Nyx", tier: "innocent" };
      assertApiError(await api(server, "POST", "/api/works", { body: { ...base, title: "" } }), 400, "invalid_field");
      assertApiError(await api(server, "POST", "/api/works", { body: { ...base, title: "x".repeat(161) } }), 400, "invalid_field");
      assertApiError(await api(server, "POST", "/api/works", { body: { ...base, creator: "" } }), 400, "invalid_field");
      assertApiError(await api(server, "POST", "/api/works", { body: { ...base, tier: "spicy" } }), 400, "invalid_field");
      assertApiError(await api(server, "POST", "/api/works", { body: { ...base, description: "d".repeat(5001) } }), 400, "invalid_field");
      assertApiError(await api(server, "POST", "/api/works", { body: { ...base, tags: "night" } }), 400, "invalid_tags");
      assertApiError(await api(server, "POST", "/api/works", { body: { ...base, views: -1 } }), 400, "invalid_field");
      assertApiError(await api(server, "POST", "/api/works", { body: { ...base, views: 1.5 } }), 400, "invalid_field");
      assertApiError(await api(server, "POST", "/api/works", { body: { ...base, collectionSlug: "Not A Slug" } }), 400, "invalid_field");
      assertApiError(await api(server, "POST", "/api/works", { body: { ...base, collectionSlug: "missing-collection" } }), 400, "unknown_collection");
      assertApiError(await api(server, "POST", "/api/works", { body: { ...base, coverPhotoId: "abc123" } }), 400, "unknown_photo");

      assertApiError(await api(server, "POST", "/api/works", { body: "[]" }), 400, "invalid_body");
      assertApiError(await api(server, "POST", "/api/works", { body: "null" }), 400, "malformed_json");
      assertApiError(await api(server, "POST", "/api/works", { body: "{not json" }), 400, "malformed_json");
      assertApiError(await api(server, "POST", "/api/works", { body: { ...base, description: "x".repeat(1_100_000) } }), 413, "payload_too_large");

      const catalog = await readCatalog(server);
      assert.equal(catalog.works.length, 2);
    });

    await t.test("GET /api/works and /api/works/:id", async () => {
      const list = await api(server, "GET", "/api/works");
      assert.equal(list.status, 200);
      const plain = list.json.find((w) => w.title === "Plain Title");
      assert.ok(plain, "the second work should be listed");
      assert.deepEqual(list.json.map((w) => w.id).sort(), [work.id, plain.id].sort());

      const one = await api(server, "GET", `/api/works/${work.id}`);
      assert.equal(one.status, 200);
      assert.deepEqual(one.json, work);

      assertApiError(await api(server, "GET", "/api/works/nope-000000"), 404, "work_not_found");
    });

    await t.test("PATCH /api/works/:id updates only provided fields", async () => {
      const res = await api(server, "PATCH", `/api/works/${work.id}`, {
        body: { title: "Dawn Reverie", tier: "sinful", tags: ["Dawn"], views: 12, description: null },
      });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.title, "Dawn Reverie");
      assert.equal(res.json.tier, "sinful");
      assert.deepEqual(res.json.tags, ["dawn"]);
      assert.equal(res.json.views, 12);
      assert.equal(res.json.description, "");
      assert.equal(res.json.creator, "Nyx");
      assert.equal(res.json.addedAt, work.addedAt);
      assert.ok(res.json.updatedAt >= work.updatedAt);
      work = res.json;

      assertApiError(await api(server, "PATCH", `/api/works/${work.id}`, { body: { tier: "mild" } }), 400, "invalid_field");
      assertApiError(await api(server, "PATCH", `/api/works/${work.id}`, { body: [] }), 400, "invalid_body");
      assertApiError(await api(server, "PATCH", "/api/works/nope-000000", { body: { views: 1 } }), 404, "work_not_found");

      const unchanged = await api(server, "GET", `/api/works/${work.id}`);
      assert.equal(unchanged.json.tier, "sinful");
    });

    await t.test("DELETE /api/works/:id removes the work and persists", async () => {
      const res = await api(server, "DELETE", `/api/works/${work.id}`);
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { ok: true, id: work.id });
      assertApiError(await api(server, "GET", `/api/works/${work.id}`), 404, "work_not_found");
      assertApiError(await api(server, "DELETE", `/api/works/${work.id}`), 404, "work_not_found");
      const catalog = await readCatalog(server);
      assert.deepEqual(catalog.works.map((w) => w.title), ["Plain Title"]);
    });

    await t.test("catalog derives creators, tags and trending from works", async () => {
      const hot = await createWork(server, { title: "Hot One", creator: "Nyx", tier: "innocent", views: 100, tags: ["#Blue", "Night"] });
      await createWork(server, { title: "Other Creator", creator: "Vale", tier: "lewd", views: 5, tags: ["blue"] });
      const res = await api(server, "GET", "/api/catalog");
      assert.equal(res.status, 200);
      const { works, creators, trending, popularTags, recentlyUpdated } = res.json;
      assert.equal(works.length, 3);
      assert.deepEqual(
        creators.map((c) => ({ name: c.name, works: c.works, views: c.views })),
        [
          { name: "Nyx", works: 2, views: 100 },
          { name: "Vale", works: 1, views: 5 },
        ],
      );
      assert.equal(creators[0].slug, "nyx");
      assert.equal(trending[0].id, hot.id);
      assert.deepEqual(popularTags, ["blue", "night"]);
      assert.equal(recentlyUpdated.length, 3);
      assert.equal(recentlyUpdated[0].title, "Other Creator");
    });
  } finally {
    await server.stop();
  }
});

/* ------------------------------------------------------------------ */
/* Collections CRUD                                                   */
/* ------------------------------------------------------------------ */

test("collections: slug generation, CRUD and membership", async (t) => {
  const server = await startServer();
  try {
    let collection;
    await t.test("POST /api/collections derives a slug from the title", async () => {
      const res = await api(server, "POST", "/api/collections", {
        body: { title: "Velvet Hours", creator: "Nyx", tiers: ["lewd", "sinful", "lewd"], description: "After dark", tags: ["#Night"] },
      });
      assert.equal(res.status, 201, res.text);
      collection = res.json;
      assert.equal(collection.slug, "velvet-hours");
      assert.equal(collection.title, "Velvet Hours");
      assert.deepEqual(collection.tiers, ["lewd", "sinful"]);
      assert.equal(collection.description, "After dark");
      assert.deepEqual(collection.tags, ["night"]);
      assert.equal(collection.works, 0);
      assert.equal(collection.views, 0);
      assert.equal(collection.coverPhotoId, null);
    });

    await t.test("POST /api/collections validates slug and fields", async () => {
      assertApiError(await api(server, "POST", "/api/collections", { body: { title: "Velvet Hours", creator: "Nyx" } }), 409, "slug_taken");
      assertApiError(await api(server, "POST", "/api/collections", { body: { title: "X", creator: "Nyx", slug: "Velvet Hours" } }), 400, "invalid_field");
      assertApiError(await api(server, "POST", "/api/collections", { body: { title: "X", creator: "Nyx", slug: "-leading" } }), 400, "invalid_field");
      assertApiError(await api(server, "POST", "/api/collections", { body: { title: "X", creator: "Nyx", tiers: ["hot"] } }), 400, "invalid_field");
      assertApiError(await api(server, "POST", "/api/collections", { body: { title: "", creator: "Nyx" } }), 400, "invalid_field");
      assertApiError(await api(server, "POST", "/api/collections", { body: "[]" }), 400, "invalid_body");

      const fallback = await api(server, "POST", "/api/collections", { body: { title: "!!!", creator: "Nyx" } });
      assert.equal(fallback.status, 201);
      assert.equal(fallback.json.slug, "collection");
      const explicit = await api(server, "POST", "/api/collections", { body: { title: "Custom", creator: "Nyx", slug: "custom-slug-2" } });
      assert.equal(explicit.status, 201);
      assert.equal(explicit.json.slug, "custom-slug-2");
      await api(server, "DELETE", "/api/collections/custom-slug-2");
      await api(server, "DELETE", "/api/collections/collection");
    });

    await t.test("works can join, move between and leave collections", async () => {
      const work = await createWork(server, { title: "First", tier: "lewd", views: 9, collectionSlug: "velvet-hours" });
      assert.equal(work.collectionSlug, "velvet-hours");
      const second = await createWork(server, { title: "Second", tier: "sinful", views: 4, collectionSlug: "velvet-hours" });

      const list = await api(server, "GET", "/api/collections");
      assert.equal(list.status, 200);
      assert.equal(list.json.length, 1);
      assert.equal(list.json[0].works, 2);
      assert.equal(list.json[0].views, 13);

      const catalog = await api(server, "GET", "/api/catalog");
      assert.equal(catalog.json.collections[0].works, 2);
      assert.deepEqual(catalog.json.popularTags, ["night"]);

      const moved = await api(server, "PATCH", `/api/works/${second.id}`, { body: { collectionSlug: null } });
      assert.equal(moved.status, 200);
      assert.equal(moved.json.collectionSlug, null);
      assert.equal((await api(server, "GET", "/api/collections")).json[0].works, 1);
      assertApiError(await api(server, "PATCH", `/api/works/${second.id}`, { body: { collectionSlug: "ghost" } }), 400, "unknown_collection");
    });

    await t.test("PATCH /api/collections/:slug", async () => {
      const res = await api(server, "PATCH", `/api/collections/${collection.slug}`, {
        body: { title: "Velvet Nights", description: "Updated", tiers: ["innocent"] },
      });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.title, "Velvet Nights");
      assert.equal(res.json.slug, "velvet-hours");
      assert.equal(res.json.description, "Updated");
      assert.deepEqual(res.json.tiers, ["innocent"]);
      assert.equal(res.json.creator, "Nyx");
      assert.equal(res.json.works, 1);

      assertApiError(await api(server, "PATCH", `/api/collections/${collection.slug}`, { body: { tiers: "all" } }), 400, "invalid_field");
      assertApiError(await api(server, "PATCH", "/api/collections/ghost", { body: { title: "Ghost" } }), 404, "collection_not_found");
    });

    await t.test("DELETE /api/collections/:slug detaches its works", async () => {
      const res = await api(server, "DELETE", `/api/collections/${collection.slug}`);
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { ok: true, slug: "velvet-hours" });
      assert.deepEqual((await api(server, "GET", "/api/collections")).json, []);
      const works = (await api(server, "GET", "/api/works")).json;
      assert.ok(works.length > 0);
      assert.ok(works.every((w) => w.collectionSlug === null));
      assertApiError(await api(server, "DELETE", `/api/collections/${collection.slug}`), 404, "collection_not_found");
    });
  } finally {
    await server.stop();
  }
});

/* ------------------------------------------------------------------ */
/* Uploads + variants                                                 */
/* ------------------------------------------------------------------ */

test("uploads: formats, variants, limits and media serving", async (t) => {
  const server = await startServer();
  try {
    const fx = await fixtures();
    const work = await createWork(server);

    await t.test("PNG 1700x200 gets sm/md/lg WebP variants that are never enlarged", async () => {
      const res = await uploadPhotos(server, work.id, [{ buf: fx.png1700, type: "image/png", name: "wide.png" }]);
      assert.equal(res.status, 201, res.text);
      const [photo] = res.json.photos;
      assert.match(photo.file, /^[0-9a-f-]{36}\.png$/);
      assert.equal(photo.originalName, "wide.png");
      assert.equal(photo.width, 1700);
      assert.equal(photo.height, 200);
      assert.equal(photo.bytes, fx.png1700.length);
      assert.match(photo.dominantColor, /^#[0-9a-f]{6}$/);
      assert.equal(photo.order, 0);
      assert.equal(photo.url, `/media/${photo.file}`);
      assert.equal(res.json.coverPhotoId, photo.id);
      assert.equal(res.json.cover, photo.url);

      const expected = {
        sm: { width: 480, height: 56 },
        md: { width: 960, height: 113 },
        lg: { width: 1600, height: 188 },
      };
      assert.deepEqual(Object.keys(photo.variants).sort(), ["lg", "md", "sm"]);
      const media = await listMedia(server);
      for (const [tier, dims] of Object.entries(expected)) {
        const variant = photo.variants[tier];
        assert.equal(variant.file, photo.file.replace(/\.png$/, `-${tier}.webp`));
        assert.equal(variant.width, dims.width);
        assert.equal(variant.height, dims.height);
        assert.equal(variant.url, `/media/${variant.file}`);
        assert.ok(variant.bytes > 0 && variant.bytes < photo.bytes);
        const onDisk = await fs.readFile(path.join(server.mediaDir, variant.file));
        assert.equal(onDisk.length, variant.bytes);
        assert.equal(onDisk.subarray(0, 4).toString("ascii"), "RIFF");
        assert.equal(onDisk.subarray(8, 12).toString("ascii"), "WEBP");
        assert.ok(media.includes(variant.file));
      }
      assert.ok(media.includes(photo.file));
    });

    await t.test("JPEG and WebP uploads are stored with matching extensions", async () => {
      const res = await uploadPhotos(server, work.id, [
        { buf: fx.jpeg1700, type: "image/jpeg", name: "wide.jpg" },
        { buf: fx.webp1700, type: "application/octet-stream", name: "wide.webp" },
      ]);
      assert.equal(res.status, 201, res.text);
      const [jpeg, webp] = res.json.photos.slice(1);
      assert.match(jpeg.file, /\.jpg$/);
      assert.match(webp.file, /\.webp$/);
      assert.equal(webp.originalName, "wide.webp");
      assert.deepEqual([jpeg.order, webp.order], [1, 2]);
      assert.deepEqual(Object.keys(jpeg.variants).sort(), ["lg", "md", "sm"]);
      assert.deepEqual(Object.keys(webp.variants).sort(), ["lg", "md", "sm"]);
      assert.equal(res.json.photos.length, 3);
      assert.equal(res.json.coverPhotoId, res.json.photos[0].id);
      for (const p of [jpeg, webp]) {
        const served = await api(server, "GET", p.url);
        assert.equal(served.status, 200);
        assert.equal(served.buffer.length, p.bytes);
        assert.equal(served.headers.get("content-type"), p.file.endsWith(".jpg") ? "image/jpeg" : "image/webp");
      }
    });

    await t.test("1200x800 JPEG gets sm and md only (no upscaled lg)", async () => {
      const res = await uploadPhotos(server, work.id, [{ buf: fx.jpeg1200, type: "image/jpeg", name: "square.jpg" }]);
      assert.equal(res.status, 201, res.text);
      const photo = res.json.photos[3];
      assert.equal(photo.width, 1200);
      assert.equal(photo.height, 800);
      assert.deepEqual(Object.keys(photo.variants).sort(), ["md", "sm"]);
      assert.deepEqual([photo.variants.sm.width, photo.variants.sm.height], [480, 320]);
      assert.deepEqual([photo.variants.md.width, photo.variants.md.height], [960, 640]);
      assert.equal(photo.variants.lg, undefined);
      assert.equal(photo.order, 3);
    });

    await t.test("animated GIF keeps only sm variant and original stays animated", async () => {
      const res = await uploadPhotos(server, work.id, [{ buf: fx.gif800, type: "image/gif", name: "anim.gif" }]);
      assert.equal(res.status, 201, res.text);
      const photo = res.json.photos[4];
      assert.match(photo.file, /\.gif$/);
      assert.equal(photo.width, 800);
      assert.equal(photo.height, 600);
      assert.deepEqual(Object.keys(photo.variants), ["sm"]);
      assert.deepEqual([photo.variants.sm.width, photo.variants.sm.height], [480, 360]);
      const original = await api(server, "GET", photo.url);
      assert.equal(original.status, 200);
      assert.equal(original.headers.get("content-type"), "image/gif");
      assert.equal(original.buffer.subarray(0, 6).toString("ascii"), "GIF89a");
      const meta = await sharp(original.buffer).metadata();
      assert.equal(meta.pages, 2);
    });

    await t.test("small images skip variants and nested original names are sanitised", async () => {
      const res = await uploadPhotos(server, work.id, [
        { buf: fx.solidPng, type: "image/png", name: "C:\\Users\\me\\nested\\cover.png" },
      ]);
      assert.equal(res.status, 201, res.text);
      const photo = res.json.photos[5];
      assert.deepEqual(photo.variants, {});
      assert.equal(photo.originalName, "cover.png");
      assert.equal(photo.width, 64);
      assert.equal(photo.height, 48);
      assert.equal(photo.dominantColor, "#0a141e");
      assert.equal(photo.order, 5);
    });

    await t.test("rejects unsupported, mismatched, empty and malformed uploads without side effects", async () => {
      const before = await listMedia(server);
      const count = (await api(server, "GET", `/api/works/${work.id}`)).json.photos.length;

      assertApiError(await api(server, "POST", `/api/works/${work.id}/photos`, { body: new FormData() }), 400, "no_files");
      assertApiError(await api(server, "POST", `/api/works/${work.id}/photos`), 400, "no_files");
      assertApiError(await api(server, "POST", `/api/works/${work.id}/photos`, { body: { title: "x" } }), 400, "no_files");

      const wrongField = new FormData();
      wrongField.append("image", new Blob([fx.solidPng], { type: "image/png" }), "a.png");
      assertApiError(await api(server, "POST", `/api/works/${work.id}/photos`, { body: wrongField }), 400, "invalid_multipart");

      const malformed = await fetch(`${server.base}/api/works/${work.id}/photos`, {
        method: "POST",
        headers: {
          "content-type": "multipart/form-data; boundary=xyz",
          cookie: server.cookie,
          "x-coswaifus-csrf": server.csrf,
        },
        body: "garbage",
      });
      assert.equal(malformed.status, 400);
      assert.equal((await malformed.json()).error.code, "invalid_multipart");

      assertApiError(await uploadPhotos(server, work.id, [{ buf: fx.text, type: "text/plain", name: "notes.txt" }]), 415, "unsupported_media_type");
      assertApiError(await uploadPhotos(server, work.id, [{ buf: fx.svg, type: "image/svg+xml", name: "vector.svg" }]), 415, "unsupported_media_type");
      assertApiError(await uploadPhotos(server, work.id, [{ buf: Buffer.from("plain"), type: "image/bmp", name: "x.bmp" }]), 415, "unsupported_media_type");
      assertApiError(await uploadPhotos(server, work.id, [{ buf: fx.solidPng, type: "image/jpeg", name: "fake.jpg" }]), 400, "invalid_image");
      assertApiError(await uploadPhotos(server, work.id, [{ buf: fx.text, type: "image/png", name: "fake.png" }]), 400, "invalid_image");
      assertApiError(await uploadPhotos(server, work.id, [{ buf: Buffer.alloc(0), type: "image/png", name: "empty.png" }]), 400, "invalid_image");
      assertApiError(await uploadPhotos(server, work.id, [{ buf: fx.text, type: "application/octet-stream", name: "blob.bin" }]), 400, "invalid_image");

      const tooMany = Array.from({ length: 41 }, (_, i) => ({ buf: fx.solidPng, type: "image/png", name: `p${i}.png` }));
      assertApiError(await uploadPhotos(server, work.id, tooMany), 400, "invalid_multipart");

      const unknownWork = await uploadPhotos(server, "nope-000000", [{ buf: fx.solidPng, type: "image/png", name: "a.png" }]);
      assertApiError(unknownWork, 404, "work_not_found");

      assert.deepEqual(await listMedia(server), before);
      assert.equal((await api(server, "GET", `/api/works/${work.id}`)).json.photos.length, count);
    });

    await t.test("a corrupt-but-sniffable image still uploads without variants", async () => {
      const res = await uploadPhotos(server, work.id, [{ buf: fx.corruptPng, type: "image/png", name: "corrupt.png" }]);
      assert.equal(res.status, 201, res.text);
      const photo = res.json.photos.at(-1);
      assert.equal(photo.bytes, fx.corruptPng.length);
      assert.deepEqual(photo.variants, {});
      assert.ok((await listMedia(server)).includes(photo.file));
    });

    await t.test("media responses carry cache and security headers; HEAD has no body", async () => {
      const work2 = await createWork(server, { title: "Media Headers" });
      const photo = (await uploadPhotos(server, work2.id, [{ buf: fx.solidPng, type: "image/png", name: "solid.png" }])).json.photos[0];

      const get = await api(server, "GET", photo.url);
      assert.equal(get.status, 200);
      assert.equal(get.headers.get("content-type"), "image/png");
      assert.equal(get.headers.get("cache-control"), "public, max-age=31536000, immutable");
      assert.equal(get.headers.get("content-disposition"), "inline");
      assert.equal(get.headers.get("x-content-type-options"), "nosniff");
      assert.equal(get.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
      assert.deepEqual(get.buffer, fx.solidPng);

      const head = await rawRequest(server, photo.url, "HEAD");
      assert.equal(head.status, 200);
      assert.equal(head.body, "");
      assert.equal(head.type, "image/png");
    });

    await t.test("unknown and traversal media paths return JSON 404", async () => {
      const missing = await rawRequest(server, "/media/00000000-0000-4000-8000-000000000000.png");
      assert.equal(missing.status, 404);
      assert.equal(JSON.parse(missing.body).error.code, "media_not_found");
      const missingVariant = await rawRequest(server, "/media/00000000-0000-4000-8000-000000000000-sm.webp");
      assert.equal(missingVariant.status, 404);

      const traversalPaths = [
        "/media/../../catalog.json",
        "/media/../catalog.json",
        "/media/./catalog.json",
        "/media/..%2f..%2fcatalog.json",
        "/media/%2e%2e%2f%2e%2e%2fcatalog.json",
        "/media/%2E%2E%2Fcatalog.json",
        "/media/..%5c..%5ccatalog.json",
        "/media/%2fetc%2fpasswd",
        "/media/..%252f..%252fcatalog.json",
        "/media/catalog.json",
        "/media/",
        "/media",
        "/media/a%00b",
      ];
      for (const rawPath of traversalPaths) {
        const res = await rawRequest(server, rawPath);
        assert.equal(res.status, 404, rawPath);
        assert.equal(JSON.parse(res.body).error.code, "media_not_found", rawPath);
        assert.ok(!res.body.includes('"version"'), `${rawPath} leaked the catalog`);
      }
      const badEncoding = await rawRequest(server, "/media/%E0%A4%A");
      assert.equal(badEncoding.status, 400);
      assert.equal(JSON.parse(badEncoding.body).error.code, "bad_request");
    });
  } finally {
    await server.stop();
  }
});

/* ------------------------------------------------------------------ */
/* Photo lifecycle: cover, order, delete                              */
/* ------------------------------------------------------------------ */

test("photos: cover, reorder and deletion clean up files on disk", async (t) => {
  const server = await startServer();
  try {
    const fx = await fixtures();
    const work = await createWork(server, { title: "Lifecycle" });
    const other = await createWork(server, { title: "Bystander" });

    const upA = await uploadPhotos(server, work.id, [{ buf: fx.png1700, type: "image/png", name: "a.png" }]);
    const upB = await uploadPhotos(server, work.id, [{ buf: fx.solidPng, type: "image/png", name: "b.png" }]);
    const upC = await uploadPhotos(server, work.id, [{ buf: fx.png1700, type: "image/png", name: "c.png" }]);
    const [a] = upA.json.photos;
    const [, b] = upB.json.photos;
    const [, , c] = upC.json.photos;
    const otherPhoto = (await uploadPhotos(server, other.id, [{ buf: fx.solidPng, type: "image/png", name: "o.png" }])).json.photos[0];
    assert.equal(upC.json.photos.length, 3);
    assert.equal(upC.json.coverPhotoId, a.id);
    assert.equal(upC.json.cover, a.url);

    await t.test("PATCH coverPhotoId switches and clears the cover", async () => {
      const set = await api(server, "PATCH", `/api/works/${work.id}`, { body: { coverPhotoId: b.id } });
      assert.equal(set.status, 200);
      assert.equal(set.json.coverPhotoId, b.id);
      assert.equal(set.json.cover, b.url);

      const clear = await api(server, "PATCH", `/api/works/${work.id}`, { body: { coverPhotoId: null } });
      assert.equal(clear.status, 200);
      assert.equal(clear.json.coverPhotoId, null);
      assert.equal("cover" in clear.json, false);

      assertApiError(await api(server, "PATCH", `/api/works/${work.id}`, { body: { coverPhotoId: otherPhoto.id } }), 400, "unknown_photo");
      assertApiError(await api(server, "PATCH", `/api/works/${work.id}`, { body: { coverPhotoId: "missing" } }), 400, "unknown_photo");
      assertApiError(await api(server, "PATCH", `/api/works/${work.id}`, { body: { coverPhotoId: "../etc/passwd" } }), 400, "invalid_field");
      await api(server, "PATCH", `/api/works/${work.id}`, { body: { coverPhotoId: a.id } });
    });

    await t.test("PATCH photos/order reorders and validates the full id set", async () => {
      const res = await api(server, "PATCH", `/api/works/${work.id}/photos/order`, { body: { photoIds: [c.id, a.id, b.id] } });
      assert.equal(res.status, 200, res.text);
      assert.deepEqual(res.json.photos.map((p) => [p.id, p.order]), [[c.id, 0], [a.id, 1], [b.id, 2]]);

      const ids = res.json.photos.map((p) => p.id);
      assertApiError(await api(server, "PATCH", `/api/works/${work.id}/photos/order`, { body: { photoIds: [c.id, a.id] } }), 400, "invalid_photo_order");
      assertApiError(await api(server, "PATCH", `/api/works/${work.id}/photos/order`, { body: { photoIds: [c.id, a.id, a.id] } }), 400, "invalid_field");
      assertApiError(await api(server, "PATCH", `/api/works/${work.id}/photos/order`, { body: { photoIds: [...ids.slice(0, 2), otherPhoto.id] } }), 400, "invalid_photo_order");
      assertApiError(await api(server, "PATCH", `/api/works/${work.id}/photos/order`, { body: { photoIds: "nope" } }), 400, "invalid_field");
      assertApiError(await api(server, "PATCH", "/api/works/nope-000000/photos/order", { body: { photoIds: [] } }), 404, "work_not_found");

      const fetched = await api(server, "GET", `/api/works/${work.id}`);
      assert.deepEqual(fetched.json.photos.map((p) => p.id), [c.id, a.id, b.id]);
    });

    await t.test("DELETE photo removes original and variants and reassigns the cover", async () => {
      const mediaBefore = await listMedia(server);
      const removed = await api(server, "DELETE", `/api/works/${work.id}/photos/${a.id}`);
      assert.equal(removed.status, 200, removed.text);
      assert.deepEqual(removed.json.photos.map((p) => [p.id, p.order]), [[c.id, 0], [b.id, 1]]);
      assert.equal(removed.json.coverPhotoId, c.id);
      assert.equal(removed.json.cover, c.url);

      const mediaAfter = await listMedia(server);
      assert.ok(mediaBefore.includes(a.file));
      assert.ok(!mediaAfter.includes(a.file));
      for (const tier of ["sm", "md", "lg"]) {
        assert.ok(!mediaAfter.includes(a.variants[tier].file));
      }
      assert.ok(mediaAfter.includes(b.file));
      assert.ok(mediaAfter.includes(otherPhoto.file));
      assert.equal(mediaBefore.length - mediaAfter.length, 1 + 3);

      const missing = await api(server, "DELETE", `/api/works/${work.id}/photos/${a.id}`);
      assertApiError(missing, 404, "photo_not_found");
      assertApiError(await api(server, "DELETE", "/api/works/nope-000000/photos/abc"), 404, "work_not_found");
    });

    await t.test("deleting the last photo clears the cover", async () => {
      let state = (await api(server, "DELETE", `/api/works/${work.id}/photos/${c.id}`)).json;
      assert.equal(state.photos.length, 1);
      assert.equal(state.coverPhotoId, b.id);
      state = (await api(server, "DELETE", `/api/works/${work.id}/photos/${b.id}`)).json;
      assert.deepEqual(state.photos, []);
      assert.equal(state.coverPhotoId, null);
      assert.equal("cover" in state, false);
      const media = await listMedia(server);
      assert.deepEqual(media, [otherPhoto.file]);
    });

    await t.test("DELETE /api/works removes every photo file of that work only", async () => {
      const keep = await createWork(server, { title: "Keeper" });
      const kept = (await uploadPhotos(server, keep.id, [{ buf: fx.jpeg1200, type: "image/jpeg", name: "k.jpg" }])).json.photos[0];
      const temp = await createWork(server, { title: "Doomed" });
      const doomed = (await uploadPhotos(server, temp.id, [
        { buf: fx.png1700, type: "image/png", name: "d1.png" },
        { buf: fx.gif800, type: "image/gif", name: "d2.gif" },
      ])).json.photos;
      const doomedFiles = doomed.flatMap((p) => [p.file, ...Object.values(p.variants).map((v) => v.file)]);
      assert.equal(doomedFiles.length, 1 + 3 + 1 + 1);

      const res = await api(server, "DELETE", `/api/works/${temp.id}`);
      assert.equal(res.status, 200);
      const media = await listMedia(server);
      for (const file of doomedFiles) assert.ok(!media.includes(file), `${file} should be gone`);
      assert.ok(media.includes(otherPhoto.file));
      assert.ok(media.includes(kept.file));
      assert.ok(media.includes(kept.variants.md.file));
    });
  } finally {
    await server.stop();
  }
});

/* ------------------------------------------------------------------ */
/* Upload and backup size limits                                      */
/* ------------------------------------------------------------------ */

test("size limits: oversized uploads and backups are rejected without leftovers", async () => {
  const server = await startServer({ env: { COSWAIFUS_MAX_FILE_MB: "0.5", COSWAIFUS_MAX_BACKUP_MB: "0.05" } });
  try {
    const fx = await fixtures();
    const work = await createWork(server);

    const big = Buffer.alloc(Math.floor(0.5 * 1024 * 1024) + 1024, 7);
    assertApiError(await uploadPhotos(server, work.id, [{ buf: big, type: "image/png", name: "big.png" }]), 413, "file_too_large");
    assert.deepEqual(await listMedia(server), []);
    assert.equal((await api(server, "GET", `/api/works/${work.id}`)).json.photos.length, 0);

    const ok = await uploadPhotos(server, work.id, [{ buf: fx.solidPng, type: "image/png", name: "ok.png" }]);
    assert.equal(ok.status, 201);

    const restore = await api(server, "POST", "/api/restore", {
      body: backupForm(Buffer.alloc(60 * 1024, 1)),
    });
    assertApiError(restore, 413, "backup_too_large");
    assert.deepEqual(await listRoot(server), [".restore-uploads", ".session-secret", "catalog.json", "media"]);
    assert.deepEqual(await fs.readdir(path.join(server.storage, ".restore-uploads")), []);
    assert.equal((await api(server, "GET", `/api/works/${work.id}`)).json.photos.length, 1);
  } finally {
    await server.stop();
  }
});

/* ------------------------------------------------------------------ */
/* Backup -> mutate -> restore round trip                             */
/* ------------------------------------------------------------------ */

test("backup and restore: round trip, variant regeneration and rejection of bad archives", async (t) => {
  const server = await startServer();
  try {
    const fx = await fixtures();
    await api(server, "POST", "/api/collections", { body: { title: "Velvet Hours", creator: "Nyx", tags: ["#Night"] } });
    const work = await createWork(server, {
      title: "Midnight Reverie",
      description: "First",
      tags: ["Night", "studio"],
      collectionSlug: "velvet-hours",
      views: 7,
    });
    await uploadPhotos(server, work.id, [
      { buf: fx.png1700, type: "image/png", name: "cover.png" },
      { buf: fx.gif800, type: "image/gif", name: "anim.gif" },
    ]);
    const second = await createWork(server, { title: "Second Work", tier: "innocent" });
    await uploadPhotos(server, second.id, [{ buf: fx.solidPng, type: "image/png", name: "tiny.png" }]);

    const catalogBefore = (await api(server, "GET", "/api/catalog")).json;
    const worksBefore = (await api(server, "GET", "/api/works")).json;
    const mediaBefore = await listMedia(server);
    const workFiles = worksBefore[0].photos.flatMap((p) => [p.file, ...Object.values(p.variants).map((v) => v.file)]);
    assert.equal(mediaBefore.length, workFiles.length + 1);

    let backupZip;
    await t.test("GET /api/backup streams a ZIP with catalog.json and every referenced file", async () => {
      const res = await api(server, "GET", "/api/backup");
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "application/zip");
      assert.match(String(res.headers.get("content-disposition")), /^attachment; filename="coswaifus-backup-\d{8}T\d{6}Z\.zip"$/);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.buffer.subarray(0, 2).toString("ascii"), "PK");
      backupZip = res.buffer;

      const entries = new AdmZip(backupZip).getEntries().map((e) => e.entryName).sort();
      assert.deepEqual(entries, ["catalog.json", ...mediaBefore.map((name) => `media/${name}`)].sort());
      const catalogEntry = new AdmZip(backupZip).getEntries().find((e) => e.entryName === "catalog.json");
      const archived = JSON.parse(catalogEntry.getData().toString("utf8"));
      assert.equal(archived.works.length, 2);
      assert.equal(archived.collections.length, 1);
    });

    await t.test("restore brings back deleted works, collections and files byte-for-byte", async () => {
      assert.equal((await api(server, "DELETE", `/api/works/${work.id}`)).status, 200);
      assert.equal((await api(server, "DELETE", "/api/collections/velvet-hours")).status, 200);
      assert.equal((await api(server, "GET", `/api/works/${work.id}`)).status, 404);
      assert.deepEqual(await listMedia(server), [worksBefore[1].photos[0].file]);

      const res = await api(server, "POST", "/api/restore", { body: backupForm(backupZip) });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.works, 2);
      assert.equal(res.json.collections, 1);
      assert.equal(res.json.photos, 3);
      assert.equal(res.json.media, worksBefore.reduce((n, w) => n + w.photos.length, 0));
      assert.equal(res.json.variants, 4);
      assert.equal(res.json.generatedVariants, 0);
      assert.equal(res.json.backupBytes, backupZip.length);
      assert.equal(typeof res.json.restoredAt, "number");

      const catalogAfter = (await api(server, "GET", "/api/catalog")).json;
      assert.deepEqual(catalogAfter.works, catalogBefore.works);
      assert.deepEqual(catalogAfter.collections, catalogBefore.collections);
      assert.deepEqual(catalogAfter.creators, catalogBefore.creators);
      assert.deepEqual(catalogAfter.popularTags, catalogBefore.popularTags);
      assert.deepEqual((await api(server, "GET", "/api/works")).json, worksBefore);
      assert.deepEqual(await listMedia(server), mediaBefore);
      for (const p of worksBefore[0].photos) {
        const original = await api(server, "GET", p.url);
        assert.equal(original.status, 200);
        assert.equal(original.buffer.length, p.bytes);
        const variant = await api(server, "GET", p.variants.sm.url);
        assert.equal(variant.status, 200);
        assert.equal(variant.buffer.length, p.variants.sm.bytes);
      }
      assert.deepEqual(await listRoot(server), [".restore-uploads", ".session-secret", "catalog.json", "media"]);
      assert.deepEqual(await fs.readdir(path.join(server.storage, ".restore-uploads")), []);
    });

    await t.test("restore regenerates missing variants and keeps the catalog consistent", async () => {
      const stripped = new AdmZip();
      for (const entry of new AdmZip(backupZip).getEntries()) {
        if (/-(sm|md|lg)\.webp$/.test(entry.entryName)) continue;
        stripped.addFile(entry.entryName, entry.getData());
      }
      const res = await api(server, "POST", "/api/restore", { body: backupForm(stripped.toBuffer()) });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.variants, 0);
      assert.equal(res.json.generatedVariants, 4);

      const restored = (await api(server, "GET", `/api/works/${work.id}`)).json;
      assert.deepEqual(Object.keys(restored.photos[0].variants).sort(), ["lg", "md", "sm"]);
      assert.deepEqual(Object.keys(restored.photos[1].variants), ["sm"]);
      const media = await listMedia(server);
      for (const file of workFiles) assert.ok(media.includes(file), `${file} should be regenerated`);
      assert.deepEqual(media, mediaBefore);
      for (const p of restored.photos) {
        const variant = await api(server, "GET", p.variants.sm.url);
        assert.equal(variant.status, 200);
        assert.equal(variant.buffer.length, p.variants.sm.bytes);
      }
    });

    await t.test("malformed and unsafe archives are rejected and leave storage untouched", async () => {
      const validCatalog = JSON.stringify({ version: 1, works: [], collections: [] });
      const outsideMarker = path.join(server.storage, "..", "escape.txt");
      const cases = [
        { label: "garbage bytes", buf: Buffer.from("definitely not a zip"), message: /valid ZIP archive/ },
        { label: "truncated zip", buf: backupZip.subarray(0, 64), message: /valid ZIP archive/ },
        { label: "empty archive", buf: makeZip([]), message: /empty/ },
        {
          label: "catalog without works array",
          buf: makeZip([{ name: "catalog.json", data: JSON.stringify({ version: 1, collections: [] }) }]),
          message: /works array/,
        },
        {
          label: "catalog that is not an object",
          buf: makeZip([{ name: "catalog.json", data: JSON.stringify([1, 2, 3]) }]),
          message: /JSON object/,
        },
        {
          label: "missing catalog.json",
          buf: makeZip([{ name: "media/00000000-0000-4000-8000-000000000000.png", data: fx.solidPng }]),
          message: /missing catalog\.json/,
        },
        {
          label: "unexpected entry",
          buf: makeZip([{ name: "catalog.json", data: validCatalog }, { name: "notes.txt", data: "hi" }]),
          message: /unexpected entry/,
        },
        {
          label: "unexpected directory",
          buf: makeZip([{ name: "catalog.json", data: validCatalog }, { name: "evil/", data: "" }]),
          message: /unexpected directory/,
        },
        {
          label: "duplicate catalog.json",
          buf: makeZip([{ name: "catalog.json", data: validCatalog }, { name: "catalog.json", data: validCatalog }]),
          message: /duplicate catalog\.json|corrupt or unreadable/,
        },
        {
          label: "media path with subdirectory",
          buf: makeZip([{ name: "catalog.json", data: validCatalog }, { name: "media/sub/file.png", data: fx.solidPng }]),
          message: /unexpected entry/,
        },
        {
          label: "catalog with non-media filename",
          buf: makeZip([{ name: "catalog.json", data: validCatalog }, { name: "media/not-a-uuid.png", data: fx.solidPng }]),
          message: /unexpected entry/,
        },
        {
          label: "empty media file",
          buf: makeZip([
            { name: "catalog.json", data: JSON.stringify({ version: 1, works: [{ id: "w-1", title: "T", creator: "C", tier: "innocent", photos: [{ id: "p1", file: "00000000-0000-4000-8000-000000000000.png" }] }], collections: [] }) },
            { name: "media/00000000-0000-4000-8000-000000000000.png", data: "" },
          ]),
          message: /empty/,
        },
        { label: "invalid catalog JSON", buf: makeZip([{ name: "catalog.json", data: "{not json" }]), message: /not valid JSON/ },
        { label: "zip-slip ../evil.txt", buf: makeZip([{ name: "catalog.json", data: validCatalog }, { name: "../evil.txt", data: "pwned" }]), message: /unsafe entry path/ },
        { label: "zip-slip media/../../escape.txt", buf: makeZip([{ name: "catalog.json", data: validCatalog }, { name: "media/../../escape.txt", data: "pwned" }]), message: /unsafe entry path/ },
        { label: "absolute path entry", buf: makeZip([{ name: "catalog.json", data: validCatalog }, { name: "/tmp/umbra-escape.txt", data: "pwned" }]), message: /unsafe entry path/ },
        { label: "backslash traversal", buf: makeZip([{ name: "catalog.json", data: validCatalog }, { name: "media\\..\\..\\escape.txt", data: "pwned" }]), message: /unsafe entry path/ },
      ];

      const snapshot = await readCatalog(server);
      for (const { label, buf, message } of cases) {
        const res = await api(server, "POST", "/api/restore", { body: backupForm(buf) });
        assertApiError(res, 400, "invalid_backup");
        assert.match(res.json.error.message, message, label);
        assert.deepEqual(await readCatalog(server), snapshot, `${label}: catalog must be unchanged`);
        assert.deepEqual((await api(server, "GET", "/api/works")).json, worksBefore, `${label}: works must be unchanged`);
        assert.deepEqual(await listRoot(server), [".restore-uploads", ".session-secret", "catalog.json", "media"], label);
        assert.deepEqual(await fs.readdir(path.join(server.storage, ".restore-uploads")), [], label);
        assert.deepEqual(await listMedia(server), mediaBefore, label);
        await assert.rejects(fs.access(outsideMarker), label);
        await assert.rejects(fs.access("/tmp/umbra-escape.txt"), label);
      }
    });

    await t.test("restore rejects missing, wrong-field and multiple files", async () => {
      assertApiError(await api(server, "POST", "/api/restore"), 400, "no_backup");
      assertApiError(await api(server, "POST", "/api/restore", { body: new FormData() }), 400, "no_backup");
      assertApiError(await api(server, "POST", "/api/restore", { body: { backup: "x" } }), 400, "no_backup");
      assertApiError(await api(server, "POST", "/api/restore", { body: backupForm(backupZip, { field: "file" }) }), 400, "invalid_backup");

      const two = new FormData();
      two.append("backup", new Blob([backupZip], { type: "application/zip" }), "a.zip");
      two.append("backup", new Blob([backupZip], { type: "application/zip" }), "b.zip");
      assertApiError(await api(server, "POST", "/api/restore", { body: two }), 400, "invalid_backup");
      assert.deepEqual(await fs.readdir(path.join(server.storage, ".restore-uploads")), []);
    });

    await t.test("an archive with unreferenced extra media is accepted but only catalog files survive", async () => {
      const extra = new AdmZip();
      for (const entry of new AdmZip(backupZip).getEntries()) extra.addFile(entry.entryName, entry.getData());
      extra.addFile("media/11111111-1111-4111-8111-111111111111.png", fx.solidPng);
      const res = await api(server, "POST", "/api/restore", { body: backupForm(extra.toBuffer()) });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.media, worksBefore.reduce((n, w) => n + w.photos.length, 0));
      assert.deepEqual(await listMedia(server), mediaBefore);
    });
  } finally {
    await server.stop();
  }
});

/* ------------------------------------------------------------------ */
/* Admin authentication                                                */
/* ------------------------------------------------------------------ */

function setCookieHeader(res) {
  if (typeof res.headers.getSetCookie === "function") {
    return res.headers.getSetCookie().join("\n");
  }
  return res.headers.get("set-cookie") || "";
}

test("admin auth: generated password, session lifecycle and restart persistence", async (t) => {
  const storage = path.join(await makeTempDir(), "storage");
  await fs.mkdir(storage, { recursive: true });
  await fs.writeFile(path.join(storage, "catalog.json"), EMPTY_CATALOG, "utf8");

  let server = await startServer({ storage, autoAuth: false, injectPassword: false });
  try {
    const passwordFile = path.join(storage, "admin-password.txt");
    const secretFile = path.join(storage, ".session-secret");
    const password = await fs.readFile(passwordFile, "utf8");
    const secret = await fs.readFile(secretFile, "utf8");
    let sessionCookie;
    let csrf;

    await t.test("generates a strong password and session secret with owner-only permissions", async () => {
      assert.ok(password.length >= 20, "generated password should be reasonably long");
      assert.equal(password.trim(), password);
      assert.ok(secret.trim().length >= 32, "session secret should be long");
      assert.equal((await fs.stat(passwordFile)).mode & 0o777, 0o600);
      assert.equal((await fs.stat(secretFile)).mode & 0o777, 0o600);
      assert.ok(server.log().includes(passwordFile), "startup log should name the password file");
      assert.ok(!server.log().includes(password), "startup log must not contain the password");
      assert.ok(!server.log().includes(secret.trim()), "startup log must not contain the session secret");
    });

    await t.test("login sets an HttpOnly SameSite=Lax cookie and session reports the CSRF token", async () => {
      const bad = await loginAdmin(server, "definitely-wrong");
      assertApiError(bad, 401, "invalid_credentials");
      assert.equal(bad.json.error.message, "Invalid password");
      assert.equal(bad.cookie, "");

      const login = await loginAdmin(server, password);
      assert.equal(login.status, 200, login.text);
      assert.equal(login.json.authenticated, true);
      assert.equal(login.json.method, "cookie");
      assert.equal(login.json.remember, false);
      assert.ok(login.csrfToken);
      const header = setCookieHeader(login);
      assert.match(header, /coswaifus_admin=/);
      assert.match(header, /HttpOnly/i);
      assert.match(header, /SameSite=Lax/i);
      assert.match(header, /Path=\//i);
      assert.doesNotMatch(header, /;\s*Secure/i);
      assert.match(header, /Max-Age=43200/i);
      const expiresMs = Date.parse(login.json.expiresAt);
      const deltaHours = (expiresMs - Date.now()) / (60 * 60 * 1000);
      assert.ok(deltaHours > 11.9 && deltaHours <= 12.01, `expected ~12h session, got ${deltaHours}h`);
      sessionCookie = login.cookie;
      csrf = login.csrfToken;

      const session = await api(server, "GET", "/api/admin/session", { headers: { cookie: sessionCookie } });
      assert.equal(session.status, 200);
      assert.equal(session.json.authenticated, true);
      assert.equal(session.json.method, "cookie");
      assert.equal(session.json.csrfToken, csrf);
      assert.equal(session.json.expiresAt, login.json.expiresAt);
      assert.equal(session.json.remember, false);

      const anonymous = await api(server, "GET", "/api/admin/session");
      assert.equal(anonymous.status, 200);
      assert.deepEqual(anonymous.json, { authenticated: false });
    });

    await t.test("legacy umbra_admin cookie and x-umbra-csrf header are accepted and migrated", async () => {
      const fresh = await loginAdmin(server, password);
      assert.equal(fresh.status, 200, fresh.text);
      assert.match(fresh.cookie, /^coswaifus_admin=/);
      const legacyCookie = fresh.cookie.replace(/^coswaifus_admin=/, "umbra_admin=");
      const session = await api(server, "GET", "/api/admin/session", {
        headers: { cookie: legacyCookie },
        anonymous: true,
      });
      assert.equal(session.json.authenticated, true);
      const cookies = setCookieHeader(session);
      assert.match(cookies, /coswaifus_admin=/);
      assert.match(cookies, /umbra_admin=;/);

      const created = await api(server, "POST", "/api/works", {
        headers: { cookie: legacyCookie, "x-umbra-csrf": fresh.csrfToken },
        anonymous: true,
        body: { title: "Legacy cookie work", creator: "Nyx", tier: "innocent" },
      });
      assert.equal(created.status, 201, created.text);
      const removed = await api(server, "DELETE", `/api/works/${created.json.id}`, {
        headers: { cookie: fresh.cookie, "x-coswaifus-csrf": fresh.csrfToken },
        anonymous: true,
      });
      assert.equal(removed.status, 200, removed.text);
    });

    await t.test("remember-me extends the cookie and session to seven days", async () => {
      const login = await loginAdmin(server, password, { remember: true });
      assert.equal(login.status, 200, login.text);
      assert.equal(login.json.remember, true);
      assert.match(setCookieHeader(login), /Max-Age=604800/i);
      const deltaDays = (Date.parse(login.json.expiresAt) - Date.now()) / (24 * 60 * 60 * 1000);
      assert.ok(deltaDays > 6.98 && deltaDays <= 7.01, `expected ~7d session, got ${deltaDays}d`);
      const session = await api(server, "GET", "/api/admin/session", { headers: { cookie: login.cookie } });
      assert.equal(session.json.remember, true);
      assert.equal(session.json.csrfToken, login.csrfToken);
    });

    await t.test("logout needs the CSRF token, revokes the session and clears the cookie", async () => {
      const noCsrf = await api(server, "POST", "/api/admin/logout", {
        headers: { cookie: sessionCookie },
        anonymous: true,
      });
      assertApiError(noCsrf, 403, "csrf_required");
      const still = await api(server, "GET", "/api/admin/session", { headers: { cookie: sessionCookie } });
      assert.equal(still.json.authenticated, true);

      const wrongCsrf = await api(server, "POST", "/api/admin/logout", {
        headers: { cookie: sessionCookie, "x-coswaifus-csrf": "nope" },
        anonymous: true,
      });
      assertApiError(wrongCsrf, 403, "csrf_required");

      const out = await api(server, "POST", "/api/admin/logout", {
        headers: { cookie: sessionCookie, "x-coswaifus-csrf": csrf },
        anonymous: true,
      });
      assert.equal(out.status, 200, out.text);
      assert.deepEqual(out.json, { ok: true });
      const cleared = setCookieHeader(out);
      assert.match(cleared, /coswaifus_admin=;/);
      assert.match(cleared, /umbra_admin=;/);
      assert.match(cleared, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/i);

      const reused = await api(server, "GET", "/api/admin/session", { headers: { cookie: sessionCookie } });
      assert.deepEqual(reused.json, { authenticated: false });
      const rejected = await api(server, "POST", "/api/works", {
        headers: { cookie: sessionCookie, "x-coswaifus-csrf": csrf },
        anonymous: true,
        body: { title: "Should fail", creator: "Nyx", tier: "innocent" },
      });
      assertApiError(rejected, 401, "unauthorized");
    });

    await t.test("session cookies are marked Secure when the request arrives over HTTPS", async () => {
      const login = await loginAdmin(server, password, { headers: { "x-forwarded-proto": "https" } });
      assert.equal(login.status, 200, login.text);
      assert.match(setCookieHeader(login), /;\s*Secure/i);
    });

    await t.test("auth files and the active session survive a backup restore", async () => {
      const login = await loginAdmin(server, password);
      assert.equal(login.status, 200, login.text);
      server.cookie = login.cookie;
      server.csrf = login.csrfToken;

      const created = await api(server, "POST", "/api/works", {
        body: { title: "Generated-password work", creator: "Nyx", tier: "innocent" },
      });
      assert.equal(created.status, 201, created.text);
      const backup = await api(server, "GET", "/api/backup");
      assert.equal(backup.status, 200);
      const removed = await api(server, "DELETE", `/api/works/${created.json.id}`);
      assert.equal(removed.status, 200, removed.text);
      const restore = await api(server, "POST", "/api/restore", { body: backupForm(backup.buffer) });
      assert.equal(restore.status, 200, restore.text);
      assert.equal(restore.json.works, 1);
      assert.ok((await listRoot(server)).includes("admin-password.txt"));
      assert.ok((await listRoot(server)).includes(".session-secret"));
      assert.equal(await fs.readFile(passwordFile, "utf8"), password);
      const session = await api(server, "GET", "/api/admin/session", { headers: { cookie: login.cookie } });
      assert.equal(session.json.authenticated, true);
    });

    await t.test("sessions survive a server restart with the same secret and password", async () => {
      const login = await loginAdmin(server, password);
      const oldCookie = login.cookie;
      await server.stop();
      server = await startServer({ storage, autoAuth: false, injectPassword: false });
      const session = await api(server, "GET", "/api/admin/session", { headers: { cookie: oldCookie } });
      assert.equal(session.json.authenticated, true);
      assert.ok(session.json.csrfToken);
      assert.equal(await fs.readFile(passwordFile, "utf8"), password);
    });

    await t.test("changing the password invalidates cookies issued under the old one", async () => {
      const login = await loginAdmin(server, password);
      await server.stop();
      server = await startServer({
        storage,
        env: { COSWAIFUS_ADMIN_PASSWORD: "rotated-admin-password-42" },
        autoAuth: false,
      });
      const oldSession = await api(server, "GET", "/api/admin/session", { headers: { cookie: login.cookie } });
      assert.deepEqual(oldSession.json, { authenticated: false });
      assertApiError(await loginAdmin(server, password), 401, "invalid_credentials");
      const rotated = await loginAdmin(server, "rotated-admin-password-42");
      assert.equal(rotated.status, 200, rotated.text);
      assert.equal(await fs.readFile(passwordFile, "utf8"), password, "env password must not rewrite the file");
    });
  } finally {
    await server.stop();
  }
});

test("admin auth: password precedence, CSRF and rate limiting", async (t) => {
  const TOKEN = "legacy-token-as-password-91c2";
  const TOKEN_SERVER = await startServer({ env: { COSWAIFUS_ADMIN_TOKEN: TOKEN }, autoAuth: false });
  try {
    const login = await loginAdmin(TOKEN_SERVER, TOKEN);
    assert.equal(login.status, 200, login.text);
    const created = await api(TOKEN_SERVER, "POST", "/api/works", {
      headers: { cookie: login.cookie, "x-coswaifus-csrf": login.csrfToken },
      anonymous: true,
      body: { title: "Cookie via legacy password", creator: "Nyx", tier: "innocent" },
    });
    assert.equal(created.status, 201, created.text);
    assert.ok(!(await listRoot(TOKEN_SERVER)).includes("admin-password.txt"));
  } finally {
    await TOKEN_SERVER.stop();
  }

  const PASSWORD = "cookie-flow-admin-pass-55";
  const server = await startServer({ env: { COSWAIFUS_ADMIN_PASSWORD: PASSWORD }, autoAuth: false });
  try {
    const login = await loginAdmin(server, PASSWORD);
    assert.equal(login.status, 200, login.text);
    const authHeaders = { cookie: login.cookie, "x-coswaifus-csrf": login.csrfToken };

    await t.test("cookie sessions require a matching CSRF header on unsafe methods", async () => {
      assertApiError(
        await api(server, "POST", "/api/works", {
          headers: { cookie: login.cookie },
          anonymous: true,
          body: { title: "No CSRF", creator: "Nyx", tier: "innocent" },
        }),
        403,
        "csrf_required",
      );
      assertApiError(
        await api(server, "POST", "/api/works", {
          headers: { cookie: login.cookie, "x-coswaifus-csrf": "wrong-token" },
          anonymous: true,
          body: { title: "Wrong CSRF", creator: "Nyx", tier: "innocent" },
        }),
        403,
        "csrf_required",
      );
      const created = await api(server, "POST", "/api/works", {
        headers: authHeaders,
        anonymous: true,
        body: { title: "Cookie authorises writes", creator: "Nyx", tier: "innocent" },
      });
      assert.equal(created.status, 201, created.text);
      assert.equal((await api(server, "GET", `/api/works/${created.json.id}`)).json.title, "Cookie authorises writes");

      const backup = await api(server, "GET", "/api/backup", {
        headers: { cookie: login.cookie },
        anonymous: true,
      });
      assert.equal(backup.status, 200);
      assert.equal(backup.buffer.subarray(0, 2).toString("ascii"), "PK");
    });

    await t.test("wrong, tampered, and missing cookies are rejected", async () => {
      const tampered = login.cookie.replace(/.$/, (ch) => (ch === "A" ? "B" : "A"));
      for (const cookie of [undefined, "umbra_admin=nonsense", tampered]) {
        const headers = cookie ? { cookie } : {};
        const session = await api(server, "GET", "/api/admin/session", { headers, anonymous: true });
        assert.deepEqual(session.json, { authenticated: false });
        assertApiError(
          await api(server, "POST", "/api/works", {
            headers,
            anonymous: true,
            body: { title: "Blocked", creator: "Nyx", tier: "innocent" },
          }),
          401,
          "unauthorized",
        );
      }
      assertApiError(
        await api(server, "GET", "/api/backups", { headers: { cookie: "umbra_admin=bad" }, anonymous: true }),
        401,
        "unauthorized",
      );
      assert.deepEqual((await readCatalog(server)).works.length, 1);
    });

    await t.test("public reads stay open without authentication", async () => {
      for (const urlPath of ["/api/health", "/api/catalog", "/api/works", "/api/collections"]) {
        assert.equal((await api(server, "GET", urlPath, { anonymous: true })).status, 200, urlPath);
      }
    });

    await t.test("failed logins are rate-limited after five attempts and reset on success", async () => {
      const rateServer = await startServer({ env: { COSWAIFUS_ADMIN_PASSWORD: PASSWORD }, autoAuth: false });
      try {
        for (let i = 0; i < 4; i += 1) {
          const attempt = await loginAdmin(rateServer, `wrong-${i}`);
          assertApiError(attempt, 401, "invalid_credentials");
        }
        const good = await loginAdmin(rateServer, PASSWORD);
        assert.equal(good.status, 200, good.text);

        for (let i = 0; i < 5; i += 1) {
          const attempt = await loginAdmin(rateServer, `still-wrong-${i}`);
          assertApiError(attempt, 401, "invalid_credentials");
        }
        const limitedAgain = await loginAdmin(rateServer, "another-wrong");
        assertApiError(limitedAgain, 429, "rate_limited");
        const retryAfterHeader = limitedAgain.headers.get("retry-after");
        assert.ok(retryAfterHeader && Number.isInteger(Number(retryAfterHeader)), "Retry-After header expected");
        assert.ok(Number(retryAfterHeader) >= 1 && Number(retryAfterHeader) <= 900);
        assert.equal(limitedAgain.json.error.retryAfter, Number(retryAfterHeader));
        assert.match(limitedAgain.json.error.message, /Too many failed login attempts/);
        assert.equal(limitedAgain.cookie, "");

        // A throttled IP only blocks WRONG passwords: the owner's correct
        // password still works and clears the counter for that IP.
        const goodWhileLimited = await loginAdmin(rateServer, PASSWORD);
        assert.equal(goodWhileLimited.status, 200, goodWhileLimited.text);
        assert.equal(goodWhileLimited.json.authenticated, true);
        const resetWrong = await loginAdmin(rateServer, "still-wrong");
        assertApiError(resetWrong, 401, "invalid_credentials");

        // Another IP is unaffected by this IP's failures.
        const otherIp = await loginAdmin(rateServer, PASSWORD, { headers: { "x-forwarded-for": "203.0.113.7" } });
        assert.equal(otherIp.status, 200, otherIp.text);
      } finally {
        await rateServer.stop();
      }
    });

    await t.test("malformed login bodies fail cleanly without issuing cookies", async () => {
      const empty = await loginAdmin(server, "");
      assertApiError(empty, 401, "invalid_credentials");
      assert.equal(empty.cookie, "");
      const malformed = await fetch(`${server.base}/api/admin/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-json",
      });
      assert.equal(malformed.status, 400);
      assert.equal(setCookieHeader({ headers: malformed.headers }), "");
    });
  } finally {
    await server.stop();
  }
});

test("admin auth: session helpers enforce expiry, CSRF and revocation", async () => {
  const storage = path.join(await makeTempDir(), "storage");
  try {
    const auth = await createAdminAuth({
      storageDir: storage,
      env: { COSWAIFUS_ADMIN_PASSWORD: "helper-pass-42" },
      log: { info() {} },
      loginDelayMs: 0,
    });
    assert.equal(auth.verifyPassword("helper-pass-42"), true);
    assert.equal(auth.verifyPassword("wrong"), false);
    assert.equal(auth.verifyPassword(""), false);

    const session = auth.createSession({ remember: false, now: Date.now() - 60_000 });
    assert.ok(auth.verifySessionToken(session.token));
    assert.equal(auth.verifySessionToken(session.token, session.payload.exp + 1), null);
    assert.equal(auth.verifyCsrf(session.payload, session.csrfToken), true);
    assert.equal(auth.verifyCsrf(session.payload, `${session.csrfToken}x`), false);
    assert.equal(auth.verifyCsrf(session.payload, ""), false);

    const tampered = `${session.token.slice(0, -1)}${session.token.endsWith("A") ? "B" : "A"}`;
    assert.equal(auth.verifySessionToken(tampered), null);

    auth.revokeSession(session.payload);
    assert.equal(auth.verifySessionToken(session.token), null);

    const remember = auth.createSession({ remember: true });
    assert.equal(remember.ttlMs, 7 * 24 * 60 * 60 * 1000);
    assert.equal(remember.payload.remember, true);

    const rotated = await createAdminAuth({
      storageDir: storage,
      env: { COSWAIFUS_ADMIN_PASSWORD: "a-different-password" },
      log: { info() {} },
      loginDelayMs: 0,
    });
    assert.equal(rotated.verifySessionToken(remember.token), null);

    for (let i = 0; i < 5; i += 1) auth.recordFailedLogin("203.0.113.7");
    const limited = auth.checkLoginRateLimit("203.0.113.7");
    assert.equal(limited.limited, true);
    assert.ok(limited.retryAfter >= 1 && limited.retryAfter <= 15 * 60);
    assert.equal(auth.checkLoginRateLimit("203.0.113.8").limited, false);
    auth.resetFailedLogins("203.0.113.7");
    assert.equal(auth.checkLoginRateLimit("203.0.113.7").limited, false);
  } finally {
    await removeTempDir(storage);
  }
});

/* ------------------------------------------------------------------ */
/* Legacy admin token protection                                      */
/* ------------------------------------------------------------------ */

test("COSWAIFUS_ADMIN_TOKEN guards every mutating endpoint", async (t) => {
  const TOKEN = "test-admin-token-7f3a";
  const server = await startServer({ env: { COSWAIFUS_ADMIN_TOKEN: TOKEN }, autoAuth: false });
  try {
    const fx = await fixtures();
    const bearer = { authorization: `Bearer ${TOKEN}` };
    let work;
    let photo;

    await t.test("requests without or with a wrong token get 401", async () => {
      const wrong = [
        undefined,
        { authorization: "Bearer wrong-token" },
        { authorization: `Token ${TOKEN}` },
        { authorization: TOKEN },
        { authorization: "Bearer " },
        { "x-admin-token": "wrong-token" },
      ];
      const calls = [
        ["POST", "/api/works", { title: "Blocked", creator: "Nyx", tier: "innocent" }],
        ["POST", "/api/collections", { title: "Blocked", creator: "Nyx" }],
        ["GET", "/api/backup", undefined],
        ["POST", "/api/restore", undefined],
        ["GET", "/api/backups", undefined],
        ["POST", "/api/backups", undefined],
      ];
      for (const headers of wrong) {
        for (const [method, urlPath, body] of calls) {
          const res = await api(server, method, urlPath, { headers, body });
          assertApiError(res, 401, "unauthorized");
          assert.equal(res.json.error.message, "Admin authentication required");
        }
      }
      assert.deepEqual((await readCatalog(server)).works, []);
    });

    await t.test("an authenticated create succeeds while anonymous mutations stay blocked", async () => {
      const created = await api(server, "POST", "/api/works", {
        headers: bearer,
        body: { title: "Seeded Work", creator: "Nyx", tier: "innocent" },
      });
      assert.equal(created.status, 201, created.text);
      assertApiError(await api(server, "PATCH", `/api/works/${created.json.id}`, { body: { views: 9 } }), 401, "unauthorized");
      assertApiError(await api(server, "DELETE", `/api/works/${created.json.id}`), 401, "unauthorized");
      assert.equal((await api(server, "GET", `/api/works/${created.json.id}`)).json.views, 0);
    });

    await t.test("Bearer token authorises writes", async () => {
      const created = await api(server, "POST", "/api/works", {
        headers: bearer,
        body: { title: "Authorised Work", creator: "Nyx", tier: "innocent" },
      });
      assert.equal(created.status, 201, created.text);
      work = created.json;

      const lower = await api(server, "PATCH", `/api/works/${work.id}`, {
        headers: { authorization: `bearer ${TOKEN}` },
        body: { views: 3 },
      });
      assert.equal(lower.status, 200);
      assert.equal(lower.json.views, 3);

      const spaced = await api(server, "PATCH", `/api/works/${work.id}`, {
        headers: { authorization: `Bearer   ${TOKEN}` },
        body: { views: 4 },
      });
      assert.equal(spaced.status, 200);
      assert.equal(spaced.json.views, 4);

      const xHeader = await api(server, "PATCH", `/api/works/${work.id}`, {
        headers: { "x-admin-token": TOKEN },
        body: { views: 5 },
      });
      assert.equal(xHeader.status, 200);
      assert.equal(xHeader.json.views, 5);
    });

    await t.test("photo endpoints and delete require the token", async () => {
      assertApiError(await uploadPhotos(server, work.id, [{ buf: fx.solidPng, type: "image/png", name: "a.png" }]), 401, "unauthorized");
      const up = await api(server, "POST", `/api/works/${work.id}/photos`, {
        headers: bearer,
        body: photosForm([{ buf: fx.solidPng, type: "image/png", name: "a.png" }]),
      });
      assert.equal(up.status, 201, up.text);
      photo = up.json.photos[0];

      assertApiError(await api(server, "DELETE", `/api/works/${work.id}/photos/${photo.id}`), 401, "unauthorized");
      assertApiError(await api(server, "PATCH", `/api/works/${work.id}/photos/order`, { body: { photoIds: [photo.id] } }), 401, "unauthorized");
      assertApiError(await api(server, "PATCH", `/api/works/${work.id}`, { body: { title: "Hijacked" } }), 401, "unauthorized");
      assertApiError(await api(server, "DELETE", `/api/works/${work.id}`), 401, "unauthorized");
      assertApiError(await api(server, "PATCH", "/api/collections/x", { body: { title: "x" } }), 401, "unauthorized");
      assertApiError(await api(server, "DELETE", "/api/collections/x"), 401, "unauthorized");
      assert.equal((await api(server, "GET", `/api/works/${work.id}`)).json.title, "Authorised Work");
    });

    await t.test("reads and media stay public", async () => {
      for (const urlPath of ["/api/health", "/api/catalog", "/api/works", `/api/works/${work.id}`, "/api/collections"]) {
        assert.equal((await api(server, "GET", urlPath)).status, 200, urlPath);
      }
      assert.equal((await api(server, "GET", photo.url)).status, 200);
    });

    await t.test("backup and restore work with the token", async () => {
      const backup = await api(server, "GET", "/api/backup", { headers: bearer });
      assert.equal(backup.status, 200);
      const removed = await api(server, "DELETE", `/api/works/${work.id}`, { headers: bearer });
      assert.equal(removed.status, 200);
      const restore = await api(server, "POST", "/api/restore", { headers: bearer, body: backupForm(backup.buffer) });
      assert.equal(restore.status, 200, restore.text);
      assert.equal(restore.json.works, 2);
      assert.equal(restore.json.photos, 1);
      assert.equal((await api(server, "GET", "/api/works")).json.length, 2);
      assert.equal((await api(server, "GET", `/api/works/${work.id}`)).status, 200);
    });
  } finally {
    await server.stop();
  }
});

/* ------------------------------------------------------------------ */
/* Persistence across restarts                                        */
/* ------------------------------------------------------------------ */

test("data persists across a server restart", async () => {
  const fx = await fixtures();
  const root = await makeTempDir();
  const storage = path.join(root, "storage");
  const first = await startServer({ storage });
  let work;
  let photo;
  let catalog;
  try {
    await api(first, "POST", "/api/collections", { body: { title: "Velvet Hours", creator: "Nyx" } });
    work = await createWork(first, { title: "Persisted", collectionSlug: "velvet-hours", tags: ["Night"], views: 11 });
    const uploaded = await uploadPhotos(first, work.id, [{ buf: fx.jpeg1200, type: "image/jpeg", name: "p.jpg" }]);
    assert.equal(uploaded.status, 201, uploaded.text);
    work = uploaded.json;
    photo = work.photos[0];
    catalog = (await api(first, "GET", "/api/catalog")).json;
  } finally {
    await first.stop();
  }

  const second = await startServer({ storage });
  try {
    assert.deepEqual((await api(second, "GET", "/api/catalog")).json, catalog);
    assert.deepEqual((await api(second, "GET", `/api/works/${work.id}`)).json, work);
    const served = await api(second, "GET", photo.url);
    assert.equal(served.status, 200);
    assert.equal(served.buffer.length, photo.bytes);
    const variant = await api(second, "GET", photo.variants.md.url);
    assert.equal(variant.status, 200);
    assert.equal(variant.buffer.length, photo.variants.md.bytes);
    const removed = await api(second, "DELETE", `/api/works/${work.id}`);
    assert.equal(removed.status, 200);
    assert.deepEqual(await listMedia(second), []);
  } finally {
    await second.stop();
    await removeTempDir(root);
  }
});

/* ------------------------------------------------------------------ */
/* Automatic backup scheduler endpoints                               */
/* ------------------------------------------------------------------ */

test("backup scheduler: disabled by env, manual snapshots are listed and downloadable", async (t) => {
  const server = await startServer({ env: { COSWAIFUS_BACKUP_ENABLED: "0" } });
  try {
    await createWork(server, { title: "Snapshot Me" });

    await t.test("no automatic backups when COSWAIFUS_BACKUP_ENABLED=0", async () => {
      const res = await api(server, "GET", "/api/backups");
      assert.equal(res.status, 200);
      assert.equal(res.json.enabled, false);
      assert.equal(res.json.keep, 7);
      assert.equal(res.json.intervalHours, 24);
      assert.deepEqual(res.json.backups, []);
      await assert.rejects(fs.access(path.join(server.storage, "backups")));
    });

    let backup;
    await t.test("POST /api/backups writes a snapshot to <storage>/backups", async () => {
      const res = await api(server, "POST", "/api/backups");
      assert.equal(res.status, 201, res.text);
      backup = res.json.backup;
      assert.match(backup.file, /^coswaifus-backup-\d{8}-\d{6}(?:-\d+)?\.zip$/);
      assert.ok(backup.bytes > 0);
      assert.equal(typeof backup.createdAt, "string");
      assert.deepEqual(res.json.backups.map((b) => b.file), [backup.file]);

      const onDisk = await fs.readdir(path.join(server.storage, "backups"));
      assert.deepEqual(onDisk, [backup.file]);
      const list = await api(server, "GET", "/api/backups");
      assert.equal(list.json.backups[0].file, backup.file);
      assert.equal(list.json.backups[0].bytes, backup.bytes);
    });

    await t.test("legacy umbra-backup-*.zip files remain listed, downloadable and restorable", async () => {
      const backupDir = path.join(server.storage, "backups");
      const legacyName = "umbra-backup-20260101-000000.zip";
      const sourceBytes = await fs.readFile(path.join(backupDir, backup.file));
      await fs.writeFile(path.join(backupDir, legacyName), sourceBytes);
      const list = await api(server, "GET", "/api/backups");
      assert.ok(list.json.backups.some((entry) => entry.file === legacyName));
      const download = await api(server, "GET", `/api/backups/${legacyName}`);
      assert.equal(download.status, 200);
      assert.equal(download.buffer.subarray(0, 2).toString("ascii"), "PK");
      const restore = await api(server, "POST", "/api/restore", {
        body: backupForm(sourceBytes, { name: legacyName }),
      });
      assert.equal(restore.status, 200, restore.text);
    });

    await t.test("GET /api/backups/:file downloads the snapshot and blocks traversal", async () => {
      const res = await api(server, "GET", `/api/backups/${backup.file}`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "application/zip");
      assert.equal(res.headers.get("content-disposition"), `attachment; filename="${backup.file}"`);
      assert.equal(res.buffer.subarray(0, 2).toString("ascii"), "PK");
      const entries = new AdmZip(res.buffer).getEntries().map((e) => e.entryName);
      assert.ok(entries.includes("catalog.json"));

      for (const rawPath of [
        "/api/backups/umbra-backup-missing.zip",
        "/api/backups/..%2fcatalog.json",
        "/api/backups/%2e%2e%2fcatalog.json",
        "/api/backups/..%5ccatalog.json",
        "/api/backups/not-a-backup.zip",
        "/api/backups/catalog.json",
      ]) {
        const bad = await rawRequest(server, rawPath, "GET", { cookie: server.cookie });
        assert.equal(bad.status, 404, rawPath);
        assert.equal(JSON.parse(bad.body).error.code, "backup_not_found", rawPath);
      }
    });

    await t.test("retention cleanup counts and prunes legacy umbra-backup-*.zip files", async () => {
      const backupDir = path.join(server.storage, "backups");
      const source = await fs.readFile(path.join(backupDir, backup.file));
      const oldTime = new Date("2020-01-01T00:00:00.000Z");
      const legacyNames = Array.from({ length: 8 }, (_, i) => `umbra-backup-2020010${i + 1}-000000.zip`);
      for (const name of legacyNames) {
        const target = path.join(backupDir, name);
        await fs.writeFile(target, source);
        await fs.utimes(target, oldTime, oldTime);
      }
      const created = await api(server, "POST", "/api/backups");
      assert.equal(created.status, 201, created.text);
      const list = await api(server, "GET", "/api/backups");
      assert.equal(list.json.backups.length, 7);
      const remaining = await fs.readdir(backupDir);
      assert.ok(legacyNames.some((name) => !remaining.includes(name)), "old legacy snapshots should be pruned");
      assert.ok(remaining.includes(created.json.backup.file));
    });
  } finally {
    await server.stop();
  }
});
