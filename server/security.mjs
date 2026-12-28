/*
 * Coswaifus Archive security helpers.
 *
 * - Security response headers (CSP, frame denial, Permissions-Policy, COOP,
 *   optional HSTS) for the app and for `/media` files.
 * - Public base URL resolution that never trusts an arbitrary Host header.
 * - Trust-proxy resolution so client IP / HTTPS detection only honours
 *   X-Forwarded-* when the deployment explicitly opts in.
 */

import { readEnv } from "./env.mjs";

export const DEFAULT_PLACEHOLDER_ORIGIN =
  "https://5173-agrfd4r2h3vu7sblwthpo6miky.instabox.tech";

/* ------------------------------------------------------------------ */
/* Env parsing                                                         */
/* ------------------------------------------------------------------ */

function parseBool(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function parsePositiveInt(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return fallback;
  return parsed;
}

function normalizeOrigin(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  return parsed.origin;
}

/*
 * Express "trust proxy" setting. Accepts a hop count (default 1), "false" /
 * "0" to disable, "loopback" / "uniquelocal" / a comma list of subnets, or
 * "true" for any peer (discouraged; only for a private network).
 */
export function parseTrustProxy(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return 1;
  const value = String(raw).trim();
  const lower = value.toLowerCase();
  if (lower === "false" || lower === "0" || lower === "off" || lower === "no") return false;
  if (lower === "true") return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

export function resolvePublicUrl(env = process.env) {
  // `COSWAIFUS_PUBLIC_URL` (legacy `UMBRA_PUBLIC_URL` / `PUBLIC_URL`) wins over
  // the generic `PUBLIC_URL` fallback; the placeholder is only used when unset.
  const configured = normalizeOrigin(
    readEnv(env, "PUBLIC_URL", ["UMBRA_PUBLIC_URL", "PUBLIC_URL"]),
  );
  if (configured) return configured;
  return DEFAULT_PLACEHOLDER_ORIGIN;
}

export function isHttpsUrl(url) {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Content Security Policy                                             */
/* ------------------------------------------------------------------ */

function sourceList(origins, fallback) {
  const unique = [...new Set(origins.filter(Boolean))];
  return unique.length > 0 ? unique.join(" ") : fallback;
}

export function buildCsp({ publicUrl, mediaOrigins = [], objectStore = null } = {}) {
  const imgSources = ["'self'", "data:", "blob:"];
  if (publicUrl && /^https?:/i.test(publicUrl)) imgSources.push(publicUrl);
  for (const origin of mediaOrigins) if (origin) imgSources.push(origin);
  if (objectStore) {
    if (objectStore.publicUrl) imgSources.push(objectStore.publicUrl);
    if (objectStore.endpoint) imgSources.push(objectStore.endpoint);
  }
  const directives = [
    "default-src 'self'",
    `img-src ${sourceList(imgSources, "'self' data: blob:")}`,
    "media-src 'self' blob: data:",
    "font-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
  ];
  return directives.join("; ");
}

export const MEDIA_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";

/* ------------------------------------------------------------------ */
/* Middleware factories                                                */
/* ------------------------------------------------------------------ */

function makeHeaderMiddleware(csp, { hsts }) {
  return function securityHeaders(req, res, next) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", csp);
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
    if (hsts && req.secure) {
      res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
    }
    next();
  };
}

export function createSecurityHeaders({
  publicUrl,
  mediaOrigins = [],
  objectStore = null,
  hsts = false,
} = {}) {
  return makeHeaderMiddleware(buildCsp({ publicUrl, mediaOrigins, objectStore }), { hsts });
}

export function createMediaSecurityHeaders() {
  return makeHeaderMiddleware(MEDIA_CSP, { hsts: false });
}

export function resolveMediaOrigins(env = process.env) {
  const list = String(readEnv(env, "MEDIA_ORIGINS") || readEnv(env, "CSP_IMG_ORIGINS") || "")
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
  return list
    .map((entry) => {
      if (entry === "https:" || entry === "http:") return entry;
      return normalizeOrigin(entry) || entry;
    })
    .filter(Boolean);
}

export function securityConfig(env = process.env) {
  return {
    trustProxy: parseTrustProxy(readEnv(env, "TRUST_PROXY")),
    hsts: parseBool(readEnv(env, "HSTS"), true),
    ogRateMax: parsePositiveInt(readEnv(env, "OG_RATE_MAX"), 60),
    ogRateWindowMs: Math.max(1000, parsePositiveInt(readEnv(env, "OG_RATE_WINDOW_SECONDS"), 60) * 1000),
    publicUrl: resolvePublicUrl(env),
    mediaOrigins: resolveMediaOrigins(env),
  };
}

/* ------------------------------------------------------------------ */
/* Small in-memory per-IP limiter (for /og/* and similar)              */
/* ------------------------------------------------------------------ */

export function createIpRateLimiter({ max, windowMs }) {
  const hits = new Map();
  let lastSweep = 0;

  function sweep(now) {
    if (now - lastSweep < windowMs) return;
    lastSweep = now;
    for (const [ip, list] of hits) {
      const recent = list.filter((at) => now - at < windowMs);
      if (recent.length === 0) hits.delete(ip);
      else hits.set(ip, recent);
    }
  }

  return function check(ip, now = Date.now()) {
    sweep(now);
    if (!max || max <= 0) return { limited: false, retryAfter: 0 };
    const key = ip || "unknown";
    const list = (hits.get(key) || []).filter((at) => now - at < windowMs);
    if (list.length >= max) {
      hits.set(key, list);
      const retryAfter = Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000));
      return { limited: true, retryAfter };
    }
    list.push(now);
    hits.set(key, list);
    return { limited: false, retryAfter: 0 };
  };
}
