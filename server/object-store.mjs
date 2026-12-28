/**
 * Coswaifus Archive — R2 / S3 compatible object store driver.
 *
 * Zero new dependencies: only Node built-ins (fetch, node:crypto, node:fs, node:path).
 * Uses manual AWS SigV4 signing (path-style requests) so it works with
 * Cloudflare R2 and generic S3 endpoints.
 *
 * Never log or include secrets in thrown errors.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readEnv, readEnvEntry } from "./env.mjs";

export const R2_ORDER = ["R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_ENDPOINT", "R2_PUBLIC_URL", "R2_PREFIX", "R2_REGION"];
export const S3_ORDER = ["S3_ACCOUNT_ID", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_ENDPOINT", "S3_PUBLIC_URL", "S3_PREFIX", "S3_REGION"];
export const OFFSITE_R2_ORDER = [
  "R2_BACKUP_ACCOUNT_ID", "R2_BACKUP_BUCKET", "R2_BACKUP_ACCESS_KEY_ID",
  "R2_BACKUP_SECRET_ACCESS_KEY", "R2_BACKUP_ENDPOINT", "R2_BACKUP_PUBLIC_URL",
  "R2_BACKUP_PREFIX", "R2_BACKUP_REGION",
];
export const OFFSITE_S3_ORDER = [
  "S3_BACKUP_ACCOUNT_ID", "S3_BACKUP_BUCKET", "S3_BACKUP_ACCESS_KEY_ID",
  "S3_BACKUP_SECRET_ACCESS_KEY", "S3_BACKUP_ENDPOINT", "S3_BACKUP_PUBLIC_URL",
  "S3_BACKUP_PREFIX", "S3_BACKUP_REGION",
];
export const OFFSITE_FIELDS = {
  accountId: "ACCOUNT_ID",
  bucket: "BUCKET",
  accessKeyId: "ACCESS_KEY_ID",
  secretAccessKey: "SECRET_ACCESS_KEY",
  endpoint: "ENDPOINT",
  publicUrl: "PUBLIC_URL",
  prefix: "PREFIX",
  region: "REGION",
};

const DEFAULT_TIMEOUT_MS = 30_000;
const EMPTY_SHA256 = crypto.createHash("sha256").update("").digest("hex");

export class ObjectStoreError extends Error {
  constructor(message, { status = 0, code = "", requestId = "" } = {}) {
    super(message);
    this.name = "ObjectStoreError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

function firstEnv(env, names) {
  for (const name of names) {
    const value = readEnvEntry(env, name, [name]).value;
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

export function normalizePrefix(prefix, source) {
  if (prefix === undefined || prefix === null || prefix === "") return "";
  if (typeof prefix !== "string") throw new ObjectStoreError(`Invalid storage prefix from ${source}`);
  const trimmed = prefix.replace(/^\/+|\/+$/g, "");
  if (!trimmed) return "";
  validateKey(trimmed, source);
  return trimmed;
}

function readConfigFile(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw new ObjectStoreError(`Unable to read object store config file (${err?.code || "error"})`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ObjectStoreError("Object store config file is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ObjectStoreError("Object store config file must contain a JSON object");
  }
  return parsed;
}

function pick(obj, key) {
  const value = obj[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : "";
}

/**
 * Load object store config from env and/or a JSON file.
 * Returns null when no driver and no credentials are present.
 */
export function loadObjectStoreConfig(env = process.env) {
  const driver = String(readEnv(env, "STORAGE_DRIVER") || "").trim().toLowerCase();
  if (driver && driver !== "r2" && driver !== "s3" && driver !== "local") {
    throw new ObjectStoreError(`Unsupported COSWAIFUS_STORAGE_DRIVER "${driver}" (expected r2, s3 or local)`);
  }

  const r2ConfigEnv = readEnv(env, "R2_CONFIG");
  const configPath = r2ConfigEnv
    ? path.resolve(String(r2ConfigEnv))
    : path.resolve(String(readEnv(env, "STORAGE_DIR") || "./storage"), "r2.json");
  const file = readConfigFile(configPath);

  const order = driver === "s3" ? [S3_ORDER, R2_ORDER] : [R2_ORDER, S3_ORDER];
  const fields = {
    accountId: "ACCOUNT_ID",
    bucket: "BUCKET",
    accessKeyId: "ACCESS_KEY_ID",
    secretAccessKey: "SECRET_ACCESS_KEY",
    endpoint: "ENDPOINT",
    publicUrl: "PUBLIC_URL",
    prefix: "PREFIX",
    region: "REGION",
  };
  const fromEnv = (field) => {
    const suffix = fields[field];
    return firstEnv(env, order.map((set) => set.find((name) => name.endsWith(`_${suffix}`))).filter(Boolean));
  };

  const envCreds = Boolean(fromEnv("accessKeyId") && fromEnv("secretAccessKey"));
  const fileCreds = Boolean(file && (pick(file, "accessKeyId") || pick(file, "secretAccessKey")));
  const enabled = driver === "r2" || driver === "s3" || envCreds || fileCreds;
  if (!enabled) return null;

  const cfg = {
    accountId: fromEnv("accountId") || pick(file || {}, "accountId"),
    bucket: fromEnv("bucket") || pick(file || {}, "bucket"),
    accessKeyId: fromEnv("accessKeyId") || pick(file || {}, "accessKeyId"),
    secretAccessKey: fromEnv("secretAccessKey") || pick(file || {}, "secretAccessKey"),
    endpoint: fromEnv("endpoint") || pick(file || {}, "endpoint"),
    publicUrl: fromEnv("publicUrl") || pick(file || {}, "publicUrl"),
    prefix: normalizePrefix(fromEnv("prefix") || pick(file || {}, "prefix"), "config"),
    region: fromEnv("region") || pick(file || {}, "region") || "auto",
  };
  if (!cfg.bucket) throw new ObjectStoreError("Object store is enabled but bucket is not configured");
  if (!cfg.accessKeyId || !cfg.secretAccessKey) {
    throw new ObjectStoreError("Object store is enabled but credentials are incomplete");
  }
  if (!cfg.endpoint) {
    if (!cfg.accountId) {
      throw new ObjectStoreError("Object store is enabled but no endpoint or accountId is configured");
    }
    cfg.endpoint = `https://${cfg.accountId}.r2.cloudflarestorage.com`;
  }
  cfg.endpoint = cfg.endpoint.replace(/\/+$/, "");
  return cfg;
}

/** Validate a bucket key (or key prefix segment) for safety. */
export function validateKey(key, label = "key") {
  if (typeof key !== "string" || key.length === 0) {
    throw new ObjectStoreError(`Invalid object ${label}: must be a non-empty string`);
  }
  if (key.length > 1024) throw new ObjectStoreError(`Invalid object ${label}: too long`);
  if (key.startsWith("/")) throw new ObjectStoreError(`Invalid object ${label}: must not start with "/"`);
  if (key.includes("\\")) throw new ObjectStoreError(`Invalid object ${label}: backslash is not allowed`);
  if (/[\u0000-\u001f\u007f]/.test(key)) {
    throw new ObjectStoreError(`Invalid object ${label}: control characters are not allowed`);
  }
  const segments = key.split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") {
      throw new ObjectStoreError(`Invalid object ${label}: empty or dot path segment`);
    }
  }
  return key;
}

function encodeRfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeKeyPath(key) {
  return key.split("/").map(encodeRfc3986).join("/");
}

function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function hmac(key, data) {
  return crypto.createHmac("sha256", key).update(data).digest();
}

function amzDate(now) {
  return now.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

function xmlUnescape(text) {
  return String(text)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

function xmlTag(xml, tag) {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match ? xmlUnescape(match[1]) : "";
}

function parseErrorXml(xml, fallbackCode) {
  const code = xmlTag(xml, "Code") || fallbackCode || "";
  const message = xmlTag(xml, "Message") || "";
  const requestId = xmlTag(xml, "RequestId") || "";
  return { code, message, requestId };
}

async function toBuffer(body) {
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body && typeof body.arrayBuffer === "function") return Buffer.from(await body.arrayBuffer());
  if (body && typeof body[Symbol.asyncIterator] === "function") {
    const chunks = [];
    for await (const chunk of body) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  throw new ObjectStoreError("Unsupported body type: expected Buffer, Uint8Array, string, Blob or async iterable");
}

/**
 * Load object store config dedicated for the offsite backup destination,
 * independent from the media driver configured with COSWAIFUS_STORAGE_DRIVER
 * (legacy UMBRA_STORAGE_DRIVER).
 *
 * Resolution order:
 *  1. COSWAIFUS_BACKUP_OFFSITE_DRIVER (legacy UMBRA_BACKUP_OFFSITE_DRIVER) selects
 *     the r2/s3 credential namespace (R2_BACKUP_* or S3_BACKUP_* env vars, with
 *     COSWAIFUS_/UMBRA_ prefixes accepted, plus the matching <storage>/backup-r2.json file).
 *  2. Otherwise R2/S3 env vars are scanned in [R2_ORDER, S3_ORDER] order (same
 *     semantics as loadObjectStoreConfig) so backups can share existing R2/S3 creds.
 *  3. Config file is COSWAIFUS_BACKUP_R2_CONFIG (legacy UMBRA_BACKUP_R2_CONFIG),
 *     else <COSWAIFUS_STORAGE_DIR>/backup-r2.json.
 * Returns null when no driver, no credentials and no config file (no crash).
 * Never includes secrets in thrown errors.
 */
export function loadOffsiteObjectStoreConfig(env = process.env) {
  const driver = String(readEnv(env, "BACKUP_OFFSITE_DRIVER") || "").trim().toLowerCase();
  if (driver && driver !== "r2" && driver !== "s3") {
    throw new ObjectStoreError(
      `Unsupported COSWAIFUS_BACKUP_OFFSITE_DRIVER "${driver}" (expected r2, s3 or local)`,
    );
  }

  const isS3 = driver === "s3";
  const order = isS3 ? OFFSITE_S3_ORDER : OFFSITE_R2_ORDER;
  const backupConfigEnv = readEnv(env, "BACKUP_R2_CONFIG");
  const configPath = backupConfigEnv
    ? path.resolve(String(backupConfigEnv))
    : path.resolve(String(readEnv(env, "STORAGE_DIR") || "./storage"), "backup-r2.json");
  const file = readConfigFile(configPath);

  const fromEnv = (field) => {
    const suffix = OFFSITE_FIELDS[field];
    return firstEnv(env, order.filter((name) => name.endsWith(`_${suffix}`)));
  };

  const envCreds = Boolean(fromEnv("accessKeyId") && fromEnv("secretAccessKey"));
  const fileCreds = Boolean(file && (pick(file, "accessKeyId") || pick(file, "secretAccessKey")));
  const enabled = driver === "r2" || driver === "s3" || envCreds || fileCreds;
  if (!enabled) return null;

  const cfg = {
    accountId: fromEnv("accountId") || pick(file || {}, "accountId"),
    bucket: fromEnv("bucket") || pick(file || {}, "bucket"),
    accessKeyId: fromEnv("accessKeyId") || pick(file || {}, "accessKeyId"),
    secretAccessKey: fromEnv("secretAccessKey") || pick(file || {}, "secretAccessKey"),
    endpoint: fromEnv("endpoint") || pick(file || {}, "endpoint"),
    publicUrl: fromEnv("publicUrl") || pick(file || {}, "publicUrl"),
    prefix: normalizePrefix(fromEnv("prefix") || pick(file || {}, "prefix"), "backup config"),
    region: fromEnv("region") || pick(file || {}, "region") || "auto",
  };
  if (!cfg.bucket) throw new ObjectStoreError("Offsite object store is enabled but bucket is not configured");
  if (!cfg.accessKeyId || !cfg.secretAccessKey) {
    throw new ObjectStoreError("Offsite object store is enabled but credentials are incomplete");
  }
  if (!cfg.endpoint) {
    if (!cfg.accountId) {
      throw new ObjectStoreError("Offsite object store is enabled but no endpoint or accountId is configured");
    }
    cfg.endpoint = `https://${cfg.accountId}.r2.cloudflarestorage.com`;
  }
  cfg.endpoint = cfg.endpoint.replace(/\/+$/, "");
  return cfg;
}

/**
 * Create an object store bound to a validated config.
 */
export function createObjectStore(config, options = {}) {
  if (!config || typeof config !== "object") throw new ObjectStoreError("createObjectStore requires a config object");
  const endpoint = String(config.endpoint || (config.accountId ? `https://${config.accountId}.r2.cloudflarestorage.com` : "")).replace(/\/+$/, "");
  if (!endpoint) throw new ObjectStoreError("Object store endpoint is required");
  const bucket = String(config.bucket || "");
  if (!bucket) throw new ObjectStoreError("Object store bucket is required");
  const accessKeyId = String(config.accessKeyId || "");
  const secretAccessKey = String(config.secretAccessKey || "");
  if (!accessKeyId || !secretAccessKey) throw new ObjectStoreError("Object store credentials are required");
  const region = String(config.region || "auto");
  const prefix = normalizePrefix(config.prefix, "config");
  const publicBase = config.publicUrl ? String(config.publicUrl).replace(/\/+$/, "") : "";
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;

  const base = new URL(endpoint);
  const host = base.host;
  const basePath = base.pathname.replace(/\/+$/, "");

  function resolveKey(relative) {
    validateKey(relative, "key");
    return prefix ? `${prefix}/${relative}` : relative;
  }

  function resolveListPrefix(relative = "") {
    if (relative === undefined || relative === null || relative === "") {
      return prefix ? `${prefix}/` : "";
    }
    if (typeof relative !== "string") throw new ObjectStoreError("Invalid list prefix: must be a string");
    const hasTrailing = relative.endsWith("/");
    const trimmed = hasTrailing ? relative.slice(0, -1) : relative;
    if (trimmed === "" && hasTrailing) return prefix ? `${prefix}/` : "";
    validateKey(trimmed, "prefix");
    const joined = prefix ? `${prefix}/${trimmed}` : trimmed;
    return hasTrailing ? `${joined}/` : joined;
  }

  function publicUrl(relative) {
    if (!publicBase) throw new ObjectStoreError("Object store publicUrl is not configured");
    const fullKey = resolveKey(relative);
    return `${publicBase}/${encodeKeyPath(fullKey)}`;
  }

  function sign({ method, canonicalPath, query = [], headers = {}, payloadHash }) {
    const now = new Date();
    const dateTime = amzDate(now);
    const dateStamp = dateTime.slice(0, 8);
    const allHeaders = {
      host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": dateTime,
      ...headers,
    };
    const normalized = {};
    for (const [rawName, rawValue] of Object.entries(allHeaders)) {
      const name = rawName.toLowerCase();
      const value = String(rawValue).trim().replace(/\s+/g, " ");
      normalized[name] = value;
    }
    const sortedNames = Object.keys(normalized).sort();
    const canonicalHeaders = sortedNames.map((name) => `${name}:${normalized[name]}\n`).join("");
    const signedHeaders = sortedNames.join(";");
    const canonicalQuery = [...query]
      .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
      .map(([k, v]) => `${k}=${v}`)
      .join("&");
    const canonicalRequest = [method, canonicalPath, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
    const scope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", dateTime, scope, sha256Hex(canonicalRequest)].join("\n");
    const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, "s3");
    const kSigning = hmac(kService, "aws4_request");
    const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");
    const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    const fetchHeaders = {};
    for (const [name, value] of Object.entries(normalized)) {
      if (name === "host") continue;
      fetchHeaders[name] = value;
    }
    fetchHeaders.authorization = authorization;
    return fetchHeaders;
  }

  function objectPath(key) {
    return `${basePath}/${encodeRfc3986(bucket)}/${encodeKeyPath(key)}`;
  }

  async function request({ method, canonicalPath, query = [], headers = {}, body = null, payloadHash = EMPTY_SHA256, expected = [200], allowStatus = [], parse }) {
    const signed = sign({ method, canonicalPath, query, headers, payloadHash });
    const url = `${base.origin}${canonicalPath}${query.length ? `?${query.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join("&")}` : ""}`;
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: signed,
        body: body ?? undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err && (err.name === "TimeoutError" || err.name === "AbortError")) {
        throw new ObjectStoreError(`Object store request timed out after ${timeoutMs}ms (${method})`, { status: 0, code: "Timeout" });
      }
      throw new ObjectStoreError(`Object store request failed (${method}): ${err?.message || "network error"}`, { status: 0, code: "NetworkError" });
    }
    if (allowStatus.includes(res.status) && !expected.includes(res.status)) {
      return { res, status: res.status };
    }
    if (!expected.includes(res.status)) {
      let text = "";
      try {
        text = await res.text();
      } catch {
        /* ignore */
      }
      const { code, message, requestId } = parseErrorXml(text, `HTTP_${res.status}`);
      const detail = [message || res.statusText || "request failed", code ? `[${code}]` : ""].filter(Boolean).join(" ");
      throw new ObjectStoreError(`Object store ${method} failed with status ${res.status}: ${detail}`, {
        status: res.status,
        code,
        requestId,
      });
    }
    if (parse) return parse(res);
    try {
      await res.arrayBuffer();
    } catch {
      /* ignore body drain errors */
    }
    return { res, status: res.status };
  }

  function cleanEtag(value) {
    return String(value || "").trim().replace(/^W\//, "").replace(/^"|"$/g, "");
  }

  function buildObjectHeaders({ contentType, cacheControl, metadata } = {}) {
    const headers = {};
    if (contentType) {
      if (/[\r\n\u0000-\u001f\u007f]/.test(String(contentType))) throw new ObjectStoreError("Invalid contentType");
      headers["content-type"] = String(contentType);
    }
    if (cacheControl) {
      if (/[\r\n\u0000-\u001f\u007f]/.test(String(cacheControl))) throw new ObjectStoreError("Invalid cacheControl");
      headers["cache-control"] = String(cacheControl);
    }
    if (metadata && typeof metadata === "object") {
      for (const [rawName, rawValue] of Object.entries(metadata)) {
        if (rawValue === undefined || rawValue === null) continue;
        const name = String(rawName).toLowerCase();
        if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) throw new ObjectStoreError(`Invalid metadata name "${rawName}"`);
        const value = String(rawValue);
        if (/[^\u0020-\u007e]/.test(value)) throw new ObjectStoreError(`Invalid metadata value for "${name}" (ASCII only)`);
        headers[`x-amz-meta-${name}`] = value;
      }
    }
    return headers;
  }

  async function put(relative, body, opts = {}) {
    const key = resolveKey(relative);
    const buffer = await toBuffer(body);
    const payloadHash = sha256Hex(buffer);
    const headers = { "content-length": String(buffer.byteLength), ...buildObjectHeaders(opts) };
    const { res } = await request({
      method: "PUT",
      canonicalPath: objectPath(key),
      headers,
      body: buffer,
      payloadHash,
      expected: [200, 201, 204],
    });
    const etag = cleanEtag(res.headers.get("etag")) || payloadHash;
    return { key, size: buffer.byteLength, etag };
  }

  async function get(relative) {
    const key = resolveKey(relative);
    let found = null;
    await request({
      method: "GET",
      canonicalPath: objectPath(key),
      expected: [200],
      allowStatus: [404],
      parse: async (res) => {
        const arrayBuffer = await res.arrayBuffer();
        const metadata = {};
        for (const [name, value] of res.headers.entries()) {
          if (name.startsWith("x-amz-meta-")) metadata[name.slice("x-amz-meta-".length)] = value;
        }
        found = {
          body: Buffer.from(arrayBuffer),
          contentType: res.headers.get("content-type") || "",
          etag: cleanEtag(res.headers.get("etag")),
          contentLength: Number(res.headers.get("content-length") ?? arrayBuffer.byteLength),
          metadata,
        };
      },
    });
    return found;
  }

  async function exists(relative) {
    const key = resolveKey(relative);
    const { status } = await request({
      method: "HEAD",
      canonicalPath: objectPath(key),
      expected: [200],
      allowStatus: [404],
    });
    return status === 200;
  }

  async function del(relative) {
    const key = resolveKey(relative);
    const { status } = await request({
      method: "DELETE",
      canonicalPath: objectPath(key),
      expected: [204, 200],
      allowStatus: [404],
    });
    return { key, deleted: status !== 404 };
  }

  async function list(relativePrefix = "") {
    const fullPrefix = resolveListPrefix(relativePrefix);
    const results = [];
    let continuationToken = "";
    for (let page = 0; page < 10_000; page += 1) {
      const query = [["list-type", "2"]];
      if (fullPrefix) query.push(["prefix", fullPrefix]);
      if (continuationToken) query.push(["continuation-token", continuationToken]);
      const { xml } = await request({
        method: "GET",
        canonicalPath: `${basePath}/${encodeRfc3986(bucket)}`,
        query,
        expected: [200],
        parse: async (res) => ({ xml: await res.text() }),
      });
      const contentsRegex = /<Contents(?:\s[^>]*)?>([\s\S]*?)<\/Contents>/g;
      let match;
      while ((match = contentsRegex.exec(xml)) !== null) {
        const block = match[1];
        const lastModifiedRaw = xmlTag(block, "LastModified");
        const parsedDate = lastModifiedRaw ? new Date(lastModifiedRaw) : null;
        results.push({
          key: xmlTag(block, "Key"),
          size: Number(xmlTag(block, "Size") || 0),
          etag: cleanEtag(xmlTag(block, "ETag")),
          lastModified: parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : "",
        });
      }
      const truncated = /^true$/i.test(xmlTag(xml, "IsTruncated"));
      const next = xmlTag(xml, "NextContinuationToken");
      if (!truncated || !next) break;
      continuationToken = next;
    }
    return results;
  }

  return {
    config: {
      accountId: config.accountId || "",
      bucket,
      endpoint,
      publicUrl: publicBase,
      prefix,
      region,
    },
    put,
    get,
    delete: del,
    list,
    exists,
    publicUrl,
    resolveKey,
  };
}

export default { loadObjectStoreConfig, createObjectStore, validateKey, ObjectStoreError };
