/*
 * Audit-fix regression tests: security headers (H1/M5), public URL handling
 * (H2), trust proxy + Secure cookies (M1), login throttling semantics (M2),
 * OG fallback + rate limit (M4), restore-in-progress recovery (L1).
 *
 * Same isolation as test-api.mjs: every server gets an ephemeral port and a
 * throwaway COSWAIFUS_STORAGE_DIR. The real storage/ directory is never touched.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PASSWORD = "audit-fix-password-123";
const STARTUP_TIMEOUT_MS = 15000;
const STOP_TIMEOUT_MS = 5000;

const servers = new Set();
const tempDirs = new Set();

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function makeTempDir(prefix = "umbra-audit-") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.add(dir);
  return dir;
}

async function startServer({ storage, env = {}, autoAuth = false } = {}) {
  const port = await freePort();
  const storageDir = storage ?? path.join(await makeTempDir(), "storage");
  const clean = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("COSWAIFUS_") && !key.startsWith("UMBRA_") && key !== "PORT" && key !== "PUBLIC_URL") clean[key] = value;
  }
  const childEnv = {
    ...clean,
    PORT: String(port),
    COSWAIFUS_STORAGE_DIR: storageDir,
    COSWAIFUS_BACKUP_ENABLED: "0",
    COSWAIFUS_ADMIN_PASSWORD: PASSWORD,
    ...env,
  };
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
    child,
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
    const res = await fetch(`${server.base}/api/admin/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: PASSWORD }),
    });
    assert.equal(res.status, 200, "auto login failed");
    server.cookie = cookieFromResponse(res);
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
    const name = pair ? pair.split("=")[0] : "";
    if (name === "coswaifus_admin" || name === "umbra_admin") pairs.push(pair);
  }
  return pairs.join("; ");
}

async function api(server, method, urlPath, { body, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  let payload;
  if (body !== undefined) {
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

test("security headers on app routes and media", async (t) => {
  const dist = await makeTempDir("umbra-audit-dist-");
  await fs.writeFile(path.join(dist, "index.html"), "<!doctype html><title>Coswaifus Audit</title><div id=root></div>");
  const server = await startServer({ env: { COSWAIFUS_DIST_DIR: dist } });
  try {
    const home = await api(server, "GET", "/");
    assert.equal(home.status, 200);

    await t.test("app responses carry the baseline security headers", () => {
      assert.equal(home.headers.get("x-frame-options"), "DENY");
      assert.equal(home.headers.get("x-content-type-options"), "nosniff");
      assert.equal(home.headers.get("cross-origin-opener-policy"), "same-origin");
      assert.equal(home.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
      assert.match(String(home.headers.get("permissions-policy")), /camera=\(\)/);
      assert.equal(home.headers.get("x-powered-by"), null);
    });

    await t.test("CSP locks down scripts, frames, objects and form targets", () => {
      const csp = String(home.headers.get("content-security-policy") || "");
      assert.match(csp, /default-src 'self'/);
      assert.match(csp, /script-src 'self'/);
      assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
      assert.match(csp, /style-src 'self' 'unsafe-inline'/);
      assert.match(csp, /img-src[^;]*'self'/);
      assert.match(csp, /img-src[^;]*data:/);
      assert.match(csp, /img-src[^;]*blob:/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.match(csp, /base-uri 'self'/);
      assert.match(csp, /form-action 'self'/);
      assert.match(csp, /object-src 'none'/);
      assert.doesNotMatch(csp, /upgrade-insecure-requests/);
    });

    await t.test("API responses carry the same headers", () => {
      const health = api(server, "GET", "/api/health");
      return health.then((res) => {
        assert.equal(res.headers.get("x-frame-options"), "DENY");
        assert.match(String(res.headers.get("content-security-policy")), /default-src 'self'/);
      });
    });

    await t.test("HSTS is only sent on HTTPS requests", () => {
      assert.equal(home.headers.get("strict-transport-security"), null);
    });

    await t.test("/media responses use a locked-down sandbox CSP", async () => {
      const login = await api(server, "POST", "/api/admin/login", { body: { password: PASSWORD } });
      const cookie = cookieFromResponse(login);
      const csrf = login.json.csrfToken;
      const created = await api(server, "POST", "/api/works", {
        headers: { cookie, "x-coswaifus-csrf": csrf },
        body: { title: "CSP Media", creator: "Nyx", tier: "innocent" },
      });
      assert.equal(created.status, 201, created.text);
      const sharp = (await import("sharp")).default;
      const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#223344" } })
        .png()
        .toBuffer();
      const form = new FormData();
      form.append("photos", new Blob([png], { type: "image/png" }), "a.png");
      const upload = await fetch(`${server.base}/api/works/${created.json.id}/photos`, {
        method: "POST",
        headers: { cookie, "x-coswaifus-csrf": csrf },
        body: form,
      });
      assert.equal(upload.status, 201);
      const uploaded = await upload.json();
      const photo = uploaded.photos[0];
      const media = await api(server, "GET", photo.url);
      assert.equal(media.status, 200);
      assert.equal(media.headers.get("content-type"), "image/png");
      const csp = String(media.headers.get("content-security-policy") || "");
      assert.match(csp, /default-src 'none'/);
      assert.match(csp, /sandbox/);
      assert.equal(media.headers.get("x-content-type-options"), "nosniff");
      assert.equal(media.headers.get("cache-control"), "public, max-age=31536000, immutable");
    });
  } finally {
    await server.stop();
  }
});

test("robots/sitemap base URL ignores Host headers and is not publicly cached", async (t) => {
  const env = { COSWAIFUS_PUBLIC_URL: "https://archive.example.test" };
  const server = await startServer({ env });
  try {
    await t.test("configured COSWAIFUS_PUBLIC_URL wins over a hostile Host header", async () => {
      const robots = await api(server, "GET", "/robots.txt", {
        headers: { host: "evil.example", "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" },
      });
      assert.equal(robots.status, 200);
      assert.match(robots.text, /Sitemap: https:\/\/archive\.example\.test\/sitemap\.xml/);
      assert.doesNotMatch(robots.text, /evil\.example/);
      assert.equal(robots.headers.get("cache-control"), "no-store");

      const sitemap = await api(server, "GET", "/sitemap.xml", { headers: { host: "evil.example" } });
      assert.equal(sitemap.status, 200);
      assert.match(sitemap.text, /<loc>https:\/\/archive\.example\.test\/<\/loc>/);
      assert.doesNotMatch(sitemap.text, /evil\.example/);
      assert.equal(sitemap.headers.get("cache-control"), "no-store");
    });

    await t.test("without COSWAIFUS_PUBLIC_URL the placeholder origin is used, never the request host", async () => {
      const bare = await startServer({ env: {} });
      try {
        const robots = await api(bare, "GET", "/robots.txt", { headers: { host: "attacker.example" } });
        assert.match(robots.text, /instabox\.tech\/sitemap\.xml/);
        assert.doesNotMatch(robots.text, /attacker\.example/);
      } finally {
        await bare.stop();
      }
    });
  } finally {
    await server.stop();
  }
});

test("trust proxy: Secure cookies and HSTS only for a trusted HTTPS proxy hop", async (t) => {
  const server = await startServer({ env: {} });
  try {
    await t.test("direct HTTP login is not Secure and has no HSTS", async () => {
      const res = await api(server, "POST", "/api/admin/login", { body: { password: PASSWORD } });
      assert.equal(res.status, 200);
      const header = res.headers.get("set-cookie") || "";
      assert.doesNotMatch(header, /;\s*Secure/i);
      assert.equal(res.headers.get("strict-transport-security"), null);
    });

    await t.test("X-Forwarded-Proto from a trusted proxy marks the cookie Secure and sends HSTS", async () => {
      const res = await api(server, "POST", "/api/admin/login", {
        headers: { "x-forwarded-proto": "https" },
        body: { password: PASSWORD },
      });
      assert.equal(res.status, 200);
      const header = res.headers.get("set-cookie") || "";
      assert.match(header, /;\s*Secure/i);
      assert.match(String(res.headers.get("strict-transport-security")), /max-age=\d+/);
    });

    await t.test("COSWAIFUS_TRUST_PROXY=false ignores X-Forwarded-Proto entirely", async () => {
      const untrusted = await startServer({ env: { COSWAIFUS_TRUST_PROXY: "false" } });
      try {
        const res = await api(untrusted, "POST", "/api/admin/login", {
          headers: { "x-forwarded-proto": "https" },
          body: { password: PASSWORD },
        });
        assert.equal(res.status, 200);
        const header = res.headers.get("set-cookie") || "";
        assert.doesNotMatch(header, /;\s*Secure/i);
        assert.equal(res.headers.get("strict-transport-security"), null);
      } finally {
        await untrusted.stop();
      }
    });

    await t.test("COSWAIFUS_HSTS=0 disables HSTS even over HTTPS", async () => {
      const noHsts = await startServer({ env: { COSWAIFUS_HSTS: "0" } });
      try {
        const res = await api(noHsts, "POST", "/api/admin/login", {
          headers: { "x-forwarded-proto": "https" },
          body: { password: PASSWORD },
        });
        assert.equal(res.status, 200);
        assert.match(res.headers.get("set-cookie") || "", /;\s*Secure/i);
        assert.equal(res.headers.get("strict-transport-security"), null);
      } finally {
        await noHsts.stop();
      }
    });
  } finally {
    await server.stop();
  }
});

test("login throttling blocks wrong passwords only and is per client IP", async () => {
  const server = await startServer({ env: {} });
  try {
    const spoofed = { "x-forwarded-for": "198.51.100.10" };
    for (let i = 0; i < 5; i += 1) {
      const bad = await api(server, "POST", "/api/admin/login", { headers: spoofed, body: { password: `wrong-${i}` } });
      assert.equal(bad.status, 401);
    }
    const blocked = await api(server, "POST", "/api/admin/login", { headers: spoofed, body: { password: "wrong-again" } });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1);

    const owner = await api(server, "POST", "/api/admin/login", { headers: spoofed, body: { password: PASSWORD } });
    assert.equal(owner.status, 200, "correct password must not be locked out");
    assert.ok(owner.json.csrfToken);

    const other = await api(server, "POST", "/api/admin/login", {
      headers: { "x-forwarded-for": "198.51.100.99" },
      body: { password: PASSWORD },
    });
    assert.equal(other.status, 200);
  } finally {
    await server.stop();
  }
});

test("OG cards: shared fallback for unknown slugs and a per-IP rate limit", async () => {
  const server = await startServer({ env: { COSWAIFUS_OG_RATE_MAX: "5", COSWAIFUS_OG_RATE_WINDOW_SECONDS: "60" } });
  try {
    const first = await api(server, "GET", "/og/tag/never-heard-of-it.png");
    const second = await api(server, "GET", "/og/tag/totally-different-slug.png");
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(first.headers.get("content-type"), "image/png");
    assert.equal(first.headers.get("etag"), second.headers.get("etag"), "unknown slugs share one card");
    assert.deepEqual(first.buffer, second.buffer);

    for (let i = 0; i < 3; i += 1) {
      const ok = await api(server, "GET", `/og/creator/someone-${i}.png`);
      assert.equal(ok.status, 200);
    }
    const limited = await api(server, "GET", "/og/creator/someone.png");
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) >= 1);

    const otherIp = await api(server, "GET", "/og/creator/someone.png", { headers: { "x-forwarded-for": "203.0.113.55" } });
    assert.equal(otherIp.status, 200);
  } finally {
    await server.stop();
  }
});

test("an interrupted restore is rolled back on the next boot", async () => {
  const root = await makeTempDir("umbra-audit-restore-");
  const storageDir = path.join(root, "storage");
  const first = await startServer({ storage: storageDir });
  let backupBuffer;
  try {
    const login = await api(first, "POST", "/api/admin/login", { body: { password: PASSWORD } });
    const cookie = cookieFromResponse(login);
    const csrf = login.json.csrfToken;
    const created = await api(first, "POST", "/api/works", {
      headers: { cookie, "x-coswaifus-csrf": csrf },
      body: { title: "Original Work", creator: "Nyx", tier: "innocent" },
    });
    assert.equal(created.status, 201, created.text);
    const backup = await fetch(`${first.base}/api/backup`, { headers: { cookie } });
    assert.equal(backup.status, 200);
    backupBuffer = Buffer.from(await backup.arrayBuffer());
  } finally {
    await first.stop();
  }

  // Simulate a crash mid-swap: rollback copies exist, live catalog/media are
  // gone, and the marker file is still present.
  const markerToken = "11111111-2222-3333-4444-555555555555";
  await fs.rename(path.join(storageDir, "media"), path.join(storageDir, `.rollback-media-${markerToken}`));
  await fs.rename(path.join(storageDir, "catalog.json"), path.join(storageDir, `.rollback-catalog-${markerToken}.json`));
  await fs.writeFile(
    path.join(storageDir, ".restore-in-progress.json"),
    JSON.stringify({ token: markerToken, startedAt: new Date().toISOString() }),
    "utf8",
  );
  assert.ok(backupBuffer && backupBuffer.length > 0);

  const second = await startServer({ storage: storageDir });
  try {
    const catalog = await api(second, "GET", "/api/catalog");
    assert.equal(catalog.status, 200);
    assert.equal(catalog.json.works.length, 1, "previous catalog must be recovered");
    assert.equal(catalog.json.works[0].title, "Original Work");
    await assert.rejects(fs.access(path.join(storageDir, ".restore-in-progress.json")));
    await assert.rejects(fs.access(path.join(storageDir, `.rollback-media-${markerToken}`)));
    await assert.rejects(fs.access(path.join(storageDir, `.rollback-catalog-${markerToken}.json`)));
    assert.match(second.log(), /restore was interrupted/);
  } finally {
    await second.stop();
  }
});

test("frontend identifiers: canonical keys, classes and legacy migration", async () => {
  const storage = await import("../src/archive/archiveStorage.ts");
  assert.equal(storage.CATALOG_STORAGE_KEY, "coswaifus:archive:catalog");
  assert.equal(storage.FAVORITES_STORAGE_KEY, "coswaifus:archive:favorites");
  assert.equal(storage.SESSION_STORAGE_KEY, "coswaifus:archive:session");
  assert.equal(storage.AGE_OK_STORAGE_KEY, "coswaifus:archive:age-ok");
  assert.equal(storage.LEGACY_FAVORITES_STORAGE_KEY, "umbra:archive:favorites");
  assert.equal(storage.LEGACY_AGE_OK_STORAGE_KEY, "umbra:archive:age-ok");

  const map = new Map();
  const fakeStorage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    clear: () => map.clear(),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
  };
  const previousWindow = globalThis.window;
  globalThis.window = { localStorage: fakeStorage };
  try {
    map.set(storage.LEGACY_FAVORITES_STORAGE_KEY, JSON.stringify(["work-1"]));
    assert.equal(
      storage.readStorageItem(storage.FAVORITES_STORAGE_KEY, storage.LEGACY_FAVORITES_STORAGE_KEY),
      JSON.stringify(["work-1"]),
    );
    assert.equal(map.get(storage.FAVORITES_STORAGE_KEY), JSON.stringify(["work-1"]), "legacy read migrates to canonical key");

    storage.writeStorageItem(
      storage.FAVORITES_STORAGE_KEY,
      storage.LEGACY_FAVORITES_STORAGE_KEY,
      JSON.stringify(["work-1", "work-2"]),
    );
    assert.equal(map.get(storage.FAVORITES_STORAGE_KEY), JSON.stringify(["work-1", "work-2"]));
    assert.equal(map.has(storage.LEGACY_FAVORITES_STORAGE_KEY), false, "writing clears legacy key");

    map.set(storage.LEGACY_AGE_OK_STORAGE_KEY, JSON.stringify({ ok: true, at: "2026-01-01T00:00:00.000Z" }));
    assert.equal(
      storage.readStorageItem(storage.AGE_OK_STORAGE_KEY, storage.LEGACY_AGE_OK_STORAGE_KEY),
      JSON.stringify({ ok: true, at: "2026-01-01T00:00:00.000Z" }),
    );
    assert.ok(map.has(storage.AGE_OK_STORAGE_KEY));

    map.set(storage.LEGACY_SESSION_STORAGE_KEY, JSON.stringify({ email: "ada@example.com", name: "Ada" }));
    assert.equal(
      storage.readStorageItem(storage.SESSION_STORAGE_KEY, storage.LEGACY_SESSION_STORAGE_KEY),
      JSON.stringify({ email: "ada@example.com", name: "Ada" }),
    );
    storage.removeStorageItem(storage.SESSION_STORAGE_KEY, storage.LEGACY_SESSION_STORAGE_KEY);
    assert.equal(map.has(storage.SESSION_STORAGE_KEY), false);
    assert.equal(map.has(storage.LEGACY_SESSION_STORAGE_KEY), false);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }

  const seo = await fs.readFile(path.join(REPO_ROOT, "src/archive/ArchiveSeo.tsx"), "utf8");
  assert.match(seo, /const JSONLD_ID = "coswaifus-seo-jsonld"/);
  assert.match(seo, /LEGACY_JSONLD_ID = "umbra-seo-jsonld"/);
  assert.match(seo, /script#\$\{JSONLD_ID\}, script#\$\{LEGACY_JSONLD_ID\}/);

  const api = await fs.readFile(path.join(REPO_ROOT, "src/archive/archiveApi.ts"), "utf8");
  assert.match(api, /export const CSRF_HEADER = "x-coswaifus-csrf"/);
  assert.match(api, /export const LEGACY_CSRF_HEADER = "x-umbra-csrf"/);
  assert.match(api, /coswaifus-backup-\$\{timestampForFilename\(\)\}\.zip/);

  const layout = await fs.readFile(path.join(REPO_ROOT, "src/archive/ArchiveLayout.tsx"), "utf8");
  assert.match(layout, /className="coswaifus umbra"/);
  const icons = await fs.readFile(path.join(REPO_ROOT, "src/archive/ArchiveIcons.tsx"), "utf8");
  assert.match(icons, /export function CoswaifusMark/);
  assert.match(icons, /export const UmbraMark = CoswaifusMark/);
  const css = await fs.readFile(path.join(REPO_ROOT, "src/styles/archive.css"), "utf8");
  assert.match(css, /:is\(\.coswaifus, \.umbra\)/);
});
