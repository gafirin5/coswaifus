/*
 * End-to-end tests for Coswaifus Archive running in R2 / S3 object-storage mode.
 *
 * Each test group spawns its own server (server/index.mjs) on a free ephemeral
 * port with a throwaway COSWAIFUS_STORAGE_DIR, pointed at an in-process mock S3
 * endpoint (SigV4 verified) and a mock public CDN origin. No real R2 calls and
 * no real credentials are used; the production ./storage directory and any
 * server already running on PORT=5173 are never touched.
 *
 * Run with:  node --test scripts/test-r2-mode.mjs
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
import crypto from "node:crypto";
import { promises as fs } from "node:fs";

const require = createRequire(import.meta.url);
const sharp = require("sharp");
const AdmZip = require("adm-zip");

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STARTUP_TIMEOUT_MS = 15000;
const STOP_TIMEOUT_MS = 8000;
const TEST_ADMIN_PASSWORD = "test-admin-password-7f3a";

const AK = "TESTACCESSKEY123";
const SK = "TESTSECRETKEY456/with+chars";
const REGION = "auto";
const BUCKET = "umbra-media-test";
const PREFIX = "umbra";

/* ------------------------------------------------------------------ */
/* Fixtures                                                           */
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

let fixturesPromise;
function fixtures() {
  fixturesPromise ??= (async () => {
    const raw = noisePixels(1700, 200);
    const png1700 = await sharp(raw, { raw: { width: 1700, height: 200, channels: 3 } }).png().toBuffer();
    const jpeg1200 = await sharp(noisePixels(1200, 800, 0x0badf00d), {
      raw: { width: 1200, height: 800, channels: 3 },
    })
      .jpeg({ quality: 92 })
      .toBuffer();
    const solidPng = await sharp({
      create: { width: 64, height: 48, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png()
      .toBuffer();
    return { png1700, jpeg1200, solidPng };
  })();
  return fixturesPromise;
}

/* ------------------------------------------------------------------ */
/* Mock S3 endpoint (SigV4 verified) + mock public origin             */
/* ------------------------------------------------------------------ */

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}
function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data).digest();
}
function xmlEscape(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function decodePath(p) {
  return p.split("/").map((s) => decodeURIComponent(s)).join("/");
}

function startMockS3({ pageSize = 2 } = {}) {
  const objects = new Map();
  const requests = [];
  let fault = null;
  let lastAuthError = null;

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, "http://127.0.0.1");
    const [, bucket, ...rest] = url.pathname.split("/");
    const key = decodePath(rest.join("/"));
    requests.push({
      method: req.method,
      bucket,
      key,
      query: Object.fromEntries(url.searchParams.entries()),
      headers: req.headers,
    });

    function verifySigV4() {
      const auth = req.headers.authorization || "";
      const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(auth);
      if (!m) return "malformed authorization header";
      const [, ak, dateStamp, region, signedHeadersList, signature] = m;
      if (ak !== AK) return "unknown access key";
      if (region !== REGION) return "wrong region";
      const amzDate = req.headers["x-amz-date"];
      if (!amzDate || !amzDate.startsWith(dateStamp)) return "x-amz-date missing or mismatched";
      const payloadHash = req.headers["x-amz-content-sha256"];
      if (!payloadHash) return "missing x-amz-content-sha256";
      if (payloadHash !== sha256(body)) return "payload hash mismatch";
      if (!req.headers.host || !req.headers.host.startsWith("127.0.0.1:")) return "host header is not the mock endpoint";
      const signedNames = signedHeadersList.split(";");
      for (const name of signedNames) {
        if (!(name in req.headers)) return `signed header ${name} was not sent`;
      }
      for (const name of Object.keys(req.headers)) {
        if (["authorization", "connection", "accept", "accept-encoding", "accept-language", "user-agent", "sec-fetch-mode", "content-length"].includes(name)) continue;
        if (!signedNames.includes(name)) return `sent header ${name} was not signed`;
      }
      const canonicalHeaders = [...signedNames].sort().map((n) => `${n}:${String(req.headers[n]).trim().replace(/\s+/g, " ")}\n`).join("");
      const params = [...url.searchParams.entries()]
        .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
        .sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1))
        .map(([k, v]) => `${k}=${v}`)
        .join("&");
      const canonicalRequest = [req.method, url.pathname, params, canonicalHeaders, signedHeadersList, payloadHash].join("\n");
      const scope = `${dateStamp}/${region}/s3/aws4_request`;
      const sts = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
      const kDate = hmac(`AWS4${SK}`, dateStamp);
      const kRegion = hmac(kDate, region);
      const kService = hmac(kRegion, "s3");
      const kSigning = hmac(kService, "aws4_request");
      const expected = crypto.createHmac("sha256", kSigning).update(sts).digest("hex");
      if (expected !== signature) return "signature mismatch";
      return null;
    }

    function sendError(status, code, message) {
      res.writeHead(status, { "content-type": "application/xml" });
      res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${xmlEscape(code)}</Code><Message>${xmlEscape(message)}</Message><RequestId>mock-req-1</RequestId></Error>`);
    }

    const authError = verifySigV4();
    if (authError) {
      lastAuthError = authError;
      return sendError(403, "SignatureDoesNotMatch", authError);
    }
    if (bucket !== BUCKET) return sendError(404, "NoSuchBucket", "bucket missing");
    if (fault) {
      const f = fault;
      fault = null;
      return sendError(f.status, f.code, f.message);
    }

    if (req.method === "PUT") {
      const etag = `"${sha256(body).slice(0, 32)}"`;
      const metadata = {};
      for (const [name, value] of Object.entries(req.headers)) {
        if (name.startsWith("x-amz-meta-")) metadata[name.slice(11)] = value;
      }
      objects.set(key, {
        body,
        etag,
        contentType: req.headers["content-type"] || "application/octet-stream",
        cacheControl: req.headers["cache-control"] || "",
        metadata,
        lastModified: new Date("2026-01-02T03:04:05.000Z"),
      });
      res.writeHead(200, { etag });
      return res.end();
    }
    if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") || "";
      const token = url.searchParams.get("continuation-token") || "";
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = token ? Number(Buffer.from(token, "base64").toString("utf8")) : 0;
      const slice = keys.slice(start, start + pageSize);
      const next = start + pageSize < keys.length ? Buffer.from(String(start + pageSize), "utf8").toString("base64") : "";
      const contents = slice
        .map((k) => {
          const o = objects.get(k);
          return `<Contents><Key>${xmlEscape(k)}</Key><LastModified>${o.lastModified.toISOString()}</LastModified><ETag>${xmlEscape(o.etag)}</ETag><Size>${o.body.byteLength}</Size></Contents>`;
        })
        .join("");
      res.writeHead(200, { "content-type": "application/xml" });
      return res.end(
        `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><Prefix>${xmlEscape(prefix)}</Prefix><IsTruncated>${next ? "true" : "false"}</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""}${contents}</ListBucketResult>`,
      );
    }
    const obj = objects.get(key);
    if (req.method === "GET" || req.method === "HEAD") {
      if (!obj) {
        res.writeHead(404, { "content-type": "application/xml" });
        return res.end("<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>");
      }
      const headers = {
        "content-type": obj.contentType,
        "content-length": String(obj.body.byteLength),
        etag: obj.etag,
        "last-modified": obj.lastModified.toUTCString(),
      };
      if (obj.cacheControl) headers["cache-control"] = obj.cacheControl;
      for (const [k, v] of Object.entries(obj.metadata)) headers[`x-amz-meta-${k}`] = v;
      res.writeHead(200, headers);
      return res.end(req.method === "HEAD" ? undefined : obj.body);
    }
    if (req.method === "DELETE") {
      const existed = objects.delete(key);
      res.writeHead(existed ? 204 : 404);
      return res.end();
    }
    return sendError(405, "MethodNotAllowed", req.method);
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        endpoint: `http://127.0.0.1:${port}`,
        objects,
        requests,
        getLastAuthError: () => lastAuthError,
        setFault: (f) => {
          fault = f;
        },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

/* Public origin that serves the mock bucket's objects by full key path. */
function startMockPublic(objects) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const key = decodePath(url.pathname.replace(/^\/+/, ""));
    requests.push({ method: req.method, key });
    const obj = objects.get(key);
    if (!obj) {
      res.writeHead(404, { "content-type": "text/plain" });
      return res.end("not found");
    }
    res.writeHead(200, {
      "content-type": obj.contentType,
      "content-length": String(obj.body.byteLength),
      "cache-control": obj.cacheControl,
      etag: obj.etag,
    });
    return res.end(req.method === "HEAD" ? undefined : obj.body);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        base: `http://127.0.0.1:${server.address().port}`,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

/* ------------------------------------------------------------------ */
/* Server harness                                                     */
/* ------------------------------------------------------------------ */

export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

export const servers = new Set();
export const tempDirs = new Set();

export async function makeTempDir(prefix = "umbra-r2-test-") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.add(dir);
  return dir;
}

export async function startServer({ storage, env = {} } = {}) {
  const port = await freePort();
  const storageDir = storage ?? path.join(await makeTempDir(), "storage");
  const clean = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("COSWAIFUS_") && !key.startsWith("UMBRA_") && key !== "PORT") clean[key] = value;
  }
  const childEnv = {
    ...clean,
    PORT: String(port),
    COSWAIFUS_STORAGE_DIR: storageDir,
    COSWAIFUS_BACKUP_ENABLED: "0",
    COSWAIFUS_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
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
    mediaDir: path.join(storageDir, "media"),
    child,
    cookie: null,
    csrf: null,
    log: () => output,
    exitPromise,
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
  const login = await api(server, "POST", "/api/admin/login", {
    body: { password: TEST_ADMIN_PASSWORD },
    anonymous: true,
  });
  const setCookies = typeof login.headers.getSetCookie === "function" ? login.headers.getSetCookie() : [login.headers.get("set-cookie")];
  const pair = (setCookies || [])
    .map((raw) => String(raw || "").split(";")[0])
    .find((p) => p.startsWith("coswaifus_admin=") || p.startsWith("umbra_admin="));
  if (login.status !== 200 || !pair || !login.json?.csrfToken) {
    await server.stop();
    throw new Error(`auto login failed (${login.status}): ${login.text.slice(0, 300)}\n${output}`);
  }
  server.cookie = pair;
  server.csrf = login.json.csrfToken;
  return server;
}

async function api(server, method, urlPath, { body, headers = {}, anonymous = false } = {}) {
  const finalHeaders = { ...headers };
  const lower = new Set(Object.keys(finalHeaders).map((k) => k.toLowerCase()));
  const unsafe = !["GET", "HEAD", "OPTIONS"].includes(String(method).toUpperCase());
  if (!anonymous && server.cookie && !lower.has("cookie") && !lower.has("authorization") && !lower.has("x-admin-token")) {
    finalHeaders.cookie = server.cookie;
    if (unsafe && server.csrf && !lower.has("x-coswaifus-csrf") && !lower.has("x-umbra-csrf")) finalHeaders["x-coswaifus-csrf"] = server.csrf;
  }
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    finalHeaders["content-type"] ??= "application/json";
    payload = typeof body === "string" ? body : JSON.stringify(body);
  }
  const res = await fetch(`${server.base}${urlPath}`, {
    method,
    headers: finalHeaders,
    body: payload,
    redirect: "manual",
  });
  const buffer = Buffer.from(await res.arrayBuffer());
  let json;
  try {
    json = JSON.parse(buffer.toString("utf8"));
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, buffer, json, text: buffer.toString("utf8") };
}

async function createWork(server, overrides = {}) {
  const res = await api(server, "POST", "/api/works", {
    body: { title: "R2 Work", creator: "Nyx", tier: "lewd", ...overrides },
  });
  assert.equal(res.status, 201, res.text);
  return res.json;
}

async function uploadPhotos(server, workId, entries) {
  const form = new FormData();
  for (const entry of entries) form.append("photos", new Blob([entry.buf], { type: entry.type }), entry.name);
  return api(server, "POST", `/api/works/${workId}/photos`, { body: form });
}

async function listLocalMedia(server) {
  try {
    return await fs.readdir(server.mediaDir);
  } catch {
    return [];
  }
}

async function readCatalog(server) {
  return JSON.parse(await fs.readFile(path.join(server.storage, "catalog.json"), "utf8"));
}

function r2Env(mock, publicOrigin, extra = {}) {
  return {
    COSWAIFUS_STORAGE_DRIVER: "r2",
    R2_ENDPOINT: mock.endpoint,
    R2_BUCKET: BUCKET,
    R2_ACCESS_KEY_ID: AK,
    R2_SECRET_ACCESS_KEY: SK,
    R2_REGION: REGION,
    R2_PUBLIC_URL: publicOrigin.base,
    R2_PREFIX: PREFIX,
    ...extra,
  };
}

after(async () => {
  await Promise.all([...servers].map((server) => server.stop()));
  await Promise.all([...tempDirs].map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

/* ------------------------------------------------------------------ */
/* Tests                                                              */
/* ------------------------------------------------------------------ */

test("R2 mode: uploads, serving, persistence, deletes, backup/restore and faults", async (t) => {
  const mock = await startMockS3();
  const publicOrigin = await startMockPublic(mock.objects);
  const storage = path.join(await makeTempDir(), "storage");
  let server = await startServer({ storage, env: r2Env(mock, publicOrigin) });
  try {
    const fx = await fixtures();
    const mediaBase = `${publicOrigin.base}/${PREFIX}/media`;

    await t.test("startup logs the active driver without secrets", async () => {
      assert.match(server.log(), /media storage: r2 bucket=umbra-media-test prefix=umbra endpoint=/);
      assert.ok(!server.log().includes(SK), "secret leaked into logs");
      assert.ok(!server.log().includes(AK), "access key leaked into logs");
    });

    await t.test("GET /api/config exposes the public media base and driver", async () => {
      const res = await api(server, "GET", "/api/config");
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, { storage: { driver: "object", mediaBaseUrl: mediaBase } });
      assert.deepEqual((await api(server, "GET", "/api/health")).json, { ok: true });
    });

    const work = await createWork(server);

    await t.test("upload writes original + variants to the bucket and returns public URLs", async () => {
      const res = await uploadPhotos(server, work.id, [{ buf: fx.png1700, type: "image/png", name: "wide.png" }]);
      assert.equal(res.status, 201, res.text);
      const [photo] = res.json.photos;
      assert.match(photo.file, /^[0-9a-f-]{36}\.png$/);
      assert.equal(photo.url, `${mediaBase}/${photo.file}`);
      assert.equal(res.json.cover, photo.url);
      assert.deepEqual(Object.keys(photo.variants).sort(), ["lg", "md", "sm"]);
      for (const tier of ["sm", "md", "lg"]) {
        const variant = photo.variants[tier];
        assert.equal(variant.url, `${mediaBase}/${variant.file}`);
        const object = mock.objects.get(`${PREFIX}/media/${variant.file}`);
        assert.ok(object, `variant ${tier} missing from bucket`);
        assert.equal(object.contentType, "image/webp");
        assert.equal(object.cacheControl, "public, max-age=31536000, immutable");
        assert.equal(object.body.length, variant.bytes);
      }
      const original = mock.objects.get(`${PREFIX}/media/${photo.file}`);
      assert.ok(original, "original missing from bucket");
      assert.equal(original.contentType, "image/png");
      assert.equal(original.cacheControl, "public, max-age=31536000, immutable");
      assert.ok(original.body.equals(fx.png1700), "original bytes must be stored byte-for-byte");
      assert.deepEqual(await listLocalMedia(server), [], "no media should be written to local disk");
      assert.equal(mock.getLastAuthError(), null);
    });

    await t.test("photos are served from the public URL and /media redirects to it", async () => {
      const [photo] = (await api(server, "GET", `/api/works/${work.id}`)).json.photos;
      const served = await fetch(photo.url);
      assert.equal(served.status, 200);
      assert.equal(served.headers.get("content-type"), "image/png");
      const servedBuf = Buffer.from(await served.arrayBuffer());
      assert.equal(servedBuf.length, fx.png1700.length);

      const redirected = await api(server, "GET", `/media/${photo.file}`, { anonymous: true });
      assert.equal(redirected.status, 302);
      assert.equal(redirected.headers.get("location"), photo.url);
      assert.equal(redirected.headers.get("cache-control"), "public, max-age=31536000, immutable");

      const head = await api(server, "HEAD", `/media/${photo.variants.sm.file}`, { anonymous: true });
      assert.equal(head.status, 302);
      assert.equal(head.headers.get("location"), photo.variants.sm.url);

      const missing = await api(server, "GET", "/media/00000000-0000-4000-8000-000000000000.png", { anonymous: true });
      assert.equal(missing.status, 302);
      assert.equal(missing.headers.get("location"), `${mediaBase}/00000000-0000-4000-8000-000000000000.png`);
      for (const bad of ["/media/..%2f..%2fcatalog.json", "/media/catalog.json", "/media/..%5c..%5cstorage"]) {
        const res = await api(server, "GET", bad, { anonymous: true });
        assert.equal(res.status, 404, `expected 404 for ${bad}, got ${res.status}`);
      }
    });

    await t.test("OG card reads the cover from the bucket", async () => {
      const res = await api(server, "GET", `/og/collection/${encodeURIComponent(work.id)}.png`, { anonymous: true });
      assert.equal(res.status, 200, res.text.slice(0, 200));
      assert.equal(res.headers.get("content-type"), "image/png");
      assert.ok(res.buffer.length > 1000);
    });

    await t.test("catalog and media survive a restart without re-uploading", async () => {
      const putsBefore = mock.requests.filter((r) => r.method === "PUT").length;
      await server.stop();
      server = await startServer({ storage, env: r2Env(mock, publicOrigin) });
      const catalog = await api(server, "GET", "/api/catalog");
      assert.equal(catalog.json.works.length, 1);
      const [photo] = catalog.json.works[0].photos;
      assert.equal(photo.url, `${mediaBase}/${photo.file}`);
      const served = await fetch(photo.url);
      assert.equal(served.status, 200);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const putsAfter = mock.requests.filter((r) => r.method === "PUT").length;
      assert.equal(putsAfter, putsBefore, "restart must not re-upload existing media");
    });

    await t.test("a failing bucket write returns 503, rolls back and leaves the catalog untouched", async () => {
      const objectsBefore = [...mock.objects.keys()].sort();
      const catalogBefore = await readCatalog(server);
      mock.setFault({ status: 500, code: "InternalError", message: "boom" });
      const res = await uploadPhotos(server, work.id, [{ buf: fx.solidPng, type: "image/png", name: "small.png" }]);
      assert.equal(res.status, 503, res.text);
      assert.equal(res.json.error.code, "storage_unavailable");
      assert.ok(!res.text.includes(SK), "secret leaked into error body");
      assert.deepEqual([...mock.objects.keys()].sort(), objectsBefore);
      assert.deepEqual(await readCatalog(server), catalogBefore);
    });

    await t.test("GET /api/backup includes bucket media; restore re-uploads them after a delete", async () => {
      const backup = await api(server, "GET", "/api/backup");
      assert.equal(backup.status, 200, backup.text.slice(0, 300));
      const zip = new AdmZip(backup.buffer);
      const names = zip.getEntries().map((e) => e.entryName).sort();
      assert.equal(names[0], "catalog.json");
      const catalog = JSON.parse(zip.readAsText("catalog.json"));
      const photo = catalog.works[0].photos[0];
      const expected = ["catalog.json", `media/${photo.file}`, ...Object.values(photo.variants).map((v) => `media/${v.file}`)].sort();
      assert.deepEqual(names, expected);
      assert.ok(zip.readFile(`media/${photo.file}`).equals(fx.png1700));

      const del = await api(server, "DELETE", `/api/works/${work.id}`);
      assert.equal(del.status, 200);
      await new Promise((resolve) => setTimeout(resolve, 100));
      for (const name of expected.slice(1)) {
        assert.equal(mock.objects.has(`${PREFIX}/media/${name.slice("media/".length)}`), false, `${name} should be deleted`);
      }
      assert.deepEqual(await listLocalMedia(server), []);

      const restore = await api(server, "POST", "/api/restore", {
        body: (() => {
          const form = new FormData();
          form.append("backup", new Blob([backup.buffer], { type: "application/zip" }), "backup.zip");
          return form;
        })(),
      });
      assert.equal(restore.status, 200, restore.text);
      assert.equal(restore.json.photos, 1);
      const after = await api(server, "GET", "/api/catalog");
      const restoredPhoto = after.json.works[0].photos[0];
      assert.equal(restoredPhoto.url, `${mediaBase}/${photo.file}`);
      const served = await fetch(restoredPhoto.url);
      assert.equal(served.status, 200);
      assert.ok(Buffer.from(await served.arrayBuffer()).equals(fx.png1700));

      const again = await api(server, "POST", "/api/restore", {
        body: (() => {
          const form = new FormData();
          form.append("backup", new Blob([backup.buffer], { type: "application/zip" }), "backup.zip");
          return form;
        })(),
      });
      assert.equal(again.status, 200, again.text);
      assert.ok(mock.objects.has(`${PREFIX}/media/${photo.file}`), "re-restoring the same backup keeps the objects");
    });
  } finally {
    await server.stop();
    await publicOrigin.close();
    await mock.close();
  }
});

test("R2 mode: credentials from storage/r2.json and misconfiguration fails closed", async (t) => {
  const mock = await startMockS3();
  const publicOrigin = await startMockPublic(mock.objects);
  try {
    await t.test("r2.json in the storage dir enables the driver without env vars", async () => {
      const storage = path.join(await makeTempDir(), "storage");
      await fs.mkdir(storage, { recursive: true });
      const configFile = path.join(storage, "r2.json");
      await fs.writeFile(
        configFile,
        JSON.stringify({
          bucket: BUCKET,
          accessKeyId: AK,
          secretAccessKey: SK,
          endpoint: mock.endpoint,
          publicUrl: publicOrigin.base,
          prefix: PREFIX,
        }),
      );
      await fs.chmod(configFile, 0o600);
      const server = await startServer({ storage });
      try {
        const config = await api(server, "GET", "/api/config");
        assert.equal(config.json.storage.driver, "object");
        assert.equal(config.json.storage.mediaBaseUrl, `${publicOrigin.base}/${PREFIX}/media`);
        assert.match(server.log(), /media storage: r2 bucket=umbra-media-test/);
        assert.ok(!server.log().includes(SK));
        const fx = await fixtures();
        const work = await createWork(server);
        const res = await uploadPhotos(server, work.id, [{ buf: fx.jpeg1200, type: "image/jpeg", name: "tall.jpg" }]);
        assert.equal(res.status, 201, res.text);
        const [photo] = res.json.photos;
        assert.ok(mock.objects.has(`${PREFIX}/media/${photo.file}`));
        assert.ok(!mock.objects.has(`media/${photo.file}`), "prefix must be applied to every key");
        const backup = await api(server, "GET", "/api/backup");
        assert.equal(backup.status, 200);
        const names = new AdmZip(backup.buffer).getEntries().map((e) => e.entryName);
        assert.ok(!names.some((n) => n.includes("r2.json")), "r2.json must never be backed up");
      } finally {
        await server.stop();
      }
    });

    await t.test("incomplete config exits non-zero without leaking secrets", async () => {
      const storage = path.join(await makeTempDir(), "storage");
      const server = await startServer({
        storage,
        env: { COSWAIFUS_STORAGE_DRIVER: "r2", R2_BUCKET: BUCKET, R2_ACCESS_KEY_ID: AK },
      }).catch((err) => err);
      // startServer rejects because the process exits before /api/health is ready.
      assert.ok(server instanceof Error, "server should not start with incomplete credentials");
      const message = String(server.message);
      assert.match(message, /credentials are incomplete/);
      assert.ok(!message.includes(AK), "access key leaked into startup error");
    });
  } finally {
    await publicOrigin.close();
    await mock.close();
  }
});
