import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const PORT = Number(process.env.PORT ?? 4173);
const BASE = `http://localhost:${PORT}`;
const CHROMIUM = process.env.CHROMIUM_PATH ?? "/usr/bin/chromium";
const SHOTS = "screenshots";
mkdirSync(SHOTS, { recursive: true });

const issues = [];
const checks = [];
const screenshots = [];

function check(name, condition, detail = "") {
  checks.push({ name, ok: Boolean(condition), detail });
  if (!condition) throw new Error(`Check failed: ${name}${detail ? ` (${detail})` : ""}`);
  console.log(`  ok  ${name}${detail ? ` - ${detail}` : ""}`);
}

async function waitForServer(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Server did not start at ${url}`);
}

function watchPage(page, label) {
  page.on("console", (message) => {
    if (message.type() === "error") issues.push(`${label} console.error: ${message.text()}`);
  });
  page.on("pageerror", (error) => {
    issues.push(`${label} pageerror: ${error.message}`);
  });
  page.on("requestfailed", (request) => {
    const failure = request.failure()?.errorText ?? "";
    if (failure.includes("ERR_ABORTED")) return;
    issues.push(`${label} requestfailed: ${request.url()} ${failure}`);
  });
}

async function shot(page, name) {
  const path = join(SHOTS, name);
  await page.screenshot({ path });
  screenshots.push(path);
  console.log(`  captured ${path}`);
}

async function waitVideoReady(frame, timeoutMs = 20000) {
  await frame.locator("video").evaluate(
    (video, timeout) =>
      new Promise((resolve, reject) => {
        const started = Date.now();
        const tick = () => {
          if (video.readyState >= 2) return resolve();
          if (Date.now() - started > timeout) return reject(new Error("video never became ready"));
          setTimeout(tick, 100);
        };
        tick();
      }),
    timeoutMs,
  );
}

async function waitPlaying(frame, timeoutMs = 15000) {
  await frame.locator("video").evaluate(
    (video, timeout) =>
      new Promise((resolve, reject) => {
        const started = Date.now();
        const tick = () => {
          if (!video.paused && video.currentTime > 0.2) return resolve();
          if (Date.now() - started > timeout) {
            return reject(new Error(`video not playing (paused=${video.paused}, t=${video.currentTime})`));
          }
          setTimeout(tick, 100);
        };
        tick();
      }),
    timeoutMs,
  );
}

const server = spawn(process.execPath, ["scripts/serve-dist.mjs"], {
  stdio: ["ignore", "inherit", "inherit"],
  env: { ...process.env, PORT: String(PORT) },
});

let browser;
try {
  await waitForServer(BASE);
  browser = await chromium.launch({
    executablePath: CHROMIUM,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--autoplay-policy=no-user-gesture-required",
    ],
  });

  // ---------------------------------------------------------------- landing
  console.log("\n[1/5] landing page");
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    watchPage(page, "landing");
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.locator(".video-card").first().waitFor();
    check("landing renders the catalog", (await page.locator(".video-card").count()) === 3);
    await shot(page, "01-landing.png");
    await page.close();
  }

  // ------------------------------------------------------- watch + iframe
  console.log("\n[2/5] watch page /d/neon-city (HLS inside iframe)");
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    watchPage(page, "watch");
    await page.goto(`${BASE}/d/neon-city`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => document.querySelector(".bridge-status")?.textContent?.includes("connected"),
      undefined,
      { timeout: 25000 },
    );
    check("embed posted player:ready to parent", true);

    const frame = page.frameLocator("iframe.watch-embed");
    await waitVideoReady(frame);
    const hlsInfo = await frame.locator("video").evaluate((video) => ({
      src: video.currentSrc,
      duration: video.duration,
    }));
    check("video element has a source", Boolean(hlsInfo.src), hlsInfo.src);
    check("HLS duration is 24s", Math.abs(hlsInfo.duration - 24) < 1.5, `${hlsInfo.duration}s`);
    const qualityOptions = await frame.locator(".vp-select[aria-label='Quality'] option").count();
    check("quality selector lists HLS renditions", qualityOptions >= 3, `${qualityOptions} options`);
    await shot(page, "02-watch-poster.png");

    await frame.locator(".vp-bigplay").click();
    await waitPlaying(frame);
    await page.waitForFunction(() => document.querySelector(".bridge-log")?.textContent?.includes("playing"), undefined, {
      timeout: 10000,
    });
    check("player plays and reports 'playing' to the watch page", true);
    await shot(page, "03-watch-playing.png");

    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await frame.locator("video").evaluate(
      (video) =>
        new Promise((resolve, reject) => {
          const started = Date.now();
          const tick = () => {
            if (video.paused) return resolve();
            if (Date.now() - started > 5000) return reject(new Error("pause command ignored"));
            setTimeout(tick, 100);
          };
          tick();
        }),
    );
    check("parent-to-embed 'pause' command works", true);

    await page.getByRole("button", { name: "Seek 50%" }).click();
    const seeked = await frame.locator("video").evaluate(
      (video) =>
        new Promise((resolve, reject) => {
          const target = video.duration / 2;
          const started = Date.now();
          const tick = () => {
            if (Math.abs(video.currentTime - target) < 2) return resolve(video.currentTime);
            if (Date.now() - started > 5000) return reject(new Error("seek command ignored"));
            setTimeout(tick, 100);
          };
          tick();
        }),
    );
    check("parent-to-embed 'seek' command works", true, `t=${seeked.toFixed(1)}s`);

    await page.getByRole("button", { name: "Play", exact: true }).click();
    await waitPlaying(frame);
    check("parent-to-embed 'play' command resumes playback", true);
    await page.close();
  }

  // ------------------------------------------------------ embed standalone
  console.log("\n[3/5] embed page /e/neon-city (standalone)");
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    watchPage(page, "embed");
    await page.goto(`${BASE}/e/neon-city`, { waitUntil: "domcontentloaded" });
    await waitVideoReady(page);
    check("embed page is full-viewport black player", true);
    await shot(page, "04-embed-poster.png");
    await page.locator(".vp-bigplay").click();
    await waitPlaying(page);
    check("standalone embed plays", true);

    // Quality switch down to 360p.
    await page.locator(".vp-select[aria-label='Quality']").selectOption("0");
    await page.waitForFunction(
      () => document.querySelector(".vp-quality-badge")?.textContent === "360p",
      undefined,
      { timeout: 15000 },
    );
    check("quality selector switches HLS level", true, "360p");

    // Captions toggle.
    await page.getByRole("button", { name: "Show captions" }).click();
    const captionMode = await page.locator("video").evaluate((video) => video.textTracks[0]?.mode);
    check("captions toggle enables the text track", captionMode === "showing", String(captionMode));

    // Playback speed.
    await page.locator(".vp-select[aria-label='Playback speed']").selectOption("1.5");
    const rate = await page.locator("video").evaluate((video) => video.playbackRate);
    check("speed selector changes playbackRate", rate === 1.5, `${rate}x`);

    // Volume + mute.
    await page.getByRole("button", { name: "Mute" }).click();
    const muted = await page.locator("video").evaluate((video) => video.muted);
    check("volume button mutes", muted === true);

    // Keyboard: space toggles pause, M unmutes, arrows seek.
    await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
    await page.keyboard.press("m");
    const unmuted = await page.locator("video").evaluate((video) => !video.muted);
    check("keyboard 'm' unmutes", unmuted === true);
    const before = await page.locator("video").evaluate((video) => video.currentTime);
    await page.keyboard.press("ArrowRight");
    const after = await page.locator("video").evaluate((video) => video.currentTime);
    check("keyboard ArrowRight seeks forward", after > before, `${before.toFixed(1)} -> ${after.toFixed(1)}`);

    // Fullscreen.
    await page.getByRole("button", { name: "Enter fullscreen" }).click();
    await page.waitForFunction(() => document.fullscreenElement !== null, undefined, { timeout: 5000 });
    check("fullscreen button enters fullscreen", true);
    await page.mouse.move(640, 300);
    await page.getByRole("button", { name: "Exit fullscreen" }).click();
    await page.waitForFunction(() => document.fullscreenElement === null, undefined, { timeout: 5000 });
    check("fullscreen button exits fullscreen", true);

    // Seek on the progress bar.
    const box = await page.locator(".vp-progress").boundingBox();
    if (box) {
      await page.mouse.click(box.x + box.width * 0.7, box.y + box.height / 2);
    }
    const seekTime = await page.locator("video").evaluate((video) => video.currentTime);
    check("clicking the progress bar seeks", seekTime > 12, `t=${seekTime.toFixed(1)}s`);

    await shot(page, "05-embed-playing.png");
    await page.close();
  }

  // ----------------------------------------------------------- MP4 only
  console.log("\n[4/5] watch page /d/ocean-loop (MP4 only)");
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    watchPage(page, "watch-mp4");
    await page.goto(`${BASE}/d/ocean-loop`, { waitUntil: "domcontentloaded" });
    const frame = page.frameLocator("iframe.watch-embed");
    await waitVideoReady(frame);
    const qualitySelects = await frame.locator(".vp-select[aria-label='Quality']").count();
    check("MP4-only video hides the quality selector", qualitySelects === 0);
    await frame.locator(".vp-bigplay").click();
    await waitPlaying(frame);
    check("MP4-only video plays", true);
    await shot(page, "06-watch-mp4.png");
    await page.close();
  }

  // ---------------------------------------------------------------- admin
  console.log("\n[5/5] admin panel");
  {
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await adminCtx.newPage();
    watchPage(page, "admin");

    // Protected route redirects to login.
    await page.goto(`${BASE}/admin/videos`, { waitUntil: "networkidle" });
    await page.waitForURL("**/admin/login", { timeout: 10000 });
    check("admin routes redirect to /admin/login when signed out", true);
    check(
      "demo credentials are shown on the login page",
      (await page.locator("[data-testid='demo-credentials']").textContent())?.includes("admin@demotube.demo") ?? false,
    );
    await shot(page, "admin-01-login.png");

    // Wrong password is rejected.
    await page.fill("input[name=email]", "admin@demotube.demo");
    await page.fill("input[name=password]", "nope");
    await page.click("button[type=submit]");
    await page.locator(".adm-form-error").waitFor({ timeout: 5000 });
    check("wrong password is rejected with an error", true);

    // Correct login.
    await page.fill("input[name=password]", "demotube");
    await page.click("button[type=submit]");
    await page.waitForFunction(() => /\/admin(\/|$)/.test(location.pathname) && !location.pathname.endsWith("/login"), undefined, { timeout: 10000 });
    await page.goto(`${BASE}/admin`, { waitUntil: "networkidle" });
    await page.locator(".adm-stat-card").first().waitFor();
    check("dashboard shows stat cards", (await page.locator(".adm-stat-card").count()) === 4);
    check("dashboard renders a views chart", (await page.locator("svg.adm-chart").count()) >= 1);
    check("dashboard renders a traffic donut", (await page.locator("svg.adm-donut").count()) >= 1);
    check(
      "session persisted to localStorage",
      await page.evaluate(() => Boolean(localStorage.getItem("demotube.admin.session.v1"))),
    );
    await shot(page, "admin-02-dashboard.png");

    // ---- videos create
    await page.goto(`${BASE}/admin/videos`, { waitUntil: "networkidle" });
    await page.locator("[data-testid='videos-table']").waitFor();
    const initialRows = await page.locator("tbody tr").count();
    await shot(page, "admin-03-videos.png");
    await page.click("text=New video");
    await page.waitForURL("**/admin/videos/new", { timeout: 8000 });
    const title = `Verify Clip ${Date.now()}`;
    await page.fill("input[name=title]", title);
    await page.fill("textarea[name=description]", "Created by scripts/verify.mjs.");
    await page.fill("input[name=tags]", "demo, verify");
    await page.fill("input[name=authorName]", "Verify Bot");
    await page.fill("input[name=poster]", "/media/demo-2/poster.jpg");
    await page.fill("input[name=mp4]", "/media/demo-2/demo-2.mp4");
    await page.fill("input[name=duration]", "15");
    await page.click(".adm-radio:has-text('published')");
    await page.click("button:has-text('Create video')");
    await page.waitForURL("**/admin/videos", { timeout: 8000 });
    await page.locator("[data-testid='videos-table']").waitFor();
    check("creating a video adds a row", (await page.locator("tbody tr").count()) === initialRows + 1, title);

    // Public watch page reflects the new video.
    const createdId = await page.evaluate((needle) => {
      const raw = JSON.parse(localStorage.getItem("demotube.admin.state.v1"));
      return raw.videos.find((video) => video.title === needle)?.id ?? null;
    }, title);
    check("created video gets a slug id", Boolean(createdId), String(createdId));
    const publicPage = await adminCtx.newPage();
    await publicPage.setViewportSize({ width: 1440, height: 900 });
    watchPage(publicPage, "admin-public");
    await publicPage.goto(`${BASE}/d/${createdId}`, { waitUntil: "domcontentloaded" });
    await publicPage.locator(".watch-title").waitFor({ timeout: 8000 });
    check(
      "public watch page shows the created video",
      (await publicPage.locator(".watch-title").textContent()) === title,
    );
    await publicPage.close();

    // ---- videos edit
    await page.click(`tbody tr[data-video-id='${createdId}'] a[aria-label^='Edit']`);
    await page.waitForURL(`**/admin/videos/${createdId}`, { timeout: 8000 });
    const edited = `${title} (edited)`;
    await page.fill("input[name=title]", edited);
    await page.click("button:has-text('Save changes')");
    await page.locator(".adm-toast").waitFor({ timeout: 5000 });
    const persistedTitle = await page.evaluate((id) => {
      const raw = JSON.parse(localStorage.getItem("demotube.admin.state.v1"));
      return raw.videos.find((video) => video.id === id)?.title ?? null;
    }, createdId);
    check("editing a video persists to localStorage", persistedTitle === edited, String(persistedTitle));
    await shot(page, "admin-04-video-editor.png");

    // ---- videos search + bulk delete
    await page.goto(`${BASE}/admin/videos`, { waitUntil: "networkidle" });
    await page.fill("[data-testid='videos-search']", "Verify Clip");
    await page.waitForTimeout(250);
    check("video search filters the table", (await page.locator("tbody tr").count()) === 1);
    await page.locator("tbody tr input[type=checkbox]").first().check();
    await page.locator(".adm-bulkbar").waitFor();
    check("bulk selection bar appears", true);
    await page.click(".adm-bulkbar button:has-text('Delete')");
    await page.locator(".adm-modal").waitFor();
    await page.click(".adm-modal button:has-text('Delete')");
    await page.waitForTimeout(300);
    const deletedGone = await page.evaluate((id) => {
      const raw = JSON.parse(localStorage.getItem("demotube.admin.state.v1"));
      return !raw.videos.some((video) => video.id === id);
    }, createdId);
    check("deleting a video removes it from the store", deletedGone);
    await shot(page, "admin-05-videos-bulk.png");

    // ---- users
    await page.goto(`${BASE}/admin/users`, { waitUntil: "networkidle" });
    await page.locator("[data-testid='users-table']").waitFor();
    const userRows = await page.locator("tbody tr").count();
    await page.locator("tbody tr").first().locator("select").selectOption("viewer");
    await page.waitForTimeout(200);
    const roleChanged = await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("demotube.admin.state.v1"));
      return raw.users[0].role === "viewer";
    });
    check("changing a user role persists", roleChanged);
    await page.click("tbody tr:first-child button:has-text('Suspend')");
    await page.waitForTimeout(200);
    const suspended = await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("demotube.admin.state.v1"));
      return raw.users[0].status === "suspended";
    });
    check("suspending a user persists", suspended);
    await page.click("button:has-text('Add user')");
    await page.locator(".adm-modal").waitFor();
    await page.fill(".adm-modal input[name=name]", "Verify User");
    await page.fill(".adm-modal input[name=email]", "verify@demotube.demo");
    await page.click(".adm-modal button:has-text('Add user')");
    await page.waitForTimeout(300);
    check("adding a user increases the row count", (await page.locator("tbody tr").count()) === userRows + 1);
    await shot(page, "admin-06-users.png");

    // ---- comments
    await page.goto(`${BASE}/admin/comments`, { waitUntil: "networkidle" });
    await page.locator("[data-testid='comments-list']").waitFor();
    const pendingBefore = await page.locator("[data-comment-id]").count();
    await page.locator("[data-comment-id] button:has-text('Approve')").first().click();
    await page.waitForTimeout(250);
    check("approving a comment removes it from the pending queue", (await page.locator("[data-comment-id]").count()) === pendingBefore - 1);
    await page.click(".adm-filter:has-text('All')");
    await page.locator("[data-comment-id] button:has-text('Hide')").first().click();
    await page.waitForTimeout(200);
    const hidden = await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("demotube.admin.state.v1"));
      return raw.comments.some((comment) => comment.status === "hidden");
    });
    check("hiding a comment persists", hidden);
    await shot(page, "admin-07-comments.png");

    // ---- analytics
    await page.goto(`${BASE}/admin/analytics`, { waitUntil: "networkidle" });
    await page.locator("[data-testid='analytics-table']").waitFor();
    check("analytics table lists videos", (await page.locator("[data-testid='analytics-table'] tbody tr").count()) >= 3);
    await page.click(".adm-segmented .adm-seg:has-text('7d')");
    await page.waitForTimeout(200);
    check("analytics range filter switches", (await page.locator(".adm-seg.is-active").first().textContent()) === "7d");
    await shot(page, "admin-08-analytics.png");

    // ---- settings persistence
    await page.goto(`${BASE}/admin/settings`, { waitUntil: "networkidle" });
    await page.fill("input[name=siteName]", "VerifyTube");
    await page.click("button[role=switch][aria-label='Maintenance mode']");
    await page.click("[data-testid='settings-save']");
    await page.locator("[data-testid='settings-feedback']").waitFor({ timeout: 5000 });
    const settingsSaved = await page.evaluate(() => {
      const raw = JSON.parse(localStorage.getItem("demotube.admin.state.v1"));
      return raw.settings.siteName === "VerifyTube" && raw.settings.maintenance === true;
    });
    check("settings persist to localStorage", settingsSaved);
    await shot(page, "admin-09-settings.png");

    // Reload keeps the saved settings and session.
    await page.reload({ waitUntil: "networkidle" });
    check("session survives a reload", page.url().includes("/admin/settings"));
    check(
      "settings survive a reload",
      (await page.locator("input[name=siteName]").inputValue()) === "VerifyTube",
    );

    // Maintenance banner appears on the public site.
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.locator(".maintenance-banner").waitFor({ timeout: 5000 });
    check("maintenance mode shows a banner on the public site", true);
    check("landing still renders the catalog", (await page.locator(".video-card").count()) >= 3);
    await shot(page, "admin-10-public-maintenance.png");

    // ---- logout
    await page.goto(`${BASE}/admin`, { waitUntil: "networkidle" });
    await page.click("button[aria-label='Account menu']");
    await page.click(".adm-menu-item.is-danger");
    await page.waitForURL("**/admin/login", { timeout: 8000 });
    check("logout returns to the login page", true);

    // ---- responsive: mobile drawer
    const mobile = await adminCtx.newPage();
    await mobile.setViewportSize({ width: 390, height: 844 });
    watchPage(mobile, "admin-mobile");
    await mobile.goto(`${BASE}/admin/login`, { waitUntil: "networkidle" });
    await mobile.click("button:has-text('Fill credentials')");
    await mobile.click("button[type=submit]");
    await mobile.waitForURL("**/admin", { timeout: 8000 });
    await mobile.locator(".adm-stat-card").first().waitFor();
    check("mobile: dashboard renders at 390px", (await mobile.locator(".adm-stat-card").count()) === 4);
    await shot(mobile, "admin-11-mobile-dashboard.png");
    await mobile.click("button[aria-label='Open navigation']");
    await mobile.locator(".adm-drawer.is-open").waitFor({ timeout: 5000 });
    check("mobile: drawer navigation opens", true);
    await shot(mobile, "admin-12-mobile-drawer.png");
    await mobile.click(".adm-drawer a:has-text('Videos')");
    await mobile.waitForURL("**/admin/videos", { timeout: 8000 });
    await mobile.locator(".adm-table-wrap").waitFor();
    check("mobile: drawer navigation goes to videos", true);
    await mobile.close();

    await page.close();
    await adminCtx.close();
  }

} catch (error) {
  issues.push(`verification failed: ${error instanceof Error ? error.message : String(error)}`);
  console.error("\nFAILED:", error);
} finally {
  if (browser) await browser.close();
  server.kill("SIGTERM");
}

const report = {
  generatedAt: new Date().toISOString(),
  base: BASE,
  checks,
  issues,
  screenshots,
  passed: issues.length === 0 && checks.every((item) => item.ok),
};
writeFileSync(join(SHOTS, "verify-report.json"), `${JSON.stringify(report, null, 2)}\n`);

console.log("\n=== summary ===");
console.log(`checks: ${checks.filter((item) => item.ok).length}/${checks.length} passed`);
console.log(`console/page/request issues: ${issues.length}`);
for (const issue of issues) console.log(`  - ${issue}`);
console.log(`screenshots: ${screenshots.join(", ")}`);
process.exit(report.passed ? 0 : 1);
