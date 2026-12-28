/*
 * Offsite backup upload tests for Coswaifus Archive.
 *
 * Spawns the real server (server/index.mjs) on an ephemeral port with a
 * throwaway COSWAIFUS_STORAGE_DIR pointed at an in-process mock S3 endpoint
 * (SigV4 verified). Media storage stays local (COSWAIFUS_STORAGE_DRIVER=local)
 * while the offsite destination is driven by COSWAIFUS_BACKUP_OFFSITE_DRIVER=s3
 * backed by S3_BACKUP_* env vars pointing to the mock bucket umbra-offsite-test.
 * Automatic backups are enabled with a tiny interval (2 s) so COSWAIFUS_BACKUP_ON_START=0.
 * The live 5173/4173 servers and tunnels are never started or touched.
 *
 * Run with:  node --test scripts/test-backup-offsite.mjs
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sharp = require("sharp");

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEST_ADMIN_PASSWORD = "offsite-test-admin-7e1b";
const AK = "OFFSITEACCESSKEY123";
const SK = "OFFSITESECRETKEY456/x+y";
const REGION = "auto";
const OFFSITE_BUCKET = "umbra-offsite-test";

let mock;
let servers = new Set();
let tempDirs = new Set();

after(() => {
  for (const s of servers) {
    if (s.child && !s.exited) {
      s.child.kill("SIGTERM");
    }
  }
});

function noisePixels(width, height, seed = 0x12345678) {
  const buf = Buffer.alloc(width * height * 3);
  let s = seed >>> 0;
  for (let i = 0; i < buf.length; i += 1) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    buf[i] = s >>> 24;
  }
  return buf;
}

async function fixtures() {
  const raw = noisePixels(1700, 200);
  return await sharp(raw, { raw: { width: 1700, height: 200, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function xmlEscape(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function decodePath(p) {
  return p.split("/").map((s) => decodeURIComponent(s)).join("/");
}

function startMockS3({ pageSize = 1, bucket = OFFSITE_BUCKET } = {}) {
  const objects = new Map();
  const requests = [];
  let fault = null;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, "http://127.0.0.1");
    const [, requestedBucket, ...rest] = url.pathname.split("/");
    const key = decodePath(rest.join("/"));
    const entry = { method: req.method, bucket: requestedBucket, key, query: Object.fromEntries(url.searchParams.entries()), headers: req.headers };
    requests.push(entry);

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
      if (!req.headers.host) return "missing host header";
      if (!req.headers.host.startsWith("127.0.0.1:")) return "host header is not the mock endpoint";
      const signedNames = signedHeadersList.split(";");
      for (const name of signedNames) {
        if (!(name in req.headers)) return `signed header ${name} was not sent`;
      }
      for (const name of Object.keys(req.headers)) {
        if (["authorization", "connection", "accept", "accept-encoding", "accept-language", "user-agent", "sec-fetch-mode"].includes(name)) continue;
        if (!signedNames.includes(name)) return `sent header ${name} was not signed`;
      }
      const canonicalHeaders = [...signedNames].sort().map((n) => `${n}:${String(req.headers[n]).trim().replace(/\s+/g, " ")}\n`).join("");
      const params = [...url.searchParams.entries()].map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)]).sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&");
      const canonicalRequest = [req.method, url.pathname, params, canonicalHeaders, signedHeadersList, payloadHash].join("\n");
      const scope = `${dateStamp}/${REGION}/s3/aws4_request`;
      const sts = ["AWS4-HMAC-SHA256", amzDate, scope, crypto.createHash("sha256").update(canonicalRequest).digest("hex")].join("\n");
      const kDate = crypto.createHmac("sha256", `AWS4${SK}`).update(dateStamp).digest();
      const kRegion = crypto.createHmac("sha256", kDate).update(REGION).digest();
      const kService = crypto.createHmac("sha256", kRegion).update("s3").digest();
      const kSigning = crypto.createHmac("sha256", kService).update("aws4_request").digest();
      const expected = crypto.createHmac("sha256", kSigning).update(sts).digest("hex");
      if (expected !== signature) return "signature mismatch";
      return null;
    }

    function sendError(status, code, message) {
      res.writeHead(status, { "content-type": "application/xml" });
      res.end(`<?xml version="1.0"?><Error><Code>${xmlEscape(code)}</Code><Message>${xmlEscape(message)}</Message></Error>`);
    }

    const authError = verifySigV4();
    if (authError) return sendError(403, "SignatureDoesNotMatch", authError);
    if (requestedBucket !== bucket) return sendError(404, "NoSuchBucket", "bucket missing");
    if (fault) {
      const f = fault;
      fault = null;
      return sendError(f.status, f.code, f.message);
    }

    if (req.method === "PUT") {
      const metadata = {};
      for (const [name, value] of Object.entries(req.headers)) {
        if (name.startsWith("x-amz-meta-")) metadata[name.slice(11)] = value;
      }
      objects.set(key, {
        body,
        contentType: req.headers["content-type"] || "application/octet-stream",
        cacheControl: req.headers["cache-control"] || "",
        metadata,
        lastModified: new Date("2026-01-02T03:04:05.000Z"),
      });
      res.writeHead(200, { etag: `"${sha256(body).slice(0, 32)}"` });
      return res.end();
    }
    if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") || "";
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const contents = keys.map((k) => {
        const o = objects.get(k);
        return `<Contents><Key>${xmlEscape(k)}</Key><Size>${o.body.byteLength}</Size><LastModified>${o.lastModified.toISOString()}</LastModified><ETag>${xmlEscape(o.etag)}</ETag></Contents>`;
      }).join("");
      res.writeHead(200, { "content-type": "application/xml" });
      return res.end(`<?xml version="1.0"?><ListBucketResult><Prefix>${xmlEscape(prefix)}</Prefix>${contents}</ListBucketResult>`);
    }
    const obj = objects.get(key);
    if (req.method === "GET" || req.method === "HEAD") {
      if (!obj) return res.writeHead(404).end("<Error/>");
      const headers = { "content-type": obj.contentType, "content-length": String(obj.body.byteLength), etag: obj.etag, "last-modified": obj.lastModified.toUTCString() };
      for (const [k, v] of Object.entries(obj.metadata)) headers[`x-amz-meta-${k}`] = v;
      return res.end(req.method === "HEAD" ? undefined : obj.body);
    }
    if (req.method === "DELETE") {
      const existed = objects.delete(key);
      return res.writeHead(existed ? 204 : 404).end();
    }
    return sendError(405, "MethodNotAllowed", req.method);
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        endpoint: `http://127.0.0.1:${server.address().port}`,
        objects,
        requests,
        setFault: (f) => { fault = f; },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

async function freePort() {
  const probe = net.createServer();
  return new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function makeTempDir(prefix = "umbra-backup-offsite-test-") {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.add(dir);
  return dir;
}

async function startServer({ storage, env = {} } = {}) {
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
    COSWAIFUS_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
    ...env,
  };
  const child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: REPO_ROOT,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  child.unref();
  child.on("exit", (code, signal) => {
    console.error(`[child exited code=${code} signal=${signal}]`);
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    if (output.includes("listening on http://0.0.0.0:")) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const server = {
    port,
    base,
    storage: storageDir,
    log: () => output,
    child,
    exitPromise: new Promise((resolve) => child.once("exit", resolve)),
    async stop() {
      if (!this.exited) {
        this.exited = true;
        child.kill("SIGTERM");
      }
      await this.exitPromise;
    },
  };
  servers.add(server);
  return { server, log: () => output };
}

async function login(server) {
  const res = await fetch(`${server.base}/api/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: TEST_ADMIN_PASSWORD }),
  });
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const cookie = setCookies[0]?.split(";")[0];
  const body = await res.json();
  return { cookie, csrf: body.csrfToken };
}

async function loginSafe(server, serverLog) {
  try {
    return await login(server);
  } catch (err) {
    console.error(`[login debug]\n${serverLog?.() || ""}`);
    throw err;
  }
}

async function api(server, method, urlPath, { cookie, csrf, body } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (csrf && method !== "GET") headers["x-coswaifus-csrf"] = csrf;
  return fetch(`${server.base}${urlPath}`, {
    method,
    headers: body ? { "content-type": "application/json", ...headers } : headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

test("offsite disabled by default makes zero remote calls", async () => {
  const mock = await startMockS3();
  try {
    const { server, log: serverLog } = await startServer({
      env: {
        COSWAIFUS_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
        COSWAIFUS_BACKUP_ENABLED: "1",
        COSWAIFUS_BACKUP_INTERVAL_SECONDS: "2",
        COSWAIFUS_BACKUP_ON_START: "0",
        COSWAIFUS_BACKUP_DEDUPE: "0",
      },
    });
    try {
      console.error('LOG',serverLog());
      const { cookie, csrf } = await loginSafe(server, serverLog);
      const before = mock.requests.length;
      const res = await api(server, "POST", "/api/backups", { cookie, csrf });
      assert.equal(res.status, 201, "manual POST should still work");
      const list = await api(server, "GET", "/api/backups", { cookie });
      assert.equal(list.ok, true);
      const json = await list.json();
      assert.equal(json.offsite.enabled, false);
      assert.deepEqual(json.offsite.lastUpload, null);
      const offsitePuts = mock.requests.filter((r) => r.method === "PUT" && r.key?.startsWith("backups/"));
      assert.equal(offsitePuts.length, 0);
    } finally {
      await server.stop();
    }
  } finally {
    await mock.close();
  }
});

test("manual POST uploads snapshot ZIP under the offsite prefix with retention", async () => {
  const mock = await startMockS3({ pageSize: 200, bucket: OFFSITE_BUCKET });
  try {
    const { server, log: serverLog } = await startServer({
      env: {
        COSWAIFUS_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
        COSWAIFUS_BACKUP_ENABLED: "1",
        COSWAIFUS_BACKUP_INTERVAL_SECONDS: "2",
        COSWAIFUS_BACKUP_ON_START: "0",
        COSWAIFUS_BACKUP_DEDUPE: "0",
        COSWAIFUS_BACKUP_OFFSITE: "1",
        COSWAIFUS_BACKUP_OFFSITE_KEEP: "2",
        COSWAIFUS_BACKUP_OFFSITE_DRIVER: "s3",
        S3_BACKUP_ACCOUNT_ID: "ACCOUNTIDTEST",
        S3_BACKUP_BUCKET: OFFSITE_BUCKET,
        S3_BACKUP_ACCESS_KEY_ID: AK,
        S3_BACKUP_SECRET_ACCESS_KEY: SK,
        S3_BACKUP_ENDPOINT: mock.endpoint,
        S3_BACKUP_REGION: REGION,
      },
    });
    try {
      console.error('LOG',serverLog());
      const { cookie, csrf } = await loginSafe(server, serverLog);
      // create a remote non-snapshot object that must survive pruning
      const { createObjectStore, loadOffsiteObjectStoreConfig } = await import("../server/object-store.mjs");
      const cfg = loadOffsiteObjectStoreConfig({
        COSWAIFUS_BACKUP_OFFSITE_DRIVER: "s3",
        S3_BACKUP_BUCKET: OFFSITE_BUCKET,
        S3_BACKUP_ACCESS_KEY_ID: AK,
        S3_BACKUP_SECRET_ACCESS_KEY: SK,
        S3_BACKUP_ENDPOINT: mock.endpoint,
        S3_BACKUP_REGION: REGION,
        COSWAIFUS_STORAGE_DIR: server.storage,
      });
      const store = createObjectStore(cfg);
      await store.put("other/notes.txt", "keep me", { contentType: "text/plain" });
      const post = await api(server, "POST", "/api/backups", { cookie, csrf });
      assert.equal(post.status, 201, "manual snapshot with offsite enabled");
      const postBody = await post.json();
      assert.ok(postBody.backup && /^coswaifus-backup-\d{8}-\d{6}\.zip$/.test(postBody.backup.file));
      const list = await api(server, "GET", "/api/backups", { cookie });
      const json = await list.json();
      assert.equal(json.offsite.enabled, true);
      assert.equal(json.offsite.prefix, "backups");
      assert.equal(json.offsite.keep, 2);
      assert.equal(json.offsite.lastUpload.ok, true);
      assert.match(json.offsite.lastUpload.file, /^coswaifus-backup-\d{8}-\d{6}\.zip$/);
      const keys = [...mock.objects.keys()];
      assert.ok(keys.some((k) => k.startsWith("backups/")), "offsite ZIP must be uploaded under backups/ prefix");
      // non-matching object preserved
      assert.ok(mock.objects.has("other/notes.txt"));
      // retention prunes remote snapshots to at most OFFSITE_KEEP=2
      assert.ok(json.offsite.remote.length <= 2, `remote retained ${json.offsite.remote.length}`);
      // local+remote bytes identical
      const zipBytes = (await fsp.readFile(path.join(server.storage, "backups", postBody.backup.file))).length;
      assert.equal(postBody.backup.bytes, zipBytes);
      // download endpoint
      const dl = await api(server, "GET", `/api/backups/offsite/${postBody.backup.file}`, { cookie });
      assert.equal(dl.status, 200, "admin GET offsite file should succeed");
      assert.equal(dl.headers.get("content-type"), "application/zip");
      const buf = Buffer.from(await dl.arrayBuffer());
      assert.equal(buf.length, zipBytes);
      const bad = await api(server, "GET", "/api/backups/evil/../nope.zip", { cookie });
      assert.equal(bad.status, 404);
    } finally {
      await server.stop();
    }
  } finally {
    await mock.close();
  }
});

test("offsite upload failure does not fail local snapshot", async () => {
  const mock = await startMockS3({ bucket: OFFSITE_BUCKET });
  try {
    mock.setFault({ status: 500, code: "InternalError", message: "mock outage" });
    const { server, log: serverLog } = await startServer({
      env: {
        COSWAIFUS_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
        COSWAIFUS_BACKUP_ENABLED: "1",
        COSWAIFUS_BACKUP_INTERVAL_SECONDS: "2",
        COSWAIFUS_BACKUP_ON_START: "0",
        COSWAIFUS_BACKUP_DEDUPE: "0",
        COSWAIFUS_BACKUP_OFFSITE: "1",
        COSWAIFUS_BACKUP_OFFSITE_DRIVER: "s3",
        S3_BACKUP_BUCKET: OFFSITE_BUCKET,
        S3_BACKUP_ACCESS_KEY_ID: AK,
        S3_BACKUP_SECRET_ACCESS_KEY: SK,
        S3_BACKUP_ENDPOINT: mock.endpoint,
      },
    });
    try {
      console.error('LOG',serverLog());
      const { cookie, csrf } = await loginSafe(server, serverLog);
      const post = await api(server, "POST", "/api/backups", { cookie, csrf });
      assert.equal(post.status, 201, "local snapshot survives offsite failure");
      const list = await api(server, "GET", "/api/backups", { cookie });
      const json = await list.json();
      assert.equal(json.offsite.enabled, true);
      assert.equal(json.offsite.lastUpload.ok, false);
      assert.match(json.offsite.lastUpload.error, /InternalError/);
    } finally {
      await server.stop();
    }
  } finally {
    await mock.close();
  }
});

test("server logs never contain offsite credentials", async () => {
  const mock = await startMockS3({ bucket: OFFSITE_BUCKET });
  try {
    const { server, log: serverLog } = await startServer({
      env: {
        COSWAIFUS_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
        COSWAIFUS_BACKUP_ENABLED: "1",
        COSWAIFUS_BACKUP_INTERVAL_SECONDS: "2",
        COSWAIFUS_BACKUP_ON_START: "0",
        COSWAIFUS_BACKUP_OFFSITE: "1",
        COSWAIFUS_BACKUP_OFFSITE_DRIVER: "s3",
        S3_BACKUP_BUCKET: OFFSITE_BUCKET,
        S3_BACKUP_ACCESS_KEY_ID: AK,
        S3_BACKUP_SECRET_ACCESS_KEY: SK,
        S3_BACKUP_ENDPOINT: mock.endpoint,
      },
    });
    try {
      console.error('LOG', serverLog());
      const { cookie } = await loginSafe(server, serverLog);
      await api(server, "POST", "/api/backups", { cookie });
      const out = serverLog();
      assert.ok(!out.includes(AK), "access key id must not appear in logs");
      assert.ok(!out.includes(SK), "secret must not appear in logs");
      assert.ok(!out.includes("SecretAccessKey"), "config messages stay secret-free");
    } finally {
      await server.stop();
    }
  } finally {
    await mock.close();
  }
});

test("anonymous requests are rejected for backups and offsite list", async () => {
  const mock = await startMockS3({ bucket: OFFSITE_BUCKET });
  try {
    const { server, log: serverLog } = await startServer({
      env: {
        COSWAIFUS_ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
        COSWAIFUS_BACKUP_ENABLED: "1",
        COSWAIFUS_BACKUP_INTERVAL_SECONDS: "2",
        COSWAIFUS_BACKUP_ON_START: "0",
        COSWAIFUS_BACKUP_OFFSITE: "1",
        COSWAIFUS_BACKUP_OFFSITE_DRIVER: "s3",
        S3_BACKUP_BUCKET: OFFSITE_BUCKET,
        S3_BACKUP_ACCESS_KEY_ID: AK,
        S3_BACKUP_SECRET_ACCESS_KEY: SK,
        S3_BACKUP_ENDPOINT: mock.endpoint,
      },
    });
    try {
      const res = await fetch(`${server.base}/api/backups`);
      assert.equal(res.status, 401);
      const res2 = await fetch(`${server.base}/api/backups/offsite/umbra-backup-20260101-000000.zip`);
      assert.equal(res2.status, 401);
    } finally {
      await server.stop();
    }
  } finally {
    await mock.close();
  }
});
