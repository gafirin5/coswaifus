import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { loadObjectStoreConfig, loadOffsiteObjectStoreConfig, createObjectStore, ObjectStoreError, validateKey } from "../server/object-store.mjs";

const AK = "TESTACCESSKEY123";
const SK = "TESTSECRETKEY456/with+chars";
const REGION = "auto";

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
  let authFailure = null;
  let lastAuthError = null;

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, "http://127.0.0.1");
    const [, bucket, ...rest] = url.pathname.split("/");
    const key = decodePath(rest.join("/"));
    const entry = { method: req.method, bucket, key, query: Object.fromEntries(url.searchParams.entries()), headers: req.headers };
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
      if (!signedNames.includes("host")) return "host not signed";
      if (!signedNames.includes("x-amz-date")) return "x-amz-date not signed";
      if (!signedNames.includes("x-amz-content-sha256")) return "x-amz-content-sha256 not signed";
      if (!signedNames.includes("content-type") && req.headers["content-type"] && !signedNames.includes("content-type")) {
        return "content-type sent but not signed";
      }
      for (const name of signedNames) {
        if (!(name in req.headers)) return `signed header ${name} was not sent`;
      }
      for (const name of Object.keys(req.headers)) {
        if (["authorization", "connection", "accept", "accept-encoding", "accept-language", "user-agent", "sec-fetch-mode"].includes(name)) continue;
        if (!signedNames.includes(name)) return `sent header ${name} was not signed`;
      }
      const canonicalHeaders = [...signedNames].sort().map((n) => `${n}:${String(req.headers[n]).trim().replace(/\s+/g, " ")}\n`).join("");
      const params = [...url.searchParams.entries()].map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)]).sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&");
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

    const authError = authFailure ?? verifySigV4();
    if (authError) {
      lastAuthError = authError;
      return sendError(403, "SignatureDoesNotMatch", authError);
    }
    if (bucket !== "umbra-media-test") return sendError(404, "NoSuchBucket", "bucket missing");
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
      const contents = slice.map((k) => {
        const o = objects.get(k);
        return `<Contents><Key>${xmlEscape(k)}</Key><LastModified>${o.lastModified.toISOString()}</LastModified><ETag>${xmlEscape(o.etag)}</ETag><Size>${o.body.byteLength}</Size></Contents>`;
      }).join("");
      res.writeHead(200, { "content-type": "application/xml" });
      return res.end(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${bucket}</Name><Prefix>${xmlEscape(prefix)}</Prefix><IsTruncated>${next ? "true" : "false"}</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""}${contents}</ListBucketResult>`);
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
        setFault: (f) => { fault = f; },
        setAuthFailure: (msg) => { authFailure = msg; },
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function baseConfig(overrides = {}) {
  return {
    accountId: "1ba598a56ffd599e8ed73243d4349725",
    bucket: "umbra-media-test",
    accessKeyId: AK,
    secretAccessKey: SK,
    endpoint: "http://127.0.0.1:1",
    publicUrl: "https://pub-b394e8dacb444ea6abb4f2fca500b3e0.r2.dev",
    ...overrides,
  };
}

test("object store basic put/get/exists/delete lifecycle", async () => {
  const mock = await startMockS3();
  try {
    const store = createObjectStore(baseConfig({ endpoint: mock.endpoint }));
    const body = Buffer.from("hello coswaifus archive");
    const put = await store.put("media/a.jpg", body, { contentType: "image/jpeg", cacheControl: "public, max-age=31536000, immutable", metadata: { tier: "sm", origin: "upload" } });
    assert.equal(put.key, "media/a.jpg");
    assert.equal(put.size, body.byteLength);
    assert.ok(/^[0-9a-f]{32}$/.test(put.etag));
    assert.equal(await store.exists("media/a.jpg"), true);
    assert.equal(await store.exists("media/missing.jpg"), false);
    const got = await store.get("media/a.jpg");
    assert.ok(Buffer.isBuffer(got.body));
    assert.equal(got.body.toString("utf8"), "hello coswaifus archive");
    assert.equal(got.contentType, "image/jpeg");
    assert.equal(got.contentLength, body.byteLength);
    assert.equal(got.etag, put.etag);
    assert.deepEqual(got.metadata, { tier: "sm", origin: "upload" });
    const stored = mock.objects.get("media/a.jpg");
    assert.equal(stored.cacheControl, "public, max-age=31536000, immutable");
    const del1 = await store.delete("media/a.jpg");
    assert.equal(del1.deleted, true);
    const del2 = await store.delete("media/a.jpg");
    assert.equal(del2.deleted, false);
    assert.equal(await store.get("media/a.jpg"), null);
    assert.equal(mock.getLastAuthError(), null);
    const methods = mock.requests.map((r) => r.method);
    assert.deepEqual(methods.slice(0, 6), ["PUT", "HEAD", "HEAD", "GET", "DELETE", "DELETE"]);
    for (const r of mock.requests) {
      const signed = r.headers.authorization.includes("SignedHeaders=host;x-amz-content-sha256;x-amz-date");
      if (r.method === "PUT") assert.ok(r.headers.authorization.includes("cache-control") && r.headers.authorization.includes("content-type") && r.headers.authorization.includes("x-amz-meta-tier") && r.headers.authorization.includes("x-amz-meta-origin"));
      else assert.ok(signed, `${r.method} signed headers: ${r.headers.authorization}`);
      assert.match(r.headers.authorization, /Credential=TESTACCESSKEY123\/\d{8}\/auto\/s3\/aws4_request/);
    }
  } finally {
    await mock.close();
  }
});

test("list paginates with prefix and continuation token", async () => {
  const mock = await startMockS3({ pageSize: 2 });
  try {
    const store = createObjectStore(baseConfig({ endpoint: mock.endpoint }));
    for (let i = 0; i < 5; i += 1) {
      await store.put(`media/p${i}.jpg`, `body-${i}`, { contentType: "image/jpeg" });
    }
    await store.put("media/sm/p0.webp", "small", { contentType: "image/webp" });
    await store.put("other/x.txt", "x");
    const all = await store.list("media/");
    assert.equal(all.length, 6);
    assert.deepEqual(all.map((o) => o.key), ["media/p0.jpg", "media/p1.jpg", "media/p2.jpg", "media/p3.jpg", "media/p4.jpg", "media/sm/p0.webp"]);
    for (const o of all) {
      assert.equal(typeof o.size, "number");
      assert.match(o.etag, /^[0-9a-f]{32}$/);
      assert.equal(o.lastModified, "2026-01-02T03:04:05.000Z");
    }
    assert.equal(all[0].size, 6);
    const small = await store.list("media/sm/");
    assert.deepEqual(small.map((o) => o.key), ["media/sm/p0.webp"]);
    const listCalls = mock.requests.filter((r) => r.query["list-type"] === "2");
    assert.equal(listCalls.length, 4);
    assert.ok(listCalls.some((r) => r.query["continuation-token"]));
    assert.equal(listCalls[0].query.prefix, "media/");
    const everything = await store.list();
    assert.equal(everything.length, 7);
  } finally {
    await mock.close();
  }
});

test("prefix handling applies to all operations and publicUrl", async () => {
  const mock = await startMockS3();
  try {
    const store = createObjectStore(baseConfig({ endpoint: mock.endpoint, prefix: "prod/umbra" }));
    assert.equal(store.resolveKey("media/a.jpg"), "prod/umbra/media/a.jpg");
    await store.put("media/a.jpg", "one", { contentType: "image/jpeg" });
    assert.ok(mock.objects.has("prod/umbra/media/a.jpg"));
    assert.equal((await store.get("media/a.jpg")).body.toString(), "one");
    assert.equal(await store.exists("media/a.jpg"), true);
    await store.put("media/b.jpg", "two");
    await store.put("elsewhere/c.txt", "three");
    assert.deepEqual((await store.list("media/")).map((o) => o.key), ["prod/umbra/media/a.jpg", "prod/umbra/media/b.jpg"]);
    assert.equal((await store.list()).length, 3);
    assert.equal(store.publicUrl("media/a.jpg"), "https://pub-b394e8dacb444ea6abb4f2fca500b3e0.r2.dev/prod/umbra/media/a.jpg");
    assert.equal(store.publicUrl("media dir/my photo (1)+final#?.jpg"), "https://pub-b394e8dacb444ea6abb4f2fca500b3e0.r2.dev/prod/umbra/media%20dir/my%20photo%20%281%29%2Bfinal%23%3F.jpg");
    assert.equal(store.publicUrl("media/照片 测试.webp"), "https://pub-b394e8dacb444ea6abb4f2fca500b3e0.r2.dev/prod/umbra/media/%E7%85%A7%E7%89%87%20%E6%B5%8B%E8%AF%95.webp");
    await store.delete("media/a.jpg");
    assert.ok(!mock.objects.has("prod/umbra/media/a.jpg"));
  } finally {
    await mock.close();
  }
});

test("publicUrl encoding without prefix preserves slashes and encodes spaces/unicode", async () => {
  const mock = await startMockS3();
  try {
    const store = createObjectStore(baseConfig({ endpoint: mock.endpoint }));
    assert.equal(store.publicUrl("media/my file.jpg"), "https://pub-b394e8dacb444ea6abb4f2fca500b3e0.r2.dev/media/my%20file.jpg");
    assert.equal(store.publicUrl("media/sm/ü ñ.jpg"), "https://pub-b394e8dacb444ea6abb4f2fca500b3e0.r2.dev/media/sm/%C3%BC%20%C3%B1.jpg");
    assert.throws(() => store.publicUrl("../secret"), ObjectStoreError);
    assert.throws(() => createObjectStore(baseConfig({ endpoint: mock.endpoint, publicUrl: "" })).publicUrl("media/a.jpg"), ObjectStoreError);
  } finally {
    await mock.close();
  }
});

test("unsafe keys are rejected before any request", async () => {
  const mock = await startMockS3();
  try {
    const store = createObjectStore(baseConfig({ endpoint: mock.endpoint }));
    const bad = ["", "/abs/path.jpg", "../escape.jpg", "media/../../x", "a\\b.jpg", "media/\u0000x.jpg", "media/\u001fx", "media/\u007f", "media//x.jpg", "media/./x.jpg", "media/", "."];
    for (const key of bad) {
      assert.throws(() => store.resolveKey(key), ObjectStoreError, `should reject ${JSON.stringify(key)}`);
      assert.throws(() => store.publicUrl(key), ObjectStoreError, `should reject ${JSON.stringify(key)}`);
      await assert.rejects(() => store.put(key, "x"), ObjectStoreError);
      await assert.rejects(() => store.get(key), ObjectStoreError);
      await assert.rejects(() => store.delete(key), ObjectStoreError);
      await assert.rejects(() => store.exists(key), ObjectStoreError);
    }
    assert.doesNotThrow(() => validateKey("media/ok/nested/file name (1).jpg"));
    assert.equal(store.resolveKey("media/ok/nested/file name (1).jpg"), "media/ok/nested/file name (1).jpg");
    assert.equal(mock.requests.length, 0);
  } finally {
    await mock.close();
  }
});

test("403 and 500 S3 errors map to ObjectStoreError with status/code and no secret", async () => {
  const mock = await startMockS3();
  try {
    const store = createObjectStore(baseConfig({ endpoint: mock.endpoint }));
    mock.setFault({ status: 403, code: "AccessDenied", message: "Access Denied" });
    await assert.rejects(() => store.put("media/x.jpg", "x"), (err) => {
      assert.ok(err instanceof ObjectStoreError);
      assert.equal(err.status, 403);
      assert.equal(err.code, "AccessDenied");
      assert.equal(err.requestId, "mock-req-1");
      assert.ok(!String(err.message).includes(SK));
      assert.ok(!JSON.stringify(err).includes(SK));
      return true;
    });
    mock.setFault({ status: 500, code: "InternalError", message: "We encountered an internal error" });
    await assert.rejects(() => store.list("media/"), (err) => {
      assert.equal(err.status, 500);
      assert.equal(err.code, "InternalError");
      assert.ok(!String(err.message).includes(SK));
      return true;
    });
    mock.setAuthFailure("bad signature");
    await assert.rejects(() => store.get("media/x.jpg"), (err) => {
      assert.equal(err.status, 403);
      assert.equal(err.code, "SignatureDoesNotMatch");
      assert.ok(!String(err.message).includes(SK));
      assert.ok(!String(err.message).includes(AK));
      return true;
    });
    mock.setAuthFailure(null);
    assert.equal((await store.get("media/nope.jpg")), null);
    assert.equal(await store.exists("media/nope.jpg"), false);
  } finally {
    await mock.close();
  }
});

test("1MB body hashes and round-trips correctly", async () => {
  const mock = await startMockS3();
  try {
    const store = createObjectStore(baseConfig({ endpoint: mock.endpoint }));
    const body = crypto.randomBytes(1024 * 1024);
    const expectedHash = sha256(body);
    const result = await store.put("media/big.bin", body, { contentType: "application/octet-stream" });
    assert.equal(result.size, 1024 * 1024);
    assert.equal(result.etag, expectedHash.slice(0, 32));
    const putReq = mock.requests.find((r) => r.method === "PUT");
    assert.equal(putReq.headers["x-amz-content-sha256"], expectedHash);
    assert.equal(mock.getLastAuthError(), null);
    const got = await store.get("media/big.bin");
    assert.equal(sha256(got.body), expectedHash);
    assert.equal(got.contentLength, 1024 * 1024);
  } finally {
    await mock.close();
  }
});

test("config loading: disabled when no driver or creds", () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "umbra-objstore-"));
  try {
    assert.equal(loadObjectStoreConfig({ COSWAIFUS_STORAGE_DIR: emptyDir }), null);
    assert.equal(loadObjectStoreConfig({}), null);
    assert.equal(loadObjectStoreConfig({ COSWAIFUS_STORAGE_DIR: emptyDir, COSWAIFUS_STORAGE_DRIVER: "local" }), null);
    assert.equal(loadObjectStoreConfig({ COSWAIFUS_STORAGE_DIR: emptyDir, R2_BUCKET: "b" }), null);
    assert.equal(loadObjectStoreConfig({ COSWAIFUS_STORAGE_DIR: emptyDir, R2_ACCESS_KEY_ID: "a" }), null);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test("config loading: legacy UMBRA_* and generic names still work while COSWAIFUS_* wins", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "umbra-objstore-legacy-"));
  const canonicalFile = path.join(dir, "canonical.json");
  const legacyFile = path.join(dir, "legacy.json");
  try {
    fs.writeFileSync(
      canonicalFile,
      JSON.stringify({ bucket: "canonical-bucket", accessKeyId: "canon-key", secretAccessKey: "canon-secret", endpoint: "https://canonical.test" }),
    );
    fs.writeFileSync(
      legacyFile,
      JSON.stringify({ bucket: "legacy-bucket", accessKeyId: "legacy-key", secretAccessKey: "legacy-secret", endpoint: "https://legacy.test" }),
    );

    const legacy = loadObjectStoreConfig({
      UMBRA_STORAGE_DIR: dir,
      UMBRA_STORAGE_DRIVER: "r2",
      UMBRA_R2_CONFIG: legacyFile,
    });
    assert.equal(legacy.bucket, "legacy-bucket");
    assert.equal(legacy.accessKeyId, "legacy-key");

    const legacyBeatByGeneric = loadObjectStoreConfig({
      UMBRA_STORAGE_DIR: dir,
      UMBRA_STORAGE_DRIVER: "r2",
      UMBRA_R2_CONFIG: legacyFile,
      R2_BUCKET: "generic-bucket",
      R2_ACCESS_KEY_ID: "generic-key",
      R2_SECRET_ACCESS_KEY: "generic-secret",
      R2_ENDPOINT: "https://generic.test",
    });
    assert.equal(legacyBeatByGeneric.bucket, "generic-bucket");
    assert.equal(legacyBeatByGeneric.accessKeyId, "generic-key");

    const canonical = loadObjectStoreConfig({
      COSWAIFUS_STORAGE_DIR: dir,
      COSWAIFUS_STORAGE_DRIVER: "r2",
      COSWAIFUS_R2_CONFIG: legacyFile,
      UMBRA_R2_CONFIG: canonicalFile,
      COSWAIFUS_R2_BUCKET: "canon-env-bucket",
      UMBRA_R2_BUCKET: "legacy-env-bucket",
      R2_BUCKET: "generic-env-bucket",
      COSWAIFUS_R2_ACCESS_KEY_ID: "canon-env-key",
      UMBRA_R2_ACCESS_KEY_ID: "legacy-env-key",
      COSWAIFUS_R2_SECRET_ACCESS_KEY: "canon-env-secret",
      UMBRA_R2_SECRET_ACCESS_KEY: "legacy-env-secret",
      COSWAIFUS_R2_ENDPOINT: "https://canon-env.test",
    });
    assert.equal(canonical.bucket, "canon-env-bucket");
    assert.equal(canonical.accessKeyId, "canon-env-key");
    assert.equal(canonical.endpoint, "https://canon-env.test");
    assert.equal(canonical.prefix, "");

    const legacyPrefix = loadObjectStoreConfig({
      COSWAIFUS_STORAGE_DIR: dir,
      COSWAIFUS_STORAGE_DRIVER: "r2",
      UMBRA_R2_CONFIG: legacyFile,
      COSWAIFUS_R2_PREFIX: "canonical-prefix",
      UMBRA_R2_PREFIX: "legacy-prefix",
      R2_PREFIX: "generic-prefix",
    });
    assert.equal(legacyPrefix.prefix, "canonical-prefix");

    const offsiteLegacy = loadOffsiteObjectStoreConfig({
      UMBRA_BACKUP_OFFSITE_DRIVER: "s3",
      UMBRA_STORAGE_DIR: dir,
      UMBRA_S3_BACKUP_BUCKET: "legacy-offsite",
      UMBRA_S3_BACKUP_ACCESS_KEY_ID: "legacy-ak",
      UMBRA_S3_BACKUP_SECRET_ACCESS_KEY: "legacy-sk",
      UMBRA_S3_BACKUP_ENDPOINT: "https://offsite.test",
    });
    assert.equal(offsiteLegacy.bucket, "legacy-offsite");
    const offsiteCanonical = loadOffsiteObjectStoreConfig({
      COSWAIFUS_BACKUP_OFFSITE_DRIVER: "s3",
      UMBRA_BACKUP_OFFSITE_DRIVER: "r2",
      COSWAIFUS_STORAGE_DIR: dir,
      COSWAIFUS_S3_BACKUP_BUCKET: "canon-offsite",
      UMBRA_S3_BACKUP_BUCKET: "legacy-offsite",
      COSWAIFUS_S3_BACKUP_ACCESS_KEY_ID: "canon-ak",
      UMBRA_S3_BACKUP_ACCESS_KEY_ID: "legacy-ak",
      COSWAIFUS_S3_BACKUP_SECRET_ACCESS_KEY: "canon-sk",
      UMBRA_S3_BACKUP_SECRET_ACCESS_KEY: "legacy-sk",
      COSWAIFUS_S3_BACKUP_ENDPOINT: "https://canon-offsite.test",
      S3_BACKUP_ENDPOINT: "https://generic-offsite.test",
    });
    assert.equal(offsiteCanonical.bucket, "canon-offsite");
    assert.equal(offsiteCanonical.endpoint, "https://canon-offsite.test");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("config loading from env with aliases and defaults", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "umbra-objstore-"));
  try {
    const cfg = loadObjectStoreConfig({
      COSWAIFUS_STORAGE_DIR: dir,
      R2_ACCOUNT_ID: "1ba598a56ffd599e8ed73243d4349725",
      R2_BUCKET: "umbra-media-test",
      R2_ACCESS_KEY_ID: AK,
      R2_SECRET_ACCESS_KEY: SK,
      R2_PUBLIC_URL: "https://pub-b394e8dacb444ea6abb4f2fca500b3e0.r2.dev/",
      R2_PREFIX: "/umbra/",
    });
    assert.deepEqual(cfg, {
      accountId: "1ba598a56ffd599e8ed73243d4349725",
      bucket: "umbra-media-test",
      accessKeyId: AK,
      secretAccessKey: SK,
      endpoint: "https://1ba598a56ffd599e8ed73243d4349725.r2.cloudflarestorage.com",
      publicUrl: "https://pub-b394e8dacb444ea6abb4f2fca500b3e0.r2.dev/",
      prefix: "umbra",
      region: "auto",
    });
    const s3 = loadObjectStoreConfig({
      COSWAIFUS_STORAGE_DIR: dir,
      COSWAIFUS_STORAGE_DRIVER: "s3",
      S3_ENDPOINT: "https://s3.example.test/",
      S3_BUCKET: "bkt",
      S3_ACCESS_KEY_ID: "AK2",
      S3_SECRET_ACCESS_KEY: "SK2",
      S3_REGION: "us-east-1",
      S3_PUBLIC_URL: "https://cdn.example.test",
      S3_PREFIX: "x/y",
    });
    assert.equal(s3.endpoint, "https://s3.example.test");
    assert.equal(s3.region, "us-east-1");
    assert.equal(s3.bucket, "bkt");
    assert.equal(s3.prefix, "x/y");
    assert.equal(s3.publicUrl, "https://cdn.example.test");
    assert.throws(() => loadObjectStoreConfig({ COSWAIFUS_STORAGE_DIR: dir, COSWAIFUS_STORAGE_DRIVER: "r2", R2_BUCKET: "b" }), /credentials are incomplete/);
    assert.throws(() => loadObjectStoreConfig({ COSWAIFUS_STORAGE_DIR: dir, COSWAIFUS_STORAGE_DRIVER: "ftp" }), ObjectStoreError);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("config loading from temp JSON file with mode 600 and COSWAIFUS_R2_CONFIG override", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "umbra-objstore-file-"));
  const configFile = path.join(dir, "r2.json");
  try {
    fs.writeFileSync(configFile, JSON.stringify({
      accountId: "1ba598a56ffd599e8ed73243d4349725",
      bucket: "umbra-media-test",
      accessKeyId: AK,
      secretAccessKey: SK,
      publicUrl: "https://pub-b394e8dacb444ea6abb4f2fca500b3e0.r2.dev",
      prefix: "archive/",
    }));
    fs.chmodSync(configFile, 0o600);
    const cfg = loadObjectStoreConfig({ COSWAIFUS_R2_CONFIG: configFile });
    assert.equal(cfg.bucket, "umbra-media-test");
    assert.equal(cfg.accessKeyId, AK);
    assert.equal(cfg.endpoint, "https://1ba598a56ffd599e8ed73243d4349725.r2.cloudflarestorage.com");
    assert.equal(cfg.prefix, "archive");
    assert.equal(cfg.region, "auto");
    assert.ok(!JSON.stringify(cfg).includes("undefined"));
    const fromDir = path.join(dir, "storage");
    fs.mkdirSync(fromDir);
    fs.writeFileSync(path.join(fromDir, "r2.json"), JSON.stringify({ bucket: "b2", accessKeyId: "a", secretAccessKey: "s", endpoint: "https://e.test" }));
    const cfg2 = loadObjectStoreConfig({ COSWAIFUS_STORAGE_DIR: fromDir, COSWAIFUS_STORAGE_DRIVER: "r2" });
    assert.equal(cfg2.bucket, "b2");
    assert.equal(cfg2.endpoint, "https://e.test");
    const override = path.join(dir, "override.json");
    fs.writeFileSync(override, JSON.stringify({ bucket: "b3", accessKeyId: "a", secretAccessKey: "s", endpoint: "https://o.test" }));
    assert.equal(loadObjectStoreConfig({ COSWAIFUS_R2_CONFIG: override, R2_BUCKET: "envwins", R2_ACCESS_KEY_ID: "a", R2_SECRET_ACCESS_KEY: "s" }).bucket, "envwins");
    const bad = path.join(dir, "bad.json");
    fs.writeFileSync(bad, "{not json");
    assert.throws(() => loadObjectStoreConfig({ COSWAIFUS_R2_CONFIG: bad }), (err) => {
      assert.ok(err instanceof ObjectStoreError);
      assert.ok(!String(err.message).includes(SK));
      return true;
    });
    assert.equal(loadObjectStoreConfig({ COSWAIFUS_R2_CONFIG: path.join(dir, "missing.json") }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("invalid options and network failures raise ObjectStoreError", async () => {
  const mock = await startMockS3();
  try {
    const store = createObjectStore(baseConfig({ endpoint: mock.endpoint }));
    await assert.rejects(() => store.put("media/a.jpg", 42), ObjectStoreError);
    await assert.rejects(() => store.put("media/a.jpg", "x", { metadata: { "bad name": "v" } }), ObjectStoreError);
    await assert.rejects(() => store.put("media/a.jpg", "x", { metadata: { ok: "line\nbreak" } }), ObjectStoreError);
    await assert.rejects(() => store.put("media/a.jpg", "x", { contentType: "bad\r\nheader" }), ObjectStoreError);
    const badEndpoint = createObjectStore(baseConfig({ endpoint: "http://127.0.0.1:9" }), { timeoutMs: 2000 });
    await assert.rejects(() => badEndpoint.get("media/a.jpg"), (err) => {
      assert.ok(err instanceof ObjectStoreError);
      assert.equal(err.status, 0);
      return true;
    });
  } finally {
    await mock.close();
  }
});

test("live R2 smoke test (skipped unless COSWAIFUS_TEST_R2=1 or UMBRA_TEST_R2=1 and real creds)", { skip: (process.env.COSWAIFUS_TEST_R2 !== "1" && process.env.UMBRA_TEST_R2 !== "1") || !(process.env.COSWAIFUS_R2_ACCESS_KEY_ID || process.env.UMBRA_R2_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID) || !(process.env.COSWAIFUS_R2_SECRET_ACCESS_KEY || process.env.UMBRA_R2_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY) }, async () => {
  const config = loadObjectStoreConfig(process.env);
  assert.ok(config, "config must load for live test");
  const store = createObjectStore(config);
  const key = `_smoke/test-${Date.now()}.txt`;
  try {
    await store.put(key, "live smoke", { contentType: "text/plain" });
    const got = await store.get(key);
    assert.equal(got.body.toString(), "live smoke");
    assert.equal(await store.exists(key), true);
  } finally {
    await store.delete(key);
  }
});
