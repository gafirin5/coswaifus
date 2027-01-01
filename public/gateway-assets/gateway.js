/* Coswaifus download-link gateway - gateway.js
 * Vanilla ES module, no dependencies: countdown, Cloudflare Turnstile widget,
 * verification cookie + session/localStorage, popunder smartlink, continue
 * navigation to /<slug>/go, Adsterra ad slots, and AdBlock detection with a
 * once-per-period modal.
 *
 * Server-rendered markup contract (renderGatewayPage):
 *   #gateway-config  JSON blob with slug / countdownSeconds / captchaRequired /
 *                    turnstileSiteKey / adblockModalText / nativeAdUrl /
 *                    socialBarUrl / adsConfigured
 *   #gw-countdown    span holding remaining seconds
 *   #gw-bar-fill     progress bar fill
 *   #gw-continue     continue button (hidden + disabled until verified)
 *   #gw-status       verification status text
 *   #gw-dev-note     dev-mode note
 *   #gw-widget-area  wrapper around the Turnstile widget
 *   #gw-turnstile    widget container for Turnstile
 *   #gw-adblock-modal / #gw-adblock-modal-text / #gw-adblock-modal-dismiss
 *   [data-gw-ad]     ad slots (banner key / script URL / social bar URL)
 */

(function () {
  "use strict";

  var VERIFIED_KEY_PREFIX = "verified_url_";
  var VERIFY_COOKIE_PREFIX = "gw_verified_";
  var SETTINGS_CACHE_KEY = "coswaifus:gateway:settings";
  var ADBLOCK_LAST_SHOWN_KEY = "adblock_last_shown";
  var ADBLOCK_PERIOD_MS = 24 * 60 * 60 * 1000;
  var ADBLOCK_PROBE_URL = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js";
  var ADBLOCK_TIMEOUT_MS = 1500;
  var VERIFY_TIMEOUT_MS = 10000;
  var TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  var BANNER_SCRIPT_HOST = "https://www.highperformanceformat.com";

  function byId(id) {
    return document.getElementById(id);
  }

  function isHttpUrl(value) {
    return typeof value === "string" && /^https?:\/\//i.test(value.trim());
  }

  function splitSmartlinks(settings) {
    var raw = settings && typeof settings === "object" ? settings : {};
    var value = raw.smartlink_urls || raw.urls || raw.global_smartlink_url || "";
    if (Array.isArray(value)) {
      return value.filter(isHttpUrl);
    }
    return String(value || "")
      .split(/[\r\n,]+/)
      .map(function (line) { return line.trim(); })
      .filter(isHttpUrl);
  }

  function shouldShowAdBlockModal(lastShown, now) {
    if (!lastShown) return true;
    var last = Number(lastShown);
    if (!Number.isFinite(last) || last <= 0) return true;
    if (last > now) return true;
    return now - last >= ADBLOCK_PERIOD_MS;
  }

  function safeStorageGet(storage, key) {
    try {
      return storage.getItem(key);
    } catch (_err) {
      return null;
    }
  }

  function safeStorageSet(storage, key, value) {
    try {
      storage.setItem(key, value);
      return true;
    } catch (_err) {
      return false;
    }
  }

  function boot() {
    var configEl = byId("gateway-config");
    if (!configEl) return;
    var cfg;
    try {
      cfg = JSON.parse(configEl.textContent || "{}");
    } catch (_err) {
      cfg = {};
    }
    if (typeof cfg !== "object" || cfg === null) cfg = {};

    var slug = String(cfg.slug || "").trim();
    var countdownSeconds = Number.isInteger(cfg.countdownSeconds) ? cfg.countdownSeconds : 15;
    var captchaRequired = Boolean(cfg.captchaRequired);
    var siteKey = String(cfg.turnstileSiteKey || "").trim();
    var nativeAdUrl = isHttpUrl(cfg.nativeAdUrl) ? String(cfg.nativeAdUrl).trim() : "";
    var socialBarUrl = isHttpUrl(cfg.socialBarUrl) ? String(cfg.socialBarUrl).trim() : "";
    var adsConfigured = Boolean(cfg.adsConfigured);

    var els = {
      countdown: byId("gw-countdown"),
      bar: byId("gw-bar-fill"),
      continue: byId("gw-continue"),
      retry: byId("gw-retry"),
      status: byId("gw-status"),
      devNote: byId("gw-dev-note"),
      turnstile: byId("gw-turnstile"),
      widgetArea: byId("gw-widget-area"),
      modal: byId("gw-adblock-modal"),
      modalText: byId("gw-adblock-modal-text"),
      modalDismiss: byId("gw-adblock-modal-dismiss"),
    };

    if (els.modalText && cfg.adblockModalText) {
      els.modalText.textContent = String(cfg.adblockModalText);
    }

    var countdown = Math.max(0, Number(countdownSeconds) || 0);
    var total = countdown;
    var countdownDone = countdown <= 0;
    var verified = false;
    var submitting = false;
    var timer = null;
    var turnstileWidgetId = null;

    function markStatus(text) {
      if (els.status) els.status.textContent = String(text);
    }

    function updateContinue() {
      if (!els.continue) return;
      var readyNow = verified && countdownDone;
      els.continue.disabled = !readyNow;
      els.continue.hidden = !readyNow;
    }

    function readVerified() {
      if (!slug) return "";
      var fromSession = safeStorageGet(window.sessionStorage, VERIFIED_KEY_PREFIX + slug);
      if (fromSession) return fromSession;
      return safeStorageGet(window.localStorage, VERIFIED_KEY_PREFIX + slug) || "";
    }

    function saveVerified(data) {
      var destination = data && data.url ? String(data.url) : "";
      if (!destination) return;
      verified = true;
      if (slug) {
        safeStorageSet(window.sessionStorage, VERIFIED_KEY_PREFIX + slug, destination);
        safeStorageSet(window.localStorage, VERIFIED_KEY_PREFIX + slug, destination);
        var token = data.verify_token ? String(data.verify_token) : "";
        if (token) {
          var maxAge = Math.max(0, Number(data.cookie_max_age) || 3600);
          try {
            document.cookie =
              VERIFY_COOKIE_PREFIX + encodeURIComponent(slug) + "=" + encodeURIComponent(token) +
              "; Path=/; Max-Age=" + maxAge + "; SameSite=Lax";
          } catch (_err) {
            /* cookie blocked: sessionStorage/localStorage still cover the UI */
          }
        }
      }
      updateContinue();
    }

    function submitVerify(token) {
      if (submitting || !slug) return;
      submitting = true;
      if (els.retry) els.retry.hidden = true;
      markStatus("Memverifikasi…");
      var controller = typeof AbortController === "function" ? new AbortController() : null;
      var timeoutId = window.setTimeout(function () {
        if (controller) controller.abort();
      }, VERIFY_TIMEOUT_MS);

      window
        .fetch("/api/verify-captcha", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug: slug, token: token || "" }),
          cache: "no-store",
          signal: controller ? controller.signal : undefined,
        })
        .then(function (res) {
          return res
            .json()
            .catch(function () { return {}; })
            .then(function (data) {
              if (!res.ok) {
                var message = (data && data.error && data.error.message) || "HTTP " + res.status;
                throw new Error(message);
              }
              return data;
            });
        })
        .then(function (data) {
          window.clearTimeout(timeoutId);
          submitting = false;
          if (!data || !data.url) throw new Error("respons tanpa url");
          saveVerified(data);
          markStatus(
            data.dev_mode
              ? "Verifikasi berhasil (mode pengembangan). Tautan aktif selama 1 jam."
              : "Verifikasi berhasil. Tautan aktif selama 1 jam.",
          );
        })
        .catch(function (err) {
          window.clearTimeout(timeoutId);
          submitting = false;
          markStatus("Verifikasi gagal: " + (err && err.message ? err.message : "coba lagi"));
          if (els.retry) els.retry.hidden = false;
          if (window.turnstile && turnstileWidgetId !== null) {
            try { window.turnstile.reset(turnstileWidgetId); } catch (_err) { /* ignore */ }
          }
        });
    }

    function ensureTurnstileScript() {
      return new Promise(function (resolve) {
        if (window.turnstile) return resolve();
        var script = document.createElement("script");
        script.src = TURNSTILE_SCRIPT;
        script.async = true;
        script.onload = function () { resolve(); };
        script.onerror = function () { resolve(); };
        document.head.appendChild(script);
      });
    }

    function renderTurnstile() {
      if (!captchaRequired || !siteKey) return;
      ensureTurnstileScript().then(function () {
        if (!window.turnstile || !els.turnstile) {
          markStatus("Widget verifikasi gagal dimuat. Muat ulang halaman.");
          return;
        }
        try {
          turnstileWidgetId = window.turnstile.render("#gw-turnstile", {
            sitekey: siteKey,
            callback: submitVerify,
            "error-callback": function () {
              markStatus("Verifikasi captcha gagal. Silakan coba lagi.");
              if (els.retry) els.retry.hidden = false;
            },
            "expired-callback": function () {
              markStatus("Verifikasi captcha kedaluwarsa. Silakan coba lagi.");
            },
          });
        } catch (_err) {
          markStatus("Verifikasi captcha gagal. Silakan coba lagi.");
        }
      });
    }

    function startDevVerification() {
      if (els.devNote) els.devNote.hidden = false;
      markStatus("Mode pengembangan: memverifikasi tautan…");
      submitVerify("");
    }

    function onCountdownDone() {
      countdownDone = true;
      if (els.countdown) els.countdown.textContent = "0";
      if (els.bar) els.bar.style.width = "100%";
      if (captchaRequired) {
        if (siteKey) {
          renderTurnstile();
        } else {
          markStatus("Turnstile belum dikonfigurasi (TURNSTILE_SITE_KEY kosong).");
        }
      } else {
        startDevVerification();
      }
      updateContinue();
    }

    function tick() {
      countdown -= 1;
      if (countdown <= 0) {
        countdown = 0;
        window.clearInterval(timer);
        timer = null;
        onCountdownDone();
        return;
      }
      if (els.countdown) els.countdown.textContent = String(countdown);
      if (els.bar && total > 0) {
        els.bar.style.width = Math.min(100, Math.round(((total - countdown) / total) * 100)) + "%";
      }
    }

    /* Settings are prefetched so the click handler stays synchronous and the
     * popunder window.open() keeps the user gesture (not blocked). */
    var prefetchedSettings = null;
    loadSettings().then(function (settings) {
      prefetchedSettings = settings;
    });

    if (els.continue) {
      els.continue.addEventListener("click", function () {
        var list = splitSmartlinks(prefetchedSettings);
        if (list.length) {
          var chosen = list[Math.floor(Math.random() * list.length)];
          setTimeout(function () {
            try {
              window.open(chosen, "_blank", "noopener,noreferrer");
            } catch (_err) {
              /* popup blocked: navigation still proceeds */
            }
          }, 100);
        }
        window.location.href = "/" + slug + "/go";
      });
    }

    if (els.retry) {
      els.retry.addEventListener("click", function () {
        if (els.retry) els.retry.hidden = true;
        if (captchaRequired && siteKey) {
          if (window.turnstile && turnstileWidgetId !== null) {
            try {
              window.turnstile.reset(turnstileWidgetId);
              markStatus("Menunggu verifikasi keamanan…");
              return;
            } catch (_err) { /* fall through to verify */ }
          }
          submitVerify("");
        } else {
          submitVerify("");
        }
      });
    }

    var settingsPromise = null;
    function loadSettings() {
      if (settingsPromise) return settingsPromise;
      settingsPromise = new Promise(function (resolve) {
        var cached = safeStorageGet(window.localStorage, SETTINGS_CACHE_KEY);
        if (cached) {
          try {
            var parsed = JSON.parse(cached);
            if (parsed && typeof parsed === "object") return resolve(parsed);
          } catch (_err) {
            /* stale cache: refetch */
          }
        }
        window
          .fetch("/api/settings", { cache: "no-store" })
          .then(function (res) {
            if (!res.ok) throw new Error("HTTP " + res.status);
            return res.json();
          })
          .then(function (json) {
            safeStorageSet(window.localStorage, SETTINGS_CACHE_KEY, JSON.stringify(json));
            resolve(json);
          })
          .catch(function () {
            resolve(null);
          });
      });
      return settingsPromise;
    }

    /* Ad slots: render nothing when no ad keys/URLs are configured. */
    function mountAdSlots() {
      var slots = document.querySelectorAll("[data-gw-ad]");
      for (var i = 0; i < slots.length; i += 1) {
        var slot = slots[i];
        var kind = slot.getAttribute("data-gw-ad");
        if (kind === "banner") {
          var key = String(slot.getAttribute("data-gw-key") || "").trim();
          var isUrl = slot.getAttribute("data-gw-url") === "1";
          var width = Number(slot.getAttribute("data-gw-width")) || 0;
          var height = Number(slot.getAttribute("data-gw-height")) || 0;
          if (!key) {
            slot.remove();
            continue;
          }
          if (isUrl) {
            var iframe = document.createElement("iframe");
            iframe.src = key;
            iframe.width = String(width || 300);
            iframe.height = String(height || 250);
            iframe.style.border = "0";
            iframe.setAttribute("scrolling", "no");
            iframe.setAttribute("aria-label", "Iklan");
            slot.appendChild(iframe);
          } else {
            (function (adKey, w, h, host) {
              window.atOptions = { key: adKey, format: "iframe", height: h, width: w, params: {} };
              var script = document.createElement("script");
              script.type = "text/javascript";
              script.async = true;
              script.src = host + "/invoke.js";
              host && slot.appendChild(script);
            })(key, width || 300, height || 250, BANNER_SCRIPT_HOST);
          }
        } else if (kind === "script") {
          var url = String(slot.getAttribute("data-gw-url") || "").trim();
          if (!isHttpUrl(url)) {
            slot.remove();
            continue;
          }
          var s = document.createElement("script");
          s.async = true;
          s.src = url;
          slot.appendChild(s);
        } else if (kind === "social") {
          var social = String(slot.getAttribute("data-gw-url") || "").trim();
          if (!isHttpUrl(social)) {
            slot.remove();
            continue;
          }
          var ss = document.createElement("script");
          ss.async = true;
          ss.src = social;
          document.body.appendChild(ss);
        }
      }
    }

    /* AdBlock detection: HEAD probe with a 1.5s timeout; the modal shows at
     * most once per period (tracked in localStorage). Only runs when at least
     * one ad slot is configured, so unconfigured sites stay quiet. */
    function detectAdBlock() {
      if (!adsConfigured) return;
      if (typeof window.fetch !== "function") return;
      var blocked = false;
      var controller = typeof AbortController === "function" ? new AbortController() : null;
      var settled = false;
      function finish(isBlocked) {
        if (settled) return;
        settled = true;
        blocked = isBlocked;
        var now = Date.now();
        var last = safeStorageGet(window.localStorage, ADBLOCK_LAST_SHOWN_KEY);
        if (!blocked || !shouldShowAdBlockModal(last, now) || !els.modal) return;
        els.modal.hidden = false;
        els.modal.classList.add("is-open");
        safeStorageSet(window.localStorage, ADBLOCK_LAST_SHOWN_KEY, String(now));
      }
      var timeoutId = window.setTimeout(function () {
        if (controller) {
          try { controller.abort(); } catch (_err) { /* ignore */ }
        }
        finish(true);
      }, ADBLOCK_TIMEOUT_MS);
      window
        .fetch(ADBLOCK_PROBE_URL, {
          method: "HEAD",
          mode: "no-cors",
          cache: "no-store",
          signal: controller ? controller.signal : undefined,
        })
        .then(function () {
          window.clearTimeout(timeoutId);
          finish(false);
        })
        .catch(function () {
          window.clearTimeout(timeoutId);
          finish(true);
        });
    }

    if (els.modalDismiss && els.modal) {
      els.modalDismiss.addEventListener("click", function () {
        els.modal.hidden = true;
        els.modal.classList.remove("is-open");
      });
    }

    verified = Boolean(readVerified());
    updateContinue();
    if (els.countdown) els.countdown.textContent = String(countdown);
    if (els.bar && total > 0) els.bar.style.width = "0%";
    if (countdownDone) {
      onCountdownDone();
    } else {
      markStatus(
        captchaRequired
          ? "Menunggu hitungan mundur selesai, lalu selesaikan verifikasi keamanan."
          : "Menunggu hitungan mundur selesai…",
      );
      timer = window.setInterval(tick, 1000);
    }

    mountAdSlots();
    detectAdBlock();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
