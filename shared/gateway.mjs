/*
 * Shared helpers for the Coswaifus download-link gateway.
 *
 * This module is imported by both the Express backend and the standalone
 * gateway browser bundle, so it must stay free of Node-only imports.
 */

export const GATEWAY_SLUG_RE = /^[a-z0-9]{6,8}$/;
export const GATEWAY_SLUG_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
export const DEFAULT_SLUG_LENGTH = 6;
export const GATEWAY_COUNTDOWN_SECONDS = 15;
export const GATEWAY_VERIFY_MAX_AGE_SECONDS = 3600;

/* Single-segment web routes owned by the archive app (never valid link codes). */
export const RESERVED_GATEWAY_SLUGS = new Set([
  "studio",
  "popular",
  "contact",
  "archive",
  "login",
  "favorites",
  "cosplayers",
  "characters",
  "collection",
  "tags",
  "info",
  "tos",
  "api",
  "media",
  "og",
  "assets",
  "gateway",
  "gateway-ad",
  "gateway-assets",
  "favicon",
  "robots",
  "sitemap",
]);

export function isValidGatewaySlug(value) {
  return typeof value === "string" && GATEWAY_SLUG_RE.test(value);
}

export function isReservedGatewaySlug(value) {
  return RESERVED_GATEWAY_SLUGS.has(String(value || "").toLowerCase());
}

export function isUsableGatewaySlug(value) {
  return isValidGatewaySlug(value) && !isReservedGatewaySlug(value);
}

function cryptoRandomUnit() {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] / 0x100000000;
}

function randomIndex(alphabetLength, random) {
  if (typeof random === "function") {
    const value = Number(random());
    const unit = Number.isFinite(value) ? Math.min(Math.max(value, 0), 0.999999999999) : 0;
    return Math.floor(unit * alphabetLength);
  }
  const limit = Math.floor(0x100000000 / alphabetLength) * alphabetLength;
  const buf = new Uint32Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % alphabetLength;
  }
}

export function generateSlug({ length = DEFAULT_SLUG_LENGTH, random } = {}) {
  if (!Number.isInteger(length) || length < 6 || length > 8) {
    throw new RangeError("Slug length must be an integer between 6 and 8");
  }
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += GATEWAY_SLUG_ALPHABET[randomIndex(GATEWAY_SLUG_ALPHABET.length, random)];
  }
  return out;
}

export async function generateUniqueSlug({
  length = DEFAULT_SLUG_LENGTH,
  isTaken = () => false,
  maxAttempts = 1000,
  random,
} = {}) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = generateSlug({ length, random });
    if (isReservedGatewaySlug(candidate)) continue;
    if (await isTaken(candidate)) continue;
    return candidate;
  }
  throw new Error("Could not generate a unique gateway slug");
}

/* ------------------------------------------------------------------ */
/* URLs + settings                                                     */
/* ------------------------------------------------------------------ */

export function isHttpUrl(value, { allowProtocolRelative = false } = {}) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  const candidate = allowProtocolRelative && trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function isHttpUrlStrict(value) {
  if (!isHttpUrl(value)) return false;
  try {
    const parsed = new URL(String(value).trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function normalizeDestinationUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (!isHttpUrlStrict(trimmed)) return null;
  return trimmed;
}

export function parseSmartlinkUrls(raw) {
  const source = Array.isArray(raw) ? raw : String(raw ?? "").split(/[\r\n,]+/);
  const out = [];
  for (const entry of source) {
    if (typeof entry !== "string") continue;
    const value = entry.trim();
    if (!value) continue;
    if (!isHttpUrlStrict(value)) continue;
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

export const SETTINGS_KEYS = {
  smartlinks: "global_smartlink_url",
  adBanner160x600: "ad_banner_160x600",
  adBanner160x300: "ad_banner_160x300",
  adBanner728x90: "ad_banner_728x90",
  adBanner468x60: "ad_banner_468x60",
  adBanner300x250: "ad_banner_300x250",
  adBanner320x50: "ad_banner_320x50",
  adNative: "ad_native",
  adSocialBar: "ad_social_bar",
  adblockModalText: "adblock_modal_text",
};

export const AD_BANNER_SLOTS = [
  { id: "160x600", settingKey: SETTINGS_KEYS.adBanner160x600, width: 160, height: 600, label: "Skyscraper kiri" },
  { id: "160x300", settingKey: SETTINGS_KEYS.adBanner160x300, width: 160, height: 300, label: "Skyscraper kanan" },
  { id: "728x90", settingKey: SETTINGS_KEYS.adBanner728x90, width: 728, height: 90, label: "Leaderboard" },
  { id: "468x60", settingKey: SETTINGS_KEYS.adBanner468x60, width: 468, height: 60, label: "Banner" },
  { id: "300x250", settingKey: SETTINGS_KEYS.adBanner300x250, width: 300, height: 250, label: "Medium rectangle" },
  { id: "320x50", settingKey: SETTINGS_KEYS.adBanner320x50, width: 320, height: 50, label: "Banner mobile" },
];

export const DEFAULT_ADBLOCK_MODAL_TEXT =
  "AdBlock / VPN terdeteksi! Layanan tautan gratis ini bergantung pada pendapatan iklan agar tetap online. Mohon pertimbangkan untuk menonaktifkan AdBlocker atau menambahkan situs ini ke whitelist.";

export const DEFAULT_GATEWAY_SETTINGS = Object.freeze({
  [SETTINGS_KEYS.smartlinks]: "",
  [SETTINGS_KEYS.adBanner160x600]: "",
  [SETTINGS_KEYS.adBanner160x300]: "",
  [SETTINGS_KEYS.adBanner728x90]: "",
  [SETTINGS_KEYS.adBanner468x60]: "",
  [SETTINGS_KEYS.adBanner300x250]: "",
  [SETTINGS_KEYS.adBanner320x50]: "",
  [SETTINGS_KEYS.adNative]: "",
  [SETTINGS_KEYS.adSocialBar]: "",
  [SETTINGS_KEYS.adblockModalText]: DEFAULT_ADBLOCK_MODAL_TEXT,
});

export const GATEWAY_SETTING_KEYS = Object.freeze(Object.values(SETTINGS_KEYS));

export function withGatewaySettingDefaults(settings) {
  const out = { ...DEFAULT_GATEWAY_SETTINGS };
  if (settings && typeof settings === "object") {
    for (const key of GATEWAY_SETTING_KEYS) {
      if (typeof settings[key] === "string") out[key] = settings[key];
    }
  }
  return out;
}

export function buildPublicSettings(settings) {
  const merged = withGatewaySettingDefaults(settings);
  const urls = parseSmartlinkUrls(merged[SETTINGS_KEYS.smartlinks]);
  return {
    smartlink_urls: urls,
    urls,
    global_smartlink_url: urls.join("\n"),
  };
}

/* ------------------------------------------------------------------ */
/* VIP bypass extension point                                          */
/* ------------------------------------------------------------------ */

/*
 * The current site has no VIP entitlement system. When one is added, resolve
 * the caller's VIP status (cookie / account lookup) and pass { isVip: true } to
 * this helper: it prefers the link's `vip_direct_url` when present and falls
 * back to the normal destination. VIP users should also skip the gateway UI
 * entirely and use the returned URL directly.
 */
export function resolveGatewayDestination(link, { isVip = false } = {}) {
  if (!link || typeof link !== "object") return null;
  if (isVip && typeof link.vip_direct_url === "string" && link.vip_direct_url.trim()) {
    return link.vip_direct_url.trim();
  }
  return typeof link.destination_url === "string" ? link.destination_url : null;
}

/* ------------------------------------------------------------------ */
/* AdBlock detection + modal throttle                                  */
/* ------------------------------------------------------------------ */

export const ADBLOCK_LAST_SHOWN_KEY = "adblock_last_shown";
export const ADBLOCK_PERIOD_MS = 24 * 60 * 60 * 1000;
export const ADBLOCK_PROBE_URL = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js";
export const ADBLOCK_TIMEOUT_MS = 1500;

export function shouldShowAdBlockModal({
  now = Date.now(),
  lastShownAt = null,
  periodMs = ADBLOCK_PERIOD_MS,
} = {}) {
  if (lastShownAt === null || lastShownAt === undefined || lastShownAt === "") return true;
  const last = Number(lastShownAt);
  if (!Number.isFinite(last) || last <= 0) return true;
  if (last > now) return true;
  return now - last >= periodMs;
}

export function recordAdBlockShown({ now = Date.now(), storage = null } = {}) {
  try {
    storage?.setItem?.(ADBLOCK_LAST_SHOWN_KEY, String(now));
  } catch {
    /* private mode / quota: showing once per page load is acceptable */
  }
  return now;
}

export async function detectAdBlock({
  fetchImpl = globalThis.fetch,
  timeoutMs = ADBLOCK_TIMEOUT_MS,
  url = ADBLOCK_PROBE_URL,
  AbortControllerImpl = globalThis.AbortController,
} = {}) {
  if (typeof fetchImpl !== "function") return false;
  const controller = typeof AbortControllerImpl === "function" ? new AbortControllerImpl() : null;
  let timer;
  try {
    const request = fetchImpl(url, {
      method: "HEAD",
      mode: "no-cors",
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
    });
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        try {
          controller?.abort?.();
        } catch {
          /* ignore */
        }
        resolve({ timedOut: true });
      }, timeoutMs);
    });
    const result = await Promise.race([
      Promise.resolve(request).then(() => ({ ok: true })).catch(() => ({ ok: false })),
      timeout,
    ]);
    if (result && result.timedOut) return true;
    return !result.ok;
  } catch {
    return true;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
