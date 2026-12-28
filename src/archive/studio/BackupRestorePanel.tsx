import {
  useId,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { CheckIcon } from "../ArchiveIcons";
import {
  ArchiveApiError,
  downloadBackup,
  restoreBackup,
  type RestoreSummary,
} from "../archiveApi";
import { pushToast } from "../archiveStore";
import { ConfirmDialog } from "./StudioDialog";
import {
  formatBytes,
  formatDateTime,
  type FailureHandler,
} from "./studioUtils";

function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 4.5v10.5M7.5 10.5 12 15l4.5-4.5" />
      <path d="M4.5 16.5v2A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5v-2" />
    </svg>
  );
}
function RestoreIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 19.5V9M7.5 13.5 12 9l4.5 4.5" />
      <path d="M4.5 7.5v-2A1.5 1.5 0 0 1 6 4h12a1.5 1.5 0 0 1 1.5 1.5v2" />
    </svg>
  );
}

export interface ArchiveTotals {
  works: number;
  collections: number;
  photos: number;
  variants: number;
  originalBytes: number | null;
}

export default function BackupRestorePanel({
  totals,
  onFailure,
  onRestored,
  onShowWorks,
}: {
  totals: ArchiveTotals;
  onFailure: FailureHandler;
  onRestored: (summary: RestoreSummary) => Promise<void> | void;
  onShowWorks: () => void;
}) {
  const uid = useId();
  const fileInputId = `${uid}-backup-file`;
  const fileHelpId = `${uid}-backup-file-help`;
  const fileErrorId = `${uid}-backup-file-error`;
  const overviewHeadingId = `${uid}-overview-heading`;
  const backupHeadingId = `${uid}-backup-heading`;
  const restoreHeadingId = `${uid}-restore-heading`;
  const successHeadingId = `${uid}-success-heading`;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fileCheckRef = useRef(0);

  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [lastDownload, setLastDownload] = useState<{
    filename: string;
    bytes: number;
    at: number;
  } | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [progress, setProgress] = useState(0);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreSummary, setRestoreSummary] = useState<RestoreSummary | null>(null);
  const [restoredName, setRestoredName] = useState<string | null>(null);

  const busy = downloading || restoring;

  async function runDownload() {
    if (downloading || restoring) return;
    setDownloadError(null);
    setDownloading(true);
    try {
      const result = await downloadBackup();
      setLastDownload({ filename: result.filename, bytes: result.bytes, at: Date.now() });
      pushToast(
        "success",
        `Backup saved: ${result.filename} (${formatBytes(result.bytes)}).`,
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setDownloadError("Backup download cancelled.");
      } else {
        if (err instanceof ArchiveApiError && err.status === 401) {
          setDownloadError(
            "Your admin session expired. Sign in again, then download the backup.",
          );
        }
        onFailure(err, () => void runDownload(), setDownloadError);
      }
    } finally {
      setDownloading(false);
    }
  }

  function clearSelectedFile() {
    fileCheckRef.current += 1;
    setSelectedFile(null);
    setFileError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0] ?? null;
    const checkId = fileCheckRef.current + 1;
    fileCheckRef.current = checkId;
    setFileError(null);
    setRestoreError(null);
    setRestoreSummary(null);
    setRestoredName(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!/\.zip$/i.test(file.name)) {
      setSelectedFile(null);
      setFileError(
        "Choose a .zip backup archive, for example coswaifus-backup-20261227-155929Z.zip.",
      );
      input.value = "";
      return;
    }
    if (file.size === 0) {
      setSelectedFile(null);
      setFileError("That backup file is empty. Choose a non-empty .zip archive.");
      input.value = "";
      return;
    }
    let signature: Uint8Array;
    try {
      signature = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    } catch {
      if (checkId === fileCheckRef.current) {
        setSelectedFile(null);
        setFileError("Could not read that file. Choose the backup .zip again.");
        input.value = "";
      }
      return;
    }
    if (checkId !== fileCheckRef.current) return;
    const isZip =
      signature.length >= 4 &&
      signature[0] === 0x50 &&
      signature[1] === 0x4b &&
      ((signature[2] === 0x03 && signature[3] === 0x04) ||
        (signature[2] === 0x05 && signature[3] === 0x06) ||
        (signature[2] === 0x07 && signature[3] === 0x08));
    if (!isZip) {
      setSelectedFile(null);
      setFileError(
        "That file is not a valid ZIP archive. Choose an archive backup .zip.",
      );
      input.value = "";
      return;
    }
    setSelectedFile(file);
  }

  async function runRestore(file: File) {
    if (restoring || downloading) return;
    setFileError(null);
    setRestoreError(null);
    setRestoreSummary(null);
    setRestoredName(null);
    setProgress(0);
    setRestoring(true);
    try {
      const summary = await restoreBackup(file, {
        onProgress: (loaded, total) => {
          setProgress(total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0);
        },
      });
      setProgress(100);
      setRestoreSummary(summary);
      setRestoredName(file.name);
      clearSelectedFile();
      await onRestored(summary);
      pushToast(
        "success",
        `Restored ${summary.works} work${summary.works === 1 ? "" : "s"}, ${summary.collections} collection${
          summary.collections === 1 ? "" : "s"
        } and ${summary.photos} photo${summary.photos === 1 ? "" : "s"} from backup.`,
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setRestoreError("Restore cancelled.");
      } else {
        if (err instanceof ArchiveApiError && err.status === 401) {
          setRestoreError(
            "Your admin session expired. Sign in again, then restore this backup.",
          );
        }
        onFailure(err, () => void runRestore(file), setRestoreError);
      }
    } finally {
      setRestoring(false);
    }
  }

  const shownRestoreError = fileError ?? restoreError;

  return (
    <div className="us-backup" data-impeccable-ignore="nested-cards">
      <section className="us-panel" aria-labelledby={overviewHeadingId}>
        <div className="us-panel-head">
          <div>
            <h2 id={overviewHeadingId}>Archive safety</h2>
            <p className="us-panel-sub">
              Keep a portable copy of the catalog and media, or roll the whole server back
              from a ZIP backup.
            </p>
          </div>
        </div>
        <div className="us-backup-overview">
          <dl className="us-backup-facts">
            <div>
              <dt>Works</dt>
              <dd>{totals.works}</dd>
            </div>
            <div>
              <dt>Collections</dt>
              <dd>{totals.collections}</dd>
            </div>
            <div>
              <dt>Photos</dt>
              <dd>{totals.photos}</dd>
            </div>
            <div>
              <dt>Original files</dt>
              <dd>{totals.originalBytes === null ? "—" : formatBytes(totals.originalBytes)}</dd>
            </div>
            <div>
              <dt>Variants</dt>
              <dd>{totals.variants}</dd>
            </div>
          </dl>
          <p className="us-backup-session-note">
            Your admin session cookie travels with backup and restore requests. Downloads
            and restores require an active Studio sign-in.
          </p>
        </div>
      </section>

      <div className="us-backup-grid">
        <section className="us-panel" aria-labelledby={backupHeadingId}>
          <div className="us-panel-head">
            <div>
              <h2 id={backupHeadingId}>
                <span className="us-backup-icon" aria-hidden="true">
                  <DownloadIcon />
                </span>
                Download backup
              </h2>
              <p className="us-panel-sub">
                Streams GET /api/backup and saves a timestamped ZIP file.
              </p>
            </div>
          </div>
          <div className="us-backup-card-body">
            <p className="us-backup-copy">
              The archive is a single, self-contained ZIP you keep yourself. It includes:
            </p>
            <ul className="us-backup-list">
              <li>
                <CheckIcon />
                <span>
                  <strong>catalog.json</strong> — works, collections, photo order, covers and
                  metadata.
                </span>
              </li>
              <li>
                <CheckIcon />
                <span>
                  <strong>Original photos</strong> — every referenced original uploaded file.
                </span>
              </li>
              <li>
                <CheckIcon />
                <span>
                  <strong>WebP variants</strong> — the generated sm, md and lg files for each
                  photo.
                </span>
              </li>
            </ul>
            <p className="us-backup-note">
              Restoring later needs only this Studio or POST /api/restore. No external
              storage, account or third-party service is involved, and the ZIP stays usable
              on a fresh empty server.
            </p>
            {downloadError ? (
              <p className="us-form-error us-alert" role="alert">
                {downloadError}
              </p>
            ) : null}
            {lastDownload ? (
              <p className="us-backup-result" role="status">
                <CheckIcon />
                <span>
                  Saved {lastDownload.filename} · {formatBytes(lastDownload.bytes)}
                </span>
              </p>
            ) : null}
            <div className="us-backup-actions">
              <button
                type="button"
                className="u-btn u-btn-primary us-btn-sm"
                onClick={() => void runDownload()}
                disabled={busy}
                aria-busy={downloading}
              >
                {downloading ? (
                  <span className="us-spinner us-spinner-sm" aria-hidden="true" />
                ) : (
                  <DownloadIcon />
                )}
                {downloading ? "Preparing backup…" : "Download backup"}
              </button>
            </div>
          </div>
        </section>

        <section className="us-panel" aria-labelledby={restoreHeadingId}>
          <div className="us-panel-head">
            <div>
              <h2 id={restoreHeadingId}>
                <span className="us-backup-icon" aria-hidden="true">
                  <RestoreIcon />
                </span>
                Restore from backup
              </h2>
              <p className="us-panel-sub">
                Upload a ZIP to replace the current catalog and media.
              </p>
            </div>
          </div>
          <div className="us-backup-card-body">
            <p className="us-backup-copy">
              Pick a backup ZIP, review the warning, then restore. The server validates the
              archive before swapping anything, and replaces the whole archive on success.
            </p>
            <div className="us-field">
              <label htmlFor={fileInputId}>Backup archive (.zip)</label>
              <input
                ref={fileInputRef}
                id={fileInputId}
                className="us-file-input"
                type="file"
                accept=".zip,application/zip,application/x-zip-compressed"
                onChange={(event) => void handleFileChange(event)}
                disabled={restoring || downloading}
                aria-invalid={shownRestoreError ? true : undefined}
                aria-describedby={shownRestoreError ? `${fileHelpId} ${fileErrorId}` : fileHelpId}
              />
              <em id={fileHelpId} className="us-field-help">
                One .zip backup archive up to the server’s restore limit. Nothing is changed
                until you confirm.
              </em>
            </div>

            {selectedFile ? (
              <div className="us-selected-file" role="status">
                <span className="us-selected-file-info">
                  <span className="us-selected-file-name">{selectedFile.name}</span>
                  <span className="us-selected-file-size">
                    {formatBytes(selectedFile.size)}
                  </span>
                </span>
                <button
                  type="button"
                  className="us-mini-btn"
                  onClick={clearSelectedFile}
                  disabled={restoring}
                  aria-label={`Remove selected backup ${selectedFile.name}`}
                >
                  Remove
                </button>
              </div>
            ) : null}

            {restoring ? (
              <div className="us-restore-progress" aria-live="polite">
                <div className="us-restore-progress-head">
                  <span className="us-spinner us-spinner-sm" aria-hidden="true" />
                  <span>
                    {progress >= 100
                      ? "Validating archive and replacing catalog…"
                      : `Uploading backup… ${progress}%`}
                  </span>
                </div>
                <progress
                  className="us-progress us-progress-wide"
                  value={progress}
                  max={100}
                  role="progressbar"
                  aria-label={`Restore progress, ${progress}%`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={progress}
                  aria-valuetext={`${progress}%`}
                />
              </div>
            ) : null}

            {shownRestoreError ? (
              <p id={fileErrorId} className="us-form-error us-alert" role="alert">
                {shownRestoreError}
              </p>
            ) : null}

            <div className="us-backup-actions">
              <button
                type="button"
                className="u-btn us-btn-danger us-btn-sm"
                onClick={() => setConfirmOpen(true)}
                disabled={!selectedFile || busy}
                title={!selectedFile ? "Choose a .zip backup first" : undefined}
              >
                <RestoreIcon />
                Restore from backup
              </button>
              <button
                type="button"
                className="u-btn u-btn-ghost us-btn-sm"
                onClick={() => void runDownload()}
                disabled={busy}
                aria-busy={downloading}
              >
                <DownloadIcon />
                {downloading ? "Preparing…" : "Download current backup first"}
              </button>
            </div>
          </div>
        </section>
      </div>

      {restoreSummary ? (
        <section className="us-restore-success" aria-labelledby={successHeadingId}>
          <div className="us-restore-success-head">
            <span className="us-restore-success-icon" aria-hidden="true">
              <CheckIcon />
            </span>
            <div>
              <h3 id={successHeadingId}>Restore complete</h3>
              <p>
                {restoredName ? `${restoredName} · ` : ""}
                applied {formatDateTime(restoreSummary.restoredAt)}. The Studio and public
                catalog now show the restored archive.
              </p>
            </div>
          </div>
          <p className="u-visually-hidden" aria-live="polite">
            Restored {restoreSummary.works} works, {restoreSummary.collections} collections,{" "}
            {restoreSummary.photos} photos, {restoreSummary.media} original files and{" "}
            {restoreSummary.variants} variants.
          </p>
          <dl className="us-restore-stats">
            <div>
              <dt>Works</dt>
              <dd>{restoreSummary.works}</dd>
            </div>
            <div>
              <dt>Collections</dt>
              <dd>{restoreSummary.collections}</dd>
            </div>
            <div>
              <dt>Photos</dt>
              <dd>{restoreSummary.photos}</dd>
            </div>
            <div>
              <dt>Original files</dt>
              <dd>{restoreSummary.media}</dd>
            </div>
            <div>
              <dt>Variants restored</dt>
              <dd>{restoreSummary.variants}</dd>
            </div>
            <div>
              <dt>Variants regenerated</dt>
              <dd>{restoreSummary.generatedVariants}</dd>
            </div>
            <div>
              <dt>Backup size</dt>
              <dd>{formatBytes(restoreSummary.backupBytes)}</dd>
            </div>
            <div className="us-restore-stat-text">
              <dt>Restored at</dt>
              <dd>{formatDateTime(restoreSummary.restoredAt)}</dd>
            </div>
          </dl>
          <div className="us-restore-success-actions">
            <button
              type="button"
              className="u-btn u-btn-primary us-btn-sm"
              onClick={onShowWorks}
            >
              Open works
            </button>
            <button
              type="button"
              className="u-btn u-btn-ghost us-btn-sm"
              onClick={() => setRestoreSummary(null)}
            >
              Dismiss summary
            </button>
          </div>
        </section>
      ) : null}

      <ConfirmDialog
        open={confirmOpen}
        title="Restore from backup?"
        body={
          <>
            <p>
              <strong>This replaces the current catalog and media.</strong> Every existing
              work, collection, photo, original file and WebP variant on the server is
              swapped for the contents of this backup.
            </p>
            {selectedFile ? (
              <p className="us-modal-file">
                <span>{selectedFile.name}</span>
                <span>{formatBytes(selectedFile.size)}</span>
              </p>
            ) : null}
            <p>
              Download a backup of the current archive first if you might need it — this
              restore cannot be undone.
            </p>
          </>
        }
        confirmLabel="Replace archive"
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          const target = selectedFile;
          setConfirmOpen(false);
          if (target) void runRestore(target);
        }}
      />
    </div>
  );
}
