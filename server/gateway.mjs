/*
 * Download-link gateway backend: storage-backed service, Turnstile check,
 * signed verification cookies and server-rendered public pages.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  AD_BANNER_SLOTS,
  DEFAULT_ADBLOCK_MODAL_TEXT,
  GATEWAY_COUNTDOWN_SECONDS,
  GATEWAY_SETTING_KEYS,
  GATEWAY_VERIFY_MAX_AGE_SECONDS,
  SETTINGS_KEYS,
  buildPublicSettings,
  generateUniqueSlug,
  isHttpUrl,
  isHttpUrlStrict,
  isUsableGatewaySlug,
  isValidGatewaySlug,
  normalizeDestinationUrl,
  parseSmartlinkUrls,
  resolveGatewayDestination,
  withGatewaySettingDefaults,
} from "../shared/gateway.mjs";

export class GatewayError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "GatewayError";
    this.status = status;
    this.code = code;
  }
}

export const VERIFY_TOKEN_COOKIE = "coswaifus_gateway_verify";

function roundTripDiff(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return true;
  return !timingSafeEqual(left, right);
}

function destinationTag(destination) {
  return createHash("sha256").update(String(destination || ""), "utf8").digest("hex").slice(0, 16);
}

export function signVerifyToken(secret, slug, destination, expSeconds) {
  const payload = `${slug}.${expSeconds}.${destinationTag(destination)}`;
  const sig = createHmac("sha256", String(secret)).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyVerifyToken(secret, token, { slug, destination, nowSeconds = Math.floor(Date.now() / 1000) }) {
  if (typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 4) return false;
  const [tokenSlug, expRaw, tag, sig] = parts;
  if (tokenSlug !== slug) return false;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp <= nowSeconds) return false;
  if (tag !== destinationTag(destination)) return false;
  const expected = createHmac("sha256", String(secret))
    .update(`${tokenSlug}.${expRaw}.${tag}`)
    .digest("base64url");
  return !roundTripDiff(expected, sig);
}

export function parseCookieHeader(header) {
  const out = Object.create(null);
  if (typeof header !== "string" || !header) return out;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    let value = part.slice(index + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function publicLink(link) {
  if (!link) return null;
  return {
    slug: link.slug,
    destination_url: link.destination_url,
    target_label: link.target_label || "",
    click_count: Number(link.click_count) || 0,
    is_active: link.is_active !== false,
    created_at: Number(link.created_at) || 0,
    ...(typeof link.vip_direct_url === "string" && link.vip_direct_url ? { vip_direct_url: link.vip_direct_url } : { vip_direct_url: "" }),
  };
}

function assertLinkInput(body, { partial = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new GatewayError(400, "invalid_body", "JSON object body required");
  }
  const out = {};
  if (!partial || body.destination_url !== undefined) {
    const destination = normalizeDestinationUrl(body.destination_url);
    if (!destination) {
      throw new GatewayError(400, "invalid_field", "destination_url harus berupa URL http(s) yang valid");
    }
    out.destination_url = destination;
  }
  if (body.target_label !== undefined) {
    if (body.target_label !== null && typeof body.target_label !== "string") {
      throw new GatewayError(400, "invalid_field", "target_label harus berupa teks");
    }
    const label = String(body.target_label ?? "").trim();
    if (label.length > 40) throw new GatewayError(400, "invalid_field", "target_label maksimal 40 karakter");
    out.target_label = label;
  } else if (!partial) {
    out.target_label = "";
  }
  if (body.is_active !== undefined) {
    if (typeof body.is_active !== "boolean") throw new GatewayError(400, "invalid_field", "is_active harus boolean");
    out.is_active = body.is_active;
  } else if (!partial) {
    out.is_active = true;
  }
  if (body.vip_direct_url !== undefined) {
    if (body.vip_direct_url === null || body.vip_direct_url === "") {
      out.vip_direct_url = null;
    } else {
      const vip = normalizeDestinationUrl(body.vip_direct_url);
      if (!vip) throw new GatewayError(400, "invalid_field", "vip_direct_url harus berupa URL http(s) yang valid atau kosong");
      out.vip_direct_url = vip;
    }
  } else if (!partial) {
    out.vip_direct_url = null;
  }
  if (body.slug !== undefined && body.slug !== null && body.slug !== "") {
    const slug = String(body.slug).trim().toLowerCase();
    if (!isUsableGatewaySlug(slug)) {
      throw new GatewayError(400, "invalid_field", "slug harus 6-8 karakter huruf kecil/angka dan bukan rute yang sudah dipakai");
    }
    out.slug = slug;
  }
  return out;
}

export function validateSettingsPatch(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new GatewayError(400, "invalid_body", "JSON object body required");
  }
  const out = {};
  for (const key of GATEWAY_SETTING_KEYS) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== "string") throw new GatewayError(400, "invalid_field", `${key} harus berupa teks`);
    if (body[key].length > 20000) throw new GatewayError(400, "invalid_field", `${key} terlalu panjang`);
    out[key] = body[key];
  }
  if (out[SETTINGS_KEYS.smartlinks] !== undefined) {
    const values = parseSmartlinkUrls(out[SETTINGS_KEYS.smartlinks]);
    const rawLines = out[SETTINGS_KEYS.smartlinks]
      .split(/[\r\n,]+/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (values.length !== rawLines.length) {
      throw new GatewayError(400, "invalid_field", "Semua smartlink harus berupa URL http(s) yang valid");
    }
    out[SETTINGS_KEYS.smartlinks] = values.join("\n");
  }
  for (const slot of AD_BANNER_SLOTS) {
    const key = slot.settingKey;
    if (out[key] === undefined) continue;
    const value = out[key].trim();
    if (value && !isHttpUrl(value, { allowProtocolRelative: true }) && !/^[A-Za-z0-9_-]{4,128}$/.test(value)) {
      throw new GatewayError(400, "invalid_field", `${key} harus berupa kunci iklan atau URL script http(s)`);
    }
    out[key] = value;
  }
  for (const key of [SETTINGS_KEYS.adNative, SETTINGS_KEYS.adSocialBar]) {
    if (out[key] === undefined) continue;
    const value = out[key].trim();
    if (value && !isHttpUrl(value, { allowProtocolRelative: true })) {
      throw new GatewayError(400, "invalid_field", `${key} harus berupa URL script http(s)`);
    }
    out[key] = value;
  }
  if (out[SETTINGS_KEYS.adblockModalText] !== undefined) {
    const text = out[SETTINGS_KEYS.adblockModalText].trim();
    if (!text) throw new GatewayError(400, "invalid_field", "Teks modal AdBlock tidak boleh kosong");
    if (text.length > 2000) throw new GatewayError(400, "invalid_field", "Teks modal AdBlock maksimal 2000 karakter");
    out[SETTINGS_KEYS.adblockModalText] = text;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Turnstile                                                           */
/* ------------------------------------------------------------------ */

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export function gatewayEnv(env = process.env) {
  const siteKey = String(env.TURNSTILE_SITE_KEY || env.COSWAIFUS_TURNSTILE_SITE_KEY || "").trim();
  const secretKey = String(env.TURNSTILE_SECRET_KEY || env.COSWAIFUS_TURNSTILE_SECRET_KEY || "").trim();
  const verifyUrl = String(env.TURNSTILE_VERIFY_URL || env.COSWAIFUS_TURNSTILE_VERIFY_URL || TURNSTILE_VERIFY_URL).trim();
  const rawBase = String(env.GATEWAY_BASE_URL || env.COSWAIFUS_GATEWAY_BASE_URL || "").trim();
  let baseUrl = "";
  if (rawBase) {
    try {
      const parsed = new URL(rawBase);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") baseUrl = parsed.origin;
    } catch {
      baseUrl = "";
    }
  }
  return {
    siteKey,
    secretKey,
    verifyUrl,
    baseUrl,
    captchaRequired: Boolean(secretKey),
  };
}

export async function verifyTurnstileToken({
  secret,
  token,
  remoteip,
  fetchImpl = globalThis.fetch,
  verifyUrl = TURNSTILE_VERIFY_URL,
}) {
  if (!secret) return { success: true, devMode: true };
  if (typeof token !== "string" || !token.trim()) return { success: false, errorCodes: ["missing-input-response"] };
  const form = new URLSearchParams();
  form.set("secret", secret);
  form.set("response", token.trim());
  if (remoteip) form.set("remoteip", String(remoteip));
  try {
    const res = await fetchImpl(verifyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: form.toString(),
    });
    if (!res.ok) return { success: false, errorCodes: [`http_${res.status}`] };
    const data = await res.json();
    if (data && data.success === true) return { success: true, devMode: false };
    return { success: false, errorCodes: Array.isArray(data?.["error-codes"]) ? data["error-codes"] : ["invalid"] };
  } catch {
    return { success: false, errorCodes: ["network_error"] };
  }
}

/* ------------------------------------------------------------------ */
/* Service                                                             */
/* ------------------------------------------------------------------ */

export function createGatewayService({
  storage,
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  secret = null,
} = {}) {
  const config = gatewayEnv(env);
  const signingSecret = secret || env.GATEWAY_SESSION_SECRET || randomBytes(32).toString("base64url");

  async function getSettings() {
    return withGatewaySettingDefaults(await storage.getSettings());
  }

  async function getPublicSettings() {
    return buildPublicSettings(await getSettings());
  }

  async function listLinks() {
    const links = await storage.listLinks();
    return links
      .map(publicLink)
      .sort((a, b) => b.created_at - a.created_at || a.slug.localeCompare(b.slug));
  }

  async function getLink(slug) {
    if (!isValidGatewaySlug(slug)) return null;
    return storage.getLink(slug);
  }

  async function createLink(body) {
    const input = assertLinkInput(body, { partial: false });
    let slug = body && typeof body.slug === "string" ? input.slug : undefined;
    if (slug) {
      if (await storage.getLink(slug)) throw new GatewayError(409, "slug_taken", `Slug '${slug}' sudah dipakai`);
    } else {
      slug = await generateUniqueSlug({ isTaken: async (candidate) => Boolean(await storage.getLink(candidate)) });
    }
    const link = {
      slug,
      destination_url: input.destination_url,
      target_label: input.target_label,
      click_count: 0,
      is_active: input.is_active !== false,
      created_at: now(),
      ...(input.vip_direct_url ? { vip_direct_url: input.vip_direct_url } : {}),
    };
    return publicLink(await storage.insertLink(link));
  }

  async function updateLink(slug, body) {
    if (!isValidGatewaySlug(slug)) throw new GatewayError(404, "link_not_found", "Tautan tidak ditemukan");
    const existing = await storage.getLink(slug);
    if (!existing) throw new GatewayError(404, "link_not_found", "Tautan tidak ditemukan");
    const patch = assertLinkInput(body, { partial: true });
    delete patch.slug;
    const updated = await storage.updateLink(slug, patch);
    return publicLink(updated);
  }

  async function deleteLink(slug) {
    if (!isValidGatewaySlug(slug)) throw new GatewayError(404, "link_not_found", "Tautan tidak ditemukan");
    const existing = await storage.getLink(slug);
    if (!existing) throw new GatewayError(404, "link_not_found", "Tautan tidak ditemukan");
    await storage.deleteLink(slug);
    return { ok: true, slug };
  }

  async function resetClicks(slug) {
    if (!isValidGatewaySlug(slug)) throw new GatewayError(404, "link_not_found", "Tautan tidak ditemukan");
    const existing = await storage.getLink(slug);
    if (!existing) throw new GatewayError(404, "link_not_found", "Tautan tidak ditemukan");
    const updated = await storage.updateLink(slug, { click_count: 0 });
    return publicLink(updated);
  }

  async function updateSettings(body) {
    const patch = validateSettingsPatch(body);
    if (Object.keys(patch).length > 0) await storage.setSettings(patch);
    return getSettings();
  }

  async function verifyCaptcha({ slug, token, remoteip, isVip = false } = {}) {
    if (typeof slug !== "string" || !slug.trim()) {
      throw new GatewayError(400, "invalid_field", "slug wajib diisi");
    }
    const cleanSlug = slug.trim().toLowerCase();
    if (!isValidGatewaySlug(cleanSlug)) {
      throw new GatewayError(400, "invalid_field", "slug tidak valid");
    }
    if (config.captchaRequired) {
      if (typeof token !== "string" || !token.trim()) {
        throw new GatewayError(400, "captcha_required", "Token captcha wajib diisi");
      }
    }
    const result = await verifyTurnstileToken({
      secret: config.secretKey,
      token: typeof token === "string" ? token : "",
      remoteip,
      fetchImpl,
      verifyUrl: config.verifyUrl,
    });
    if (!result.success) {
      throw new GatewayError(400, "captcha_invalid", "Verifikasi captcha gagal. Silakan coba lagi.", result.errorCodes);
    }
    const link = await storage.getLink(cleanSlug);
    if (!link) throw new GatewayError(404, "link_not_found", "Tautan tidak ditemukan");
    if (link.is_active === false) throw new GatewayError(410, "link_inactive", "Tautan ini sudah tidak aktif");
    const destination = resolveGatewayDestination(link, { isVip });
    if (!destination || !isHttpUrlStrict(destination)) {
      throw new GatewayError(404, "link_not_found", "Tautan tidak ditemukan");
    }
    const updated = await storage.incrementLinkClick(cleanSlug);
    const expiresAt = Math.floor(now() / 1000) + GATEWAY_VERIFY_MAX_AGE_SECONDS;
    const tokenValue = signVerifyToken(signingSecret, cleanSlug, destination, expiresAt);
    const settings = await getPublicSettings();
    return {
      slug: cleanSlug,
      url: destination,
      smartlink_urls: settings.smartlink_urls,
      urls: settings.urls,
      target_label: link.target_label || "",
      verified: true,
      expires_in: GATEWAY_VERIFY_MAX_AGE_SECONDS,
      cookie_max_age: GATEWAY_VERIFY_MAX_AGE_SECONDS,
      verify_token: tokenValue,
      click_count: Number(updated?.click_count) || 0,
      dev_mode: Boolean(result.devMode),
    };
  }

  function verifiedCookieName(slug) {
    return `gw_verified_${slug}`;
  }

  function clientCookieName(slug) {
    return `verified_url_${slug}`;
  }

  function verificationCookieOptions({ slug, secure = false } = {}) {
    return {
      httpOnly: true,
      sameSite: "lax",
      secure: Boolean(secure),
      path: "/",
      maxAge: GATEWAY_VERIFY_MAX_AGE_SECONDS * 1000,
    };
  }

  async function resolveDirectDestination(slug, { isVip = true } = {}) {
    const link = await storage.getLink(slug);
    if (!link || link.is_active === false) return null;
    const destination = resolveGatewayDestination(link, { isVip });
    if (!destination || !isHttpUrlStrict(destination)) return null;
    await storage.incrementLinkClick(slug);
    return destination;
  }

  async function resolveGoRedirect({ slug, cookieHeader, tokenParam, isVip = false }) {
    if (!isValidGatewaySlug(slug)) return { redirect: null };
    const link = await storage.getLink(slug);
    if (!link || link.is_active === false) return { redirect: `/${slug}` };
    const destination = resolveGatewayDestination(link, { isVip });
    if (!destination || !isHttpUrlStrict(destination)) return { redirect: `/${slug}` };
    const cookies = parseCookieHeader(cookieHeader || "");
    const signed = cookies[verifiedCookieName(slug)] || (typeof tokenParam === "string" ? tokenParam : "");
    if (signed && verifyVerifyToken(signingSecret, signed, { slug, destination, nowSeconds: Math.floor(now() / 1000) })) {
      return { redirect: destination, verified: true };
    }
    return { redirect: `/${slug}`, verified: false };
  }

  return {
    config,
    signingSecret,
    getSettings,
    getPublicSettings,
    listLinks,
    getLink,
    createLink,
    updateLink,
    deleteLink,
    resetClicks,
    updateSettings,
    verifyCaptcha,
    verifiedCookieName,
    clientCookieName,
    verificationCookieOptions,
    resolveGoRedirect,
    resolveDirectDestination,
  };
}

/* ------------------------------------------------------------------ */
/* HTML rendering                                                      */
/* ------------------------------------------------------------------ */

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function scriptOrigin(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;
  try {
    const url = new URL(value.startsWith("//") ? `https:${value}` : value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
    return null;
  } catch {
    return null;
  }
}

export function collectAdScriptOrigins(settings) {
  const origins = new Set();
  for (const slot of AD_BANNER_SLOTS) {
    const value = String(settings[slot.settingKey] || "").trim();
    if (!value) continue;
    if (isHttpUrl(value, { allowProtocolRelative: true })) {
      const origin = scriptOrigin(value);
      if (origin) origins.add(origin);
    } else {
      origins.add("https://www.highperformanceformat.com");
    }
  }
  for (const key of [SETTINGS_KEYS.adNative, SETTINGS_KEYS.adSocialBar]) {
    const origin = scriptOrigin(settings[key]);
    if (origin) origins.add(origin);
  }
  return [...origins];
}

export function hasConfiguredAds(settings) {
  if (!settings || typeof settings !== "object") return false;
  for (const slot of AD_BANNER_SLOTS) {
    if (String(settings[slot.settingKey] || "").trim()) return true;
  }
  return Boolean(
    String(settings[SETTINGS_KEYS.adNative] || "").trim() ||
      String(settings[SETTINGS_KEYS.adSocialBar] || "").trim(),
  );
}

export function gatewayCsp(settings) {
  const adOrigins = collectAdScriptOrigins(settings);
  const scriptSources = new Set(["'self'", "https://challenges.cloudflare.com", ...adOrigins]);
  const frameSources = new Set(["'self'", "https://challenges.cloudflare.com", ...adOrigins]);
  const connectSources = new Set([
    "'self'",
    "https://challenges.cloudflare.com",
    "https://pagead2.googlesyndication.com",
  ]);
  return [
    "default-src 'self'",
    "img-src 'self' data: https:",
    "media-src 'self' blob: data:",
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    `script-src ${[...scriptSources].join(" ")}`,
    `frame-src ${[...frameSources].join(" ")}`,
    `connect-src ${[...connectSources].join(" ")}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join("; ");
}

function renderBannerSlot(slot, value, className) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return "";
  const isUrl = isHttpUrl(trimmed, { allowProtocolRelative: true });
  return `<div class="gw-ad-slot ${className}" data-gw-ad="banner" data-gw-key="${escapeHtml(trimmed)}" data-gw-url="${isUrl ? "1" : "0"}" data-gw-width="${slot.width}" data-gw-height="${slot.height}" style="min-width:${slot.width}px;min-height:${slot.height}px"></div>`;
}

function slotValue(settings, id) {
  const slot = AD_BANNER_SLOTS.find((entry) => entry.id === id);
  return slot ? settings[slot.settingKey] : "";
}

function safeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function renderGatewayPage({
  slug,
  settings,
  captcha,
  targetLabel = "",
  countdownSeconds = GATEWAY_COUNTDOWN_SECONDS,
}) {
  const merged = withGatewaySettingDefaults(settings);
  const siteKey = captcha && captcha.siteKey ? String(captcha.siteKey) : "";
  const captchaRequired = Boolean(captcha && captcha.required);
  const modalText = merged[SETTINGS_KEYS.adblockModalText] || DEFAULT_ADBLOCK_MODAL_TEXT;
  const nativeUrl = String(merged[SETTINGS_KEYS.adNative] || "").trim();
  const socialUrl = String(merged[SETTINGS_KEYS.adSocialBar] || "").trim();
  const nativeOk = isHttpUrl(nativeUrl, { allowProtocolRelative: true });
  const socialOk = isHttpUrl(socialUrl, { allowProtocolRelative: true });
  const adsConfigured = hasConfiguredAds(merged);
  const seconds = Number.isInteger(countdownSeconds) && countdownSeconds >= 0 ? countdownSeconds : GATEWAY_COUNTDOWN_SECONDS;
  const clientConfig = {
    slug,
    countdownSeconds: seconds,
    captchaRequired,
    turnstileSiteKey: captchaRequired ? siteKey : "",
    adblockModalText: modalText,
    nativeAdUrl: nativeOk ? nativeUrl : "",
    socialBarUrl: socialOk ? socialUrl : "",
    adsConfigured,
  };

  const ads = {
    left: renderBannerSlot(AD_BANNER_SLOTS[0], slotValue(merged, "160x600"), "gw-ad-left"),
    right: renderBannerSlot(AD_BANNER_SLOTS[1], slotValue(merged, "160x300"), "gw-ad-right"),
    leaderboard: renderBannerSlot(AD_BANNER_SLOTS[2], slotValue(merged, "728x90"), "gw-ad-leaderboard"),
    banner468: renderBannerSlot(AD_BANNER_SLOTS[3], slotValue(merged, "468x60"), "gw-ad-inline"),
    rect300: renderBannerSlot(AD_BANNER_SLOTS[4], slotValue(merged, "300x250"), "gw-ad-inline"),
    mobile320: renderBannerSlot(AD_BANNER_SLOTS[5], slotValue(merged, "320x50"), "gw-ad-mobile"),
  };
  const nativeSlot = nativeOk
    ? `<div class="gw-ad-slot gw-ad-native" data-gw-ad="script" data-gw-url="${escapeHtml(nativeUrl)}" aria-label="Iklan"></div>`
    : "";
  const socialSlot = socialOk
    ? `<div data-gw-ad="social" data-gw-url="${escapeHtml(socialUrl)}" hidden></div>`
    : "";

  const targetBadge = targetLabel
    ? `<p class="gw-target">Tujuan: <strong>${escapeHtml(targetLabel)}</strong></p>`
    : "";

  return `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow, noarchive">
  <meta name="referrer" content="no-referrer">
  <title>Menyiapkan tautan unduhan — Coswaifus</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/gateway-assets/gateway.css">
</head>
<body class="gw-body">
  ${socialSlot}
  <aside class="gw-rail gw-rail-left" aria-hidden="true">${ads.left}</aside>
  <aside class="gw-rail gw-rail-right" aria-hidden="true">${ads.right}</aside>

  <div class="gw-page">
    <header class="gw-header">
      <a class="gw-brand" href="/" aria-label="Coswaifus">
        <span class="gw-brand-mark" aria-hidden="true">C</span>
        <span class="gw-brand-text">Coswaifus<span class="gw-brand-accent">.</span></span>
      </a>
      <span class="gw-code" title="Kode tautan">/${escapeHtml(slug)}</span>
    </header>

    <div class="gw-leaderboard">${ads.leaderboard}</div>

    <main class="gw-main">
      <section class="gw-panel" aria-labelledby="gw-title">
        <div class="gw-code">Gateway Unduhan</div>
        <h1 id="gw-title" class="gw-h1">Menyiapkan tautan unduhan</h1>
        <p class="gw-sub">
          Harap tunggu sebentar. Tautan unduhan Anda sedang disiapkan dan akan tersedia
          setelah hitungan mundur dan verifikasi selesai.
        </p>
        ${targetBadge}

        <div class="gw-countdown-row" aria-live="polite">
          <span class="gw-countdown" id="gw-countdown">${seconds}</span>
          <span class="gw-countdown-label">Detik lagi</span>
        </div>
        <div class="gw-progress" aria-hidden="true"><span class="gw-progress-fill" id="gw-bar-fill"></span></div>

        <div class="gw-widget-area" id="gw-widget-area"${captchaRequired && siteKey ? "" : " hidden"}>
          <div id="gw-turnstile" class="gw-turnstile" aria-label="Verifikasi keamanan"></div>
        </div>
        <p class="gw-dev-note" id="gw-dev-note"${captchaRequired ? " hidden" : ""}>
          Mode pengembangan: verifikasi Cloudflare Turnstile dinonaktifkan karena
          <code>TURNSTILE_SECRET_KEY</code> belum diatur.
        </p>
        <p class="gw-status" id="gw-status" role="status" aria-live="polite">
          Menunggu verifikasi keamanan…
        </p>

        <div class="gw-cta-row">
          <button type="button" class="gw-continue" id="gw-continue" hidden disabled>
            Lanjutkan ke Tautan Unduhan
          </button>
          <button type="button" class="gw-retry" id="gw-retry" hidden>
            Coba verifikasi lagi
          </button>
        </div>

        <div class="gw-inline-ads">
          ${ads.banner468}
          ${ads.rect300}
          ${ads.mobile320}
          ${nativeSlot}
        </div>

        <p class="gw-footnote">
          Tautan tujuan hanya disimpan setelah verifikasi berhasil dan berlaku selama 1 jam.
        </p>
      </section>
    </main>

    <footer class="gw-footer">
      <span>© Coswaifus Archive</span>
      <span class="gw-footer-sep" aria-hidden="true">·</span>
      <a href="/">Kembali ke beranda</a>
    </footer>
  </div>

  <div class="gw-adblock-modal" id="gw-adblock-modal" role="dialog" aria-modal="true" aria-labelledby="gw-adblock-title" hidden>
    <div class="gw-adblock-card">
      <h2 id="gw-adblock-title">AdBlock / VPN Terdeteksi!</h2>
      <p id="gw-adblock-modal-text">${escapeHtml(modalText)}</p>
      <button type="button" id="gw-adblock-modal-dismiss">Mengerti</button>
    </div>
  </div>

  <script id="gateway-config" type="application/json">${safeJsonForScript(clientConfig)}</script>
  <script type="module" src="/gateway-assets/gateway.js"></script>
</body>
</html>`;
}

export function renderInactivePage({ slug, notFound = false }) {
  return `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>Tautan tidak tersedia — Coswaifus</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/gateway-assets/gateway.css">
</head>
<body class="gw-body">
  <div class="gw-page">
    <header class="gw-header">
      <a class="gw-brand" href="/"><span class="gw-brand-mark" aria-hidden="true">C</span><span class="gw-brand-text">Coswaifus<span class="gw-brand-accent">.</span></span></a>
      <span class="gw-code">/${escapeHtml(slug)}</span>
    </header>
    <main class="gw-main">
      <section class="gw-panel">
        <div class="gw-code">Gateway Unduhan</div>
        <h1 class="gw-h1">${notFound ? "Tautan tidak ditemukan" : "Tautan tidak tersedia"}</h1>
        <p class="gw-sub">${notFound ? "Kode tautan ini tidak terdaftar." : "Tautan ini sudah dinonaktifkan atau tidak dapat diakses saat ini."} Silakan kembali ke halaman sebelumnya atau hubungi admin.</p>
        <div class="gw-cta-row"><a class="gw-continue" href="/">Kembali ke beranda</a></div>
      </section>
    </main>
  </div>
</body>
</html>`;
}
