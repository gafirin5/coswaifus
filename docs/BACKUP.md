# Automatic backups and retention

Coswaifus Archive writes its own ZIP snapshots of the catalog and media on a
schedule. They use the same archive format as `GET /api/backup` and can be
restored with `POST /api/restore` (or the Studio restore upload).

## What is in a snapshot

- `catalog.json` — the persisted catalog (works, collections, photo metadata).
- `media/<name>` — every original image referenced by the catalog, plus its
  generated `-sm.webp` / `-md.webp` / `-lg.webp` variants.

Only files referenced by the catalog are archived, so the backups directory is
never picked up recursively. Missing media files are skipped with a warning
(and listed in the server log) rather than failing the snapshot. Empty storage
produces a valid snapshot containing just `catalog.json`.

## Where files live

Default directory: `<COSWAIFUS_STORAGE_DIR>/backups/` (normally `storage/backups/`).
The whole `storage/` tree is gitignored, so snapshots are never committed.
Files are named:

```
coswaifus-backup-<YYYYMMDD-HHMMSS>.zip      (UTC timestamp, e.g. coswaifus-backup-20261227-161500.zip)
coswaifus-backup-<YYYYMMDD-HHMMSS>-2.zip    (suffix only when a snapshot already exists for that second)
```

Legacy `umbra-backup-<YYYYMMDD-HHMMSS>[-N].zip` snapshots remain accepted by
listing, download, restore, cleanup and offsite retention alongside new
`coswaifus-backup-*.zip` files.

Each archive is streamed to a hidden temp file in the same directory and then
atomically renamed, so a crash mid-write never leaves a half-written
`.zip`. Stale temp files are removed on startup.

## Behavior

- **On startup**: one snapshot is created (unless `COSWAIFUS_BACKUP_ON_START=0`),
  then one every interval.
- **Interval**: `COSWAIFUS_BACKUP_INTERVAL_HOURS` (default `24`). For tests,
  `COSWAIFUS_BACKUP_INTERVAL_SECONDS` overrides it (values below 1 s are clamped
  to 1 s).
- **Unchanged skip**: if neither the catalog nor any referenced media file
  changed since the last snapshot (and that file still exists), the scheduled
  run logs `unchanged ...; skipping scheduled snapshot` and creates nothing.
  Manual `POST /api/backups` always creates a snapshot. Disable the skip with
  `COSWAIFUS_BACKUP_DEDUPE=0`.
- **Retention**: after each new snapshot the oldest auto snapshots beyond
  `COSWAIFUS_BACKUP_KEEP` (default `7`) are deleted. Only files matching
  `(coswaifus|umbra)-backup-<YYYYMMDD-HHMMSS>[-N].zip` are considered, so unrelated files
  in the directory are never touched. Manual downloads made from the browser
  are client-side and unaffected.
- **Serialization**: backups share one queue with photo uploads, photo/work
  deletes and restores, so a snapshot never reads half-written media or a
  catalog mid-swap. `GET /api/backup` also runs on this queue.
- **Failures**: a bad backup directory, permission error or write failure is
  logged as `[coswaifus-backup] ...` and the server keeps running; the next tick
  retries.
- **Shutdown**: `SIGINT`/`SIGTERM` clears the timer and waits for an
  in-flight snapshot to finish (bounded by a force-exit timeout).

Logs are concise single lines prefixed with `[coswaifus-backup]`, e.g.
`[coswaifus-backup] created coswaifus-backup-20261227-161500.zip (128934 bytes, 4 media files, scheduled)`.

## Environment variables

Canonical names use `COSWAIFUS_BACKUP_*`; legacy `UMBRA_BACKUP_*` names remain
accepted as fallbacks when the canonical variable is unset, and `COSWAIFUS_*`
wins when both are set.

| Variable | Default | Meaning |
| --- | --- | --- |
| `COSWAIFUS_BACKUP_ENABLED` | `1` | `0` / `false` / `off` disables the scheduler and startup snapshot. API endpoints still work. |
| `COSWAIFUS_BACKUP_DIR` | `<COSWAIFUS_STORAGE_DIR>/backups` | Snapshot directory. Relative paths resolve from the repo root. |
| `COSWAIFUS_BACKUP_INTERVAL_HOURS` | `24` | Hours between scheduled snapshots. |
| `COSWAIFUS_BACKUP_INTERVAL_SECONDS` | unset | Optional override of the interval in seconds (wins over hours). |
| `COSWAIFUS_BACKUP_KEEP` | `7` | Number of most recent auto snapshots kept. |
| `COSWAIFUS_BACKUP_ON_START` | `1` | `0` skips the snapshot taken at server start. |
| `COSWAIFUS_BACKUP_DEDUPE` | `1` | `0` disables the "skip unchanged" optimization. |
| `COSWAIFUS_BACKUP_OFFSITE` | unset | Opt-in: any value other than `0`/`false`/`no`/`off` enables uploading each snapshot ZIP to the offsite store (default OFF). |
| `COSWAIFUS_BACKUP_OFFSITE_PREFIX` | `backups/` | Object-store key prefix prepended to snapshot filenames. |
| `COSWAIFUS_BACKUP_OFFSITE_KEEP` | `COSWAIFUS_BACKUP_KEEP` (default `7`) | Number of most recent matching remote snapshots kept, independent from local retention. |
| `COSWAIFUS_BACKUP_OFFSITE_DRIVER` | unset | Optional r2/s3 namespace selector for the offsite destination; if unset existing `R2_*`/`S3_*` credentials may be reused automatically. |
| `COSWAIFUS_BACKUP_R2_CONFIG` | unset | Optional offsite credentials JSON file, gitignored as `<storage>/backup-r2.json`. |

Invalid numbers fall back to the default with a warning at startup.

Example:

```sh
COSWAIFUS_BACKUP_DIR=/var/backups/coswaifus \
COSWAIFUS_BACKUP_INTERVAL_HOURS=12 \
COSWAIFUS_BACKUP_KEEP=14 \
npm start
```

## API

All three endpoints require admin authentication. API clients send
`Authorization: Bearer <admin-password-or-legacy-token>` or
`X-Admin-Token: <token>`; the Studio uses its signed `coswaifus_admin` session
cookie plus `x-coswaifus-csrf` (legacy `umbra_admin` cookie and `x-umbra-csrf`
header are accepted for compatibility). Unauthenticated requests return
`401 unauthorized`.

### `GET /api/backups`

Lists auto snapshots, newest first. Never 404s when the directory is missing.

```json
{
  "backups": [
    { "file": "coswaifus-backup-20261227-161500.zip", "bytes": 128934, "createdAt": "2026-12-27T16:15:00.000Z" }
  ],
  "intervalHours": 24,
  "keep": 7,
  "enabled": true
}
```

`intervalHours` is derived from `COSWAIFUS_BACKUP_INTERVAL_SECONDS` when that
override is set (e.g. `2` seconds → `0.000555...`).

### `POST /api/backups`

Creates a snapshot immediately (ignores the unchanged skip). Returns `201`:

```json
{
  "backup": { "file": "coswaifus-backup-20261227-161502.zip", "bytes": 128934, "createdAt": "..." },
  "backups": [ ... ]
}
```

Returns `500 backup_failed` if the directory cannot be written.

### `GET /api/backups/:file`

Downloads one snapshot as `application/zip`. `:file` must match
`coswaifus-backup-<YYYYMMDD-HHMMSS>[-N].zip` exactly and resolve inside the backup
directory; anything else returns `404 backup_not_found`.

```sh
curl -fOJ -H "Authorization: Bearer $COSWAIFUS_ADMIN_PASSWORD" \
  http://localhost:5173/api/backups/coswaifus-backup-20261227-161500.zip
```

## Restoring

1. Get the archive: download it from the server filesystem
   (`<storage>/backups/coswaifus-backup-....zip`) or via
   `GET /api/backups/:file`.
2. Restore it:
   - **Studio**: Backup & restore → upload the `.zip` (calls `POST /api/restore`).
   - **curl**:

     ```sh
     curl -f -H "Authorization: Bearer $COSWAIFUS_ADMIN_PASSWORD" \
       -F 'backup=@coswaifus-backup-20261227-161500.zip' \
       http://localhost:5173/api/restore
     ```

   - **Offline**: stop the server, replace `storage/catalog.json` and
     `storage/media/` with the `catalog.json` and `media/*` from the archive,
     start the server again.

The restore validates the archive (zip-slip safe, catalog schema, referenced
media present), stages it, swaps storage with rollback and regenerates any
missing variants. Take a fresh snapshot (or `POST /api/backups`) before a
restore if you want to keep the current state.

## Offsite copy

Snapshots live on the same disk as the data, so they protect against bad
edits/restores, not disk or machine loss. Copy them offsite regularly, e.g.:

- **Cloudflare R2 / AWS S3**: sync the backups directory with `rclone`
  (`rclone sync storage/backups remote:coswaifus-backups --include "coswaifus-backup-*.zip" --include "umbra-backup-*.zip"`)
  from cron, or use `aws s3 sync` / `mc mirror`. Use versioning or object-lock
  on the bucket so a compromised host cannot wipe history.
- Any other offsite target (another server, NAS) works the same way with
  `rsync`.

## Offsite backup (R2/S3 copy)

When `COSWAIFUS_BACKUP_OFFSITE=1` (explicit opt-in; default OFF so nothing is copied until you opt in) and an offsite object store is configured (env vars `COSWAIFUS_R2_BACKUP_*`/`COSWAIFUS_S3_BACKUP_*` (or legacy `UMBRA_*`/`R2_BACKUP_*`/`S3_BACKUP_*`) or an offsite `backup-r2.json`, or reuse of the R2/S3 credentials already configured via `loadObjectStoreConfig`), each successful auto or manual snapshot (`POST /api/backups` also triggers it) is uploaded to the bucket at key `<COSWAIFUS_BACKUP_OFFSITE_PREFIX><filename>` — default is `backups/<filename>`. Uploads use `contentType: application/zip`, `Cache-Control: no-store`, and carry `x-amz-meta-sha256` (or `metadata.sha256`) containing the archive checksum. Remote objects are kept newest-first under `COSWAIFUS_BACKUP_OFFSITE_KEEP` (default `COSWAIFUS_BACKUP_KEEP`, 7) and pruned automatically after a snapshot finishes — only files matching the snapshot filename regex `(coswaifus|umbra)-backup-<YYYYMMDD-HHMMSS>[-N].zip` under the prefix are considered; unrelated bucket objects are never touched. A failed upload is logged as `[coswaifus-backup] offsite upload failed for <file>` with the local backup preserved and no server failure.

The API reports the offsite state in `GET /api/backups`:

```json
{
  "backups": [...],
  "intervalHours": 24,
  "keep": 7,
  "enabled": true,
  "offsite": {
    "enabled": true,
    "prefix": "backups",
    "keep": 7,
    "lastUpload": { "file": "coswaifus-backup-20261228-000000.zip", "bytes": 123456, "at": "...", "ok": true },
    "remote": [{ "file": "coswaifus-backup-20261227-161500.zip", "bytes": 128934, "createdAt": "..." }]
  }
}
```

If offsite is enabled but no offsite store credentials exist, the local backups continue normally and a warning is logged (never crashes).

### Downloading a backup from the bucket

A new admin-only endpoint `GET /api/backups/offsite/:file` mirrors the filesystem endpoint; `:file` must match `coswaifus-backup-<YYYYMMDD-HHMMSS>[-N].zip` and the key resolves under the configured offsite prefix with strict traversal protection — use it to fetch a remote snapshot locally and restore it with `POST /api/restore` (existing restore validation applies unchanged). Keys are never served outside their snapshot naming guard, and secrets are never logged or returned.

Note that snapshots contain the full catalog and images; keep the bucket
private and encrypt at rest.
