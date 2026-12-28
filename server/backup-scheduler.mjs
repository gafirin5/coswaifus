/*
 * Automatic scheduled backups for Coswaifus Archive.
 *
 * A snapshot is a ZIP built by the same builder as GET /api/backup
 * (catalog.json + referenced media/ originals and variants), written to
 * `<backupDir>/coswaifus-backup-<YYYYMMDD-HHMMSS>.zip` via temp file + rename
 * (legacy `umbra-backup-*.zip` files remain listed, restorable and pruned).
 * Only files referenced by the catalog are included, so the backup directory
 * itself is never archived recursively.
 *
 * Env (read once at startup; canonical COSWAIFUS_* names, legacy UMBRA_*):
 *   COSWAIFUS_BACKUP_ENABLED            "0"/"false"/"no"/"off" disables (default 1)
 *   COSWAIFUS_BACKUP_DIR                default <COSWAIFUS_STORAGE_DIR>/backups
 *   COSWAIFUS_BACKUP_INTERVAL_HOURS     default 24
 *   COSWAIFUS_BACKUP_INTERVAL_SECONDS   optional override (tests), wins over hours
 *   COSWAIFUS_BACKUP_KEEP               recent auto snapshots to keep (default 7)
 *   COSWAIFUS_BACKUP_ON_START           "0" to skip the startup snapshot (default 1)
 *   COSWAIFUS_BACKUP_DEDUPE             "0" to disable skip-if-unchanged (default 1)
 *
 * Errors are logged as `[coswaifus-backup] ...` and never crash the server.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  backupTimestamp,
  collectBackupFiles,
  writeBackupArchive,
} from "./backup.mjs";
import { createObjectStore, loadOffsiteObjectStoreConfig, normalizePrefix } from "./object-store.mjs";
import { readEnv } from "./env.mjs";

export const AUTO_BACKUP_FILE_RE = /^(?:coswaifus|umbra)-backup-\d{8}-\d{6}(?:-\d+)?\.zip$/;
const BACKUP_TMP_RE = /^\.(?:coswaifus|umbra)-backup-.*\.tmp$/;

export const OFFSITE_PREFIX_DEFAULT = "backups";
export const OFFSITE_KEEP_DEFAULT = 7;

const DEFAULT_INTERVAL_HOURS = 24;
const DEFAULT_KEEP = 7;

function parseBool(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const text = String(value).trim().toLowerCase();
  if (["0", "false", "no", "off"].includes(text)) return false;
  if (["1", "true", "yes", "on"].includes(text)) return true;
  return fallback;
}

function parsePositiveNumber(value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

function parseKeep(value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1) return null;
  return num;
}

/* Single promise chain so backups, uploads, deletes and restores never overlap. */
export function createSerialQueue() {
  let tail = Promise.resolve();
  return function runSerialized(task) {
    const run = tail.then(task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

export function resolveBackupConfig({ env = process.env, root, storageDir }) {
  const warnings = [];
  const enabled = parseBool(readEnv(env, "BACKUP_ENABLED"), true);

  const rawIntervalHours = readEnv(env, "BACKUP_INTERVAL_HOURS");
  let intervalHours = parsePositiveNumber(rawIntervalHours);
  if (intervalHours === null) {
    if (rawIntervalHours !== undefined) {
      warnings.push(
        `invalid COSWAIFUS_BACKUP_INTERVAL_HOURS='${rawIntervalHours}', using ${DEFAULT_INTERVAL_HOURS}`,
      );
    }
    intervalHours = DEFAULT_INTERVAL_HOURS;
  }

  let intervalSeconds = intervalHours * 3600;
  const secondsOverride = parsePositiveNumber(readEnv(env, "BACKUP_INTERVAL_SECONDS"));
  if (secondsOverride !== null) {
    intervalSeconds = Math.max(1, secondsOverride);
    intervalHours = intervalSeconds / 3600;
  }

  const rawKeep = readEnv(env, "BACKUP_KEEP");
  let keep = parseKeep(rawKeep);
  if (keep === null) {
    if (rawKeep !== undefined) {
      warnings.push(`invalid COSWAIFUS_BACKUP_KEEP='${rawKeep}', using ${DEFAULT_KEEP}`);
    }
    keep = DEFAULT_KEEP;
  }

  const rawDir = (readEnv(env, "BACKUP_DIR") || "").trim();
  const dir = rawDir ? path.resolve(root, rawDir) : path.join(storageDir, "backups");

  const onStart = parseBool(readEnv(env, "BACKUP_ON_START"), true);
  const dedupe = parseBool(readEnv(env, "BACKUP_DEDUPE"), true);

  return { enabled, dir, intervalHours, intervalSeconds, keep, onStart, dedupe, warnings };
}

export function resolveOffsiteBackupConfig({ env = process.env, keep = DEFAULT_KEEP } = {}) {
  const enabled = parseBool(readEnv(env, "BACKUP_OFFSITE"), false);
  const prefix = normalizePrefix(
    readEnv(env, "BACKUP_OFFSITE_PREFIX") || OFFSITE_PREFIX_DEFAULT,
    "COSWAIFUS_BACKUP_OFFSITE_PREFIX",
  );
  let offsiteKeep = parseKeep(readEnv(env, "BACKUP_OFFSITE_KEEP"));
  if (offsiteKeep === null) offsiteKeep = keep ?? OFFSITE_KEEP_DEFAULT;
  return {
    enabled,
    prefix,
    keep: offsiteKeep,
    config: loadOffsiteObjectStoreConfig(env),
  };
}

/** Single promise chain so backups, uploads, deletes and restores never overlap. */
export function createBackupScheduler({
  storage,
  storageDir,
  root = process.cwd(),
  env = process.env,
  serialize = createSerialQueue(),
  log = console,
  offsiteConfig = null,
  offsiteStore = null,
}) {
  const config = resolveBackupConfig({ env, root, storageDir });
  const logLine = (message) => log.log(`[coswaifus-backup] ${message}`);
  const logWarn = (message) => log.warn(`[coswaifus-backup] ${message}`);

  let timer = null;
  let stopped = false;
  let started = false;
  let lastFingerprint = null;
  let lastFile = null;
  let inFlight = Promise.resolve();

  const offsiteExplicit = parseBool(readEnv(env, "BACKUP_OFFSITE"), false);
  const resolvedOffsite = offsiteExplicit
    ? resolveOffsiteBackupConfig({ env, keep: config.keep })
    : { enabled: false, prefix: OFFSITE_PREFIX_DEFAULT, keep: OFFSITE_KEEP_DEFAULT, config: null };
  const offsiteEnabled = Boolean(resolvedOffsite.enabled);
  const offsiteKeep = resolvedOffsite.keep;
  const offsitePrefix = resolvedOffsite.prefix;
  let offsiteStoreResolved = offsiteStore;
  if (!offsiteConfig && resolvedOffsite.config) {
    try {
      offsiteStoreResolved = createObjectStore(resolvedOffsite.config);
    } catch (err) {
      logWarn(`offsite object store disabled: ${err && err.message ? err.message : err}`);
    }
  }
  let offsiteState = {
    enabled: offsiteEnabled,
    prefix: offsitePrefix,
    keep: offsiteKeep,
    lastUpload: null,
    remote: [],
  };

  async function listBackups() {
    let entries;
    try {
      entries = await fs.readdir(config.dir, { withFileTypes: true });
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return [];
      logWarn(`could not read backup directory: ${err && err.message ? err.message : err}`);
      return [];
    }
    const out = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!AUTO_BACKUP_FILE_RE.test(entry.name)) continue;
      try {
        const stat = await fs.stat(path.join(config.dir, entry.name));
        if (!stat.isFile()) continue;
        out.push({
          file: entry.name,
          bytes: stat.size,
          createdAt: new Date(stat.mtimeMs).toISOString(),
          mtimeMs: stat.mtimeMs,
        });
      } catch {
        /* file vanished between readdir and stat */
      }
    }
    out.sort((a, b) => b.mtimeMs - a.mtimeMs || b.file.localeCompare(a.file));
    return out.map(({ file, bytes, createdAt }) => ({ file, bytes, createdAt }));
  }

  async function cleanupStaleTemps() {
    let entries;
    try {
      entries = await fs.readdir(config.dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !BACKUP_TMP_RE.test(entry.name)) continue;
      await fs.unlink(path.join(config.dir, entry.name)).catch(() => undefined);
    }
  }

  async function pruneBackups() {
    const backups = await listBackups();
    if (backups.length <= config.keep) return [];
    const removed = [];
    for (const item of backups.slice(config.keep)) {
      try {
        await fs.unlink(path.join(config.dir, item.file));
        removed.push(item.file);
      } catch (err) {
        logWarn(`could not prune ${item.file}: ${err && err.message ? err.message : err}`);
      }
    }
    if (removed.length > 0) logLine(`pruned ${removed.length} old snapshot(s): ${removed.join(", ")}`);
    return removed;
  }

  function fingerprintOf(state, files, stats) {
    const hash = createHash("sha256");
    hash.update(JSON.stringify(state));
    for (const name of [...files.keys()].sort()) {
      const stat = stats.get(name);
      hash.update(`\0${name}\0${stat ? `${stat.size}:${stat.mtimeMs}:${stat.etag || ""}` : "missing"}`);
    }
    return hash.digest("hex");
  }

  async function uniqueDestination() {
    const stamp = backupTimestamp(new Date()).replace(/^(\d{8})T(\d{6})Z$/, "$1-$2");
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const suffix = attempt === 0 ? "" : `-${attempt + 1}`;
      const file = `coswaifus-backup-${stamp}${suffix}.zip`;
      try {
        await fs.access(path.join(config.dir, file));
      } catch {
        return file;
      }
    }
    throw new Error("Could not find a free backup filename");
  }

  function offsiteKey(file) {
    return offsitePrefix ? `${offsitePrefix}/${file}` : file;
  }

  async function listOffsiteObjects() {
    try {
      return await offsiteStoreResolved.list();
    } catch (err) {
      logWarn(`remote backup listing failed: ${err && err.message ? err.message : err}`);
      return [];
    }
  }

  async function collectRemoteSnapshots() {
    const objects = await listOffsiteObjects();
    return objects
      .filter((object) => AUTO_BACKUP_FILE_RE.test(object.key.split("/").pop()))
      .sort((a, b) => Date.parse(b.lastModified || 0) - Date.parse(a.lastModified || 0))
      .map((object) => ({
        file: object.key.split("/").pop(),
        bytes: object.size,
        createdAt: object.lastModified || "",
      }));
  }

  async function pruneOffsiteSnapshots() {
    if (offsiteStoreResolved === null) return;
    let kept;
    try {
      const all = await collectRemoteSnapshots();
      kept = all.slice(0, offsiteKeep);
      for (const stale of all.slice(offsiteKeep)) {
        try {
          await offsiteStoreResolved.delete(stale.file);
        } catch (err) {
          logWarn(`could not prune offsite backup ${stale.file}: ${err && err.message ? err.message : err}`);
        }
      }
    } catch (err) {
      logWarn(`could not prune offsite backups: ${err && err.message ? err.message : err}`);
      return;
    }
    offsiteState.remote = kept;
  }

  /**
   * Upload the freshly created snapshot ZIP to the offsite bucket. Failure never
   * fails the local snapshot.
   */
  async function scheduleOffsiteUpload(file) {
    if (!offsiteEnabled || !offsiteStoreResolved) return;
    const outPath = path.join(config.dir, file);
    let buffer;
    try {
      buffer = await fs.readFile(outPath);
    } catch (err) {
      offsiteState.lastUpload = {
        file,
        bytes: 0,
        at: new Date().toISOString(),
        ok: false,
        error: err && err.message ? err.message : "snapshot file unavailable",
      };
      return;
    }
    const at = new Date().toISOString();
    try {
      const sha256Hex = createHash("sha256").update(buffer).digest("hex");
      await offsiteStoreResolved.put(offsiteKey(file), buffer, {
        contentType: "application/zip",
        cacheControl: "no-store",
        metadata: { sha256: sha256Hex },
      });
      offsiteState.lastUpload = { file, bytes: buffer.length, at, ok: true };
      offsiteState.remote = await collectRemoteSnapshots();
      await pruneOffsiteSnapshots();
    } catch (err) {
      const error = err && err.code ? `${err.code}` : err && err.message ? err.message : "upload failed";
      offsiteState.lastUpload = { file, bytes: buffer.length, at, ok: false, error };
      logWarn(`offsite upload failed for ${file}: ${error}`);
    }
  }

  /*
   * Create one snapshot. `reason` is only for logs; `force` bypasses the
   * unchanged-content skip. Runs inside the shared serial queue.
   */
  function createSnapshot({ reason = "manual", force = false } = {}) {
    const run = serialize(async () => {
      try {
        await fs.mkdir(config.dir, { recursive: true });
      } catch (err) {
        throw new Error(`backup directory unavailable: ${err && err.message ? err.message : err}`);
      }

      // Best effort, same as GET /api/backup: include variants for older photos.
      await storage.ensureVariants().catch(() => undefined);
      const state = await storage.getState();
      const { files } = await collectBackupFiles({
        state,
        storage,
        onWarn: (message) => logWarn(message),
      });

      const stats = new Map();
      for (const [name, source] of files) {
        if (source && typeof source === "object") {
          stats.set(name, { size: Number(source.size) || 0, mtimeMs: 0, etag: source.etag || "" });
          continue;
        }
        try {
          const stat = await fs.stat(source);
          stats.set(name, { size: stat.size, mtimeMs: stat.mtimeMs });
        } catch {
          /* file removed after collection; collector warned already */
        }
      }
      const fingerprint = fingerprintOf(state, files, stats);

      if (!force && config.dedupe && fingerprint === lastFingerprint && lastFile) {
        let stillThere = false;
        try {
          const stat = await fs.stat(path.join(config.dir, lastFile));
          stillThere = stat.isFile();
        } catch {
          stillThere = false;
        }
        if (stillThere) {
          logLine(`unchanged since ${lastFile}; skipping ${reason} snapshot`);
          return { skipped: true, backup: null, backups: await listBackups() };
        }
      }

      const file = await uniqueDestination();
      const outPath = path.join(config.dir, file);
      const { bytes } = await writeBackupArchive({
        outPath,
        state,
        files,
        storage,
        tmpPath: path.join(config.dir, `.${file}.${process.pid}.tmp`),
      });
      lastFingerprint = fingerprint;
      lastFile = file;
      logLine(`created ${file} (${bytes} bytes, ${files.size} media files, ${reason})`);
      await scheduleOffsiteUpload(file);
      await pruneOffsiteSnapshots();
      await pruneBackups();
      return {
        skipped: false,
        backup: {
          file,
          bytes,
          createdAt: new Date().toISOString(),
        },
        backups: await listBackups(),
      };
    });
    inFlight = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function scheduleNext() {
    if (stopped || !config.enabled) return;
    timer = setTimeout(() => {
      timer = null;
      if (stopped) return;
      inFlight = createSnapshot({ reason: "scheduled" })
        .catch((err) => {
          logWarn(`scheduled snapshot failed: ${err && err.message ? err.message : err}`);
        })
        .finally(() => {
          scheduleNext();
        });
    }, Math.max(1000, Math.round(config.intervalSeconds * 1000)));
  }

  function start() {
    if (started) return;
    started = true;
    stopped = false;
    for (const warning of config.warnings) logWarn(warning);
    if (!config.enabled) {
      logLine("automatic backups disabled (COSWAIFUS_BACKUP_ENABLED)");
      return;
    }
    const every =
      config.intervalSeconds < 120
        ? `${config.intervalSeconds}s`
        : `${Number(config.intervalHours.toFixed(2))}h`;
    logLine(`automatic backups enabled: every ${every}, keep ${config.keep}, dir ${config.dir}`);
    void cleanupStaleTemps();
    scheduleNext();
    if (config.onStart) {
      inFlight = createSnapshot({ reason: "startup" })
        .catch((err) => {
          logWarn(`startup snapshot failed: ${err && err.message ? err.message : err}`);
        })
        .finally(() => undefined);
    }
  }

  /* Stop scheduling and wait for any in-flight snapshot to finish. */
  async function stop() {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    await inFlight.catch(() => undefined);
  }

  function status() {
    return {
      intervalHours: config.intervalHours,
      intervalSeconds: config.intervalSeconds,
      keep: config.keep,
      enabled: config.enabled,
      dir: config.dir,
    };
  }

  function offsiteStatus() {
    return {
      enabled: offsiteState.enabled,
      prefix: offsiteState.prefix,
      keep: offsiteState.keep,
      lastUpload: offsiteState.lastUpload,
      remote: offsiteState.remote.length ? offsiteState.remote : undefined,
    };
  }

  return {
    config,
    start,
    stop,
    status,
    listBackups,
    createSnapshot,
    offsiteStatus,
    serialize,
    inFlight: () => inFlight,
  };
}
