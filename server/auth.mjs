/*
 * Admin authentication for Coswaifus Archive.
 *
 * - Password comes from COSWAIFUS_ADMIN_PASSWORD (legacy UMBRA_ADMIN_PASSWORD),
 *   legacy COSWAIFUS_ADMIN_TOKEN/UMBRA_ADMIN_TOKEN, or a generated passphrase
 *   persisted at <storage>/admin-password.txt (0600).
 * - Sessions are signed, expiring HMAC cookies (`coswaifus_admin`) with an
 *   HttpOnly / SameSite=Lax cookie. The legacy `umbra_admin` cookie is still
 *   accepted and migrated. A password fingerprint invalidates old sessions
 *   when the password changes.
 * - CSRF for cookie-authenticated mutations uses a per-session synchronizer
 *   token (`x-coswaifus-csrf`, legacy `x-umbra-csrf`) delivered by
 *   GET /api/admin/session.
 * - Failed logins are rate-limited per IP in memory (5 failures / 15 min).
 * - Logout revokes the session nonce for the lifetime of the server process.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { readEnvEntry } from "./env.mjs";

export const SESSION_COOKIE = "coswaifus_admin";
export const LEGACY_SESSION_COOKIE = "umbra_admin";
export const CSRF_HEADER = "x-coswaifus-csrf";
export const LEGACY_CSRF_HEADER = "x-umbra-csrf";
export const PASSWORD_FILENAME = "admin-password.txt";
export const SESSION_SECRET_FILENAME = ".session-secret";

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const REMEMBER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_FAILED_LOGINS = 5;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

const DEFAULT_LOGIN_DELAY_MS = 15;
const MIN_SECRET_LENGTH = 32;

function digest(value) {
  return createHash("sha256").update(String(value), "utf8").digest();
}

function safeEqual(a, b) {
  return timingSafeEqual(digest(a), digest(b));
}

function sign(secret, data) {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCookies(header) {
  const out = Object.create(null);
  if (typeof header !== "string" || header.length === 0) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name) continue;
    let value = part.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

async function loadOrCreatePasswordFile(file) {
  let existing = null;
  try {
    existing = await fs.readFile(file, "utf8");
  } catch (err) {
    if (!err || err.code !== "ENOENT") throw err;
  }

  if (existing !== null) {
    const candidate = existing.replace(/\r?\n$/, "");
    if (candidate.length > 0) {
      await fs.chmod(file, 0o600).catch(() => undefined);
      return { password: candidate, generated: false };
    }
  }

  const generated = randomBytes(18).toString("base64url");
  try {
    await fs.writeFile(file, generated, {
      encoding: "utf8",
      mode: 0o600,
      flag: existing === null ? "wx" : "w",
    });
  } catch (err) {
    if (err && err.code === "EEXIST") {
      const raced = (await fs.readFile(file, "utf8")).replace(/\r?\n$/, "");
      if (raced.length > 0) return { password: raced, generated: false };
    }
    throw err;
  }
  await fs.chmod(file, 0o600).catch(() => undefined);
  return { password: generated, generated: true };
}

async function loadOrCreateSessionSecret(file) {
  try {
    const existing = (await fs.readFile(file, "utf8")).trim();
    if (existing.length >= MIN_SECRET_LENGTH) {
      await fs.chmod(file, 0o600).catch(() => undefined);
      return existing;
    }
  } catch (err) {
    if (!err || err.code !== "ENOENT") throw err;
  }

  const generated = randomBytes(32).toString("base64url");
  await fs.writeFile(file, generated, { encoding: "utf8", mode: 0o600, flag: "w" });
  await fs.chmod(file, 0o600).catch(() => undefined);
  return generated;
}

export async function createAdminAuth({
  storageDir,
  env = process.env,
  log = console,
  loginDelayMs = DEFAULT_LOGIN_DELAY_MS,
} = {}) {
  if (!storageDir || typeof storageDir !== "string") {
    throw new Error("createAdminAuth requires a storageDir");
  }
  await fs.mkdir(storageDir, { recursive: true });

  const passwordFile = path.join(storageDir, PASSWORD_FILENAME);
  const sessionSecretFile = path.join(storageDir, SESSION_SECRET_FILENAME);

  const envPasswordEntry = readEnvEntry(env, "ADMIN_PASSWORD");
  const envTokenEntry = readEnvEntry(env, "ADMIN_TOKEN");
  const envPassword = typeof envPasswordEntry.value === "string" ? envPasswordEntry.value.trim() : "";
  const envToken = typeof envTokenEntry.value === "string" ? envTokenEntry.value.trim() : "";

  let password;
  let passwordSource;
  let generatedPassword = false;

  if (envPassword) {
    password = envPassword;
    passwordSource = "env-password";
    log.info(`[coswaifus-auth] admin password loaded from ${envPasswordEntry.key}`);
  } else if (envToken) {
    password = envToken;
    passwordSource = "env-token";
    log.info(`[coswaifus-auth] admin password loaded from ${envTokenEntry.key}`);
  } else {
    const loaded = await loadOrCreatePasswordFile(passwordFile);
    password = loaded.password;
    passwordSource = "file";
    generatedPassword = loaded.generated;
    log.info(
      `[coswaifus-auth] admin password ${generatedPassword ? "generated" : "loaded"} at ${passwordFile}`,
    );
  }

  if (typeof password !== "string" || password.length === 0) {
    throw new Error("Admin password must not be empty");
  }

  const sessionSecret = await loadOrCreateSessionSecret(sessionSecretFile);
  await fs.chmod(sessionSecretFile, 0o600).catch(() => undefined);
  const passwordFingerprint = createHash("sha256").update(password, "utf8").digest("base64url");

  const failedLogins = new Map();
  const revokedSessions = new Map();

  function pruneRevoked(now) {
    for (const [nonce, exp] of revokedSessions) {
      if (!Number.isFinite(exp) || exp <= now) revokedSessions.delete(nonce);
    }
  }

  function recentFailures(ip, now) {
    const list = failedLogins.get(ip) || [];
    const recent = list.filter((at) => now - at < LOGIN_WINDOW_MS);
    if (recent.length === 0) failedLogins.delete(ip);
    else if (recent.length !== list.length) failedLogins.set(ip, recent);
    return recent;
  }

  function checkLoginRateLimit(ip, now = Date.now()) {
    pruneRevoked(now);
    const recent = recentFailures(ip, now);
    if (recent.length < MAX_FAILED_LOGINS) return { limited: false };
    const oldest = recent[0];
    const retryAfter = Math.max(1, Math.ceil((oldest + LOGIN_WINDOW_MS - now) / 1000));
    return { limited: true, retryAfter };
  }

  function recordFailedLogin(ip, now = Date.now()) {
    const recent = recentFailures(ip, now);
    recent.push(now);
    failedLogins.set(ip, recent.slice(-MAX_FAILED_LOGINS * 2));
  }

  function resetFailedLogins(ip) {
    failedLogins.delete(ip);
  }

  function verifyPassword(candidate) {
    const supplied = typeof candidate === "string" ? candidate : "";
    const matches = safeEqual(supplied, password);
    return supplied.length > 0 && matches;
  }

  async function verifyLoginPassword(candidate) {
    const matches = verifyPassword(candidate);
    if (loginDelayMs > 0) await sleep(loginDelayMs);
    return matches;
  }

  function csrfTokenFor(payload) {
    return sign(sessionSecret, `csrf:${payload.nonce}`);
  }

  function verifyCsrf(payload, supplied) {
    if (!payload || typeof payload.nonce !== "string" || typeof supplied !== "string" || !supplied) {
      return false;
    }
    return safeEqual(supplied, csrfTokenFor(payload));
  }

  function createSession({ remember = false, now = Date.now() } = {}) {
    const ttlMs = remember ? REMEMBER_TTL_MS : SESSION_TTL_MS;
    const payload = {
      v: 1,
      iat: now,
      exp: now + ttlMs,
      remember: Boolean(remember),
      nonce: randomBytes(18).toString("base64url"),
      fp: passwordFingerprint,
    };
    const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const token = `${body}.${sign(sessionSecret, body)}`;
    return { token, payload, ttlMs, csrfToken: csrfTokenFor(payload) };
  }

  function verifySessionToken(token, now = Date.now()) {
    if (typeof token !== "string" || token.length === 0) return null;
    const dot = token.indexOf(".");
    if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
    const body = token.slice(0, dot);
    const signature = token.slice(dot + 1);
    if (!safeEqual(signature, sign(sessionSecret, body))) return null;

    let payload;
    try {
      payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    if (!payload || typeof payload !== "object" || payload.v !== 1) return null;
    if (!Number.isFinite(payload.exp) || payload.exp <= now) return null;
    if (typeof payload.nonce !== "string" || payload.nonce.length < 8) return null;
    if (typeof payload.fp !== "string" || !safeEqual(payload.fp, passwordFingerprint)) return null;
    if (revokedSessions.has(payload.nonce)) {
      const exp = revokedSessions.get(payload.nonce);
      if (Number.isFinite(exp) && exp > now) return null;
      revokedSessions.delete(payload.nonce);
    }
    return payload;
  }

  function readCookieToken(req) {
    const header =
      req && typeof req.get === "function"
        ? req.get("cookie")
        : req && req.headers
          ? req.headers.cookie
          : "";
    const cookies = parseCookies(header);
    if (cookies[SESSION_COOKIE]) {
      return { token: cookies[SESSION_COOKIE], cookieName: SESSION_COOKIE, legacy: false };
    }
    if (cookies[LEGACY_SESSION_COOKIE]) {
      return { token: cookies[LEGACY_SESSION_COOKIE], cookieName: LEGACY_SESSION_COOKIE, legacy: true };
    }
    return null;
  }

  function getCookieSessionDetail(req) {
    const entry = readCookieToken(req);
    if (!entry) return null;
    const payload = verifySessionToken(entry.token);
    if (!payload) return null;
    return { payload, token: entry.token, cookieName: entry.cookieName, legacy: entry.legacy };
  }

  function getCookieSession(req) {
    const detail = getCookieSessionDetail(req);
    return detail ? detail.payload : null;
  }

  function getProvidedCsrfToken(req) {
    if (!req || typeof req.get !== "function") return "";
    const canonical = req.get(CSRF_HEADER);
    if (typeof canonical === "string" && canonical) return canonical;
    const legacy = req.get(LEGACY_CSRF_HEADER);
    return typeof legacy === "string" ? legacy : "";
  }

  function revokeSession(payload) {
    if (!payload || typeof payload.nonce !== "string") return;
    const now = Date.now();
    revokedSessions.set(payload.nonce, Number.isFinite(payload.exp) ? payload.exp : now + SESSION_TTL_MS);
    pruneRevoked(now);
  }

  function isSecureRequest(req) {
    if (!req) return false;
    /*
     * `req.secure` is set by Express from the socket and, only when
     * `trust proxy` is configured, from a trusted X-Forwarded-Proto hop.
     * Never read the raw header here: an untrusted client could claim HTTPS.
     */
    if (typeof req.secure === "boolean") return req.secure;
    return Boolean(req.socket && req.socket.encrypted);
  }

  function cookieOptions({ secure = false, remember = false } = {}) {
    return {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: Boolean(secure),
      maxAge: remember ? REMEMBER_TTL_MS : SESSION_TTL_MS,
    };
  }

  function clearCookieOptions({ secure = false } = {}) {
    return {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: Boolean(secure),
    };
  }

  return {
    passwordFile,
    sessionSecretFile,
    passwordSource,
    generatedPassword,
    verifyPassword,
    verifyLoginPassword,
    checkLoginRateLimit,
    recordFailedLogin,
    resetFailedLogins,
    createSession,
    verifySessionToken,
    getCookieSession,
    getCookieSessionDetail,
    getProvidedCsrfToken,
    csrfTokenFor,
    verifyCsrf,
    revokeSession,
    isSecureRequest,
    cookieOptions,
    clearCookieOptions,
  };
}
