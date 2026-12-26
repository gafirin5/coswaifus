import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Link } from "react-router-dom";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ImageIcon,
  LockIcon,
  ShieldIcon,
  TagIcon,
  UmbraMark,
} from "./ArchiveIcons";
import {
  ArchiveApiError,
  createCollection,
  createWork,
  deleteCollection,
  deletePhoto,
  deleteWork,
  getAdminToken,
  reorderPhotos,
  setAdminToken,
  setCover,
  updateCollection,
  updateWork,
  uploadPhotos,
} from "./archiveApi";
import {
  TierBadge,
  formatCount,
  photoImageUrl,
  workCoverUrl,
} from "./ArchiveBits";
import {
  TIER_LABEL,
  type ArchiveCollection,
  type ArchivePhoto,
  type ArchiveWork,
  type Tier,
} from "./archiveData";
import { pushToast, refreshCatalog, useCatalog } from "./archiveStore";
import "../styles/archive-studio.css";

const TIERS: Tier[] = ["innocent", "lewd", "sinful"];
const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);
const ALLOWED_EXT = /\.(jpe?g|png|webp|gif|avif)$/i;
const MAX_UPLOAD_FILES = 40;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

/* ------------------------------------------------------------------ */
/* Small authored icons (same stroke language as ArchiveIcons)         */
/* ------------------------------------------------------------------ */

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 12.2h9.4L17.5 7M10 11v4.5M14 11v4.5" />
    </svg>
  );
}
function UpIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 19V5M6.5 10.5 12 5l5.5 5.5" />
    </svg>
  );
}
function DownIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 5v14M6.5 13.5 12 19l5.5-5.5" />
    </svg>
  );
}
function CopyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="8.5" y="8.5" width="11" height="11" rx="1.5" />
      <path d="M15.5 8.5v-2a1.5 1.5 0 0 0-1.5-1.5H6a1.5 1.5 0 0 0-1.5 1.5V13A1.5 1.5 0 0 0 6 14.5h2" />
    </svg>
  );
}
function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
      <path d="M19.5 4.5V9H15" />
    </svg>
  );
}
function UploadIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 16V5M7.5 9.5 12 5l4.5 4.5" />
      <path d="M4.5 15.5v2.2A1.3 1.3 0 0 0 5.8 19h12.4a1.3 1.3 0 0 0 1.3-1.3v-2.2" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function errorMessage(err: unknown): string {
  if (err instanceof ArchiveApiError) {
    if (err.status === 0) return "Could not reach the archive server. Check that the backend is running.";
    if (err.status === 413) return err.message || "That file is too large for the server.";
    if (err.status === 415) return err.message || "That file type is not supported.";
    return err.message || `Request failed (${err.status}).`;
  }
  if (err instanceof DOMException && err.name === "AbortError") return "The request was cancelled.";
  return "Something went wrong. Please try again.";
}

function parseTagsInput(value: string): string[] {
  const out: string[] = [];
  for (const raw of value.split(/[,\n]/)) {
    const tag = raw.trim().replace(/^#+/, "").toLowerCase();
    if (!tag || out.includes(tag)) continue;
    out.push(tag);
  }
  return out;
}

function slugifyTitle(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

function formatDate(timestamp: number | undefined): string {
  if (!timestamp || !Number.isFinite(timestamp)) return "—";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function validateUploadFiles(files: File[]): string | null {
  if (files.length === 0) return "Choose at least one image to upload.";
  if (files.length > MAX_UPLOAD_FILES) {
    return `Choose at most ${MAX_UPLOAD_FILES} files in one upload.`;
  }
  for (const file of files) {
    const type = (file.type || "").toLowerCase();
    const typeOk = type ? ALLOWED_MIME.has(type) : ALLOWED_EXT.test(file.name);
    if (!typeOk) {
      return `“${file.name}” is not a supported image. Use JPEG, PNG, WebP, GIF or AVIF.`;
    }
    if (file.size > MAX_FILE_BYTES) {
      return `“${file.name}” is larger than the 25 MB per-file limit.`;
    }
  }
  return null;
}

function publicWorkPath(id: string): string {
  return `/collection/${encodeURIComponent(id)}`;
}

function publicCollectionPath(slug: string): string {
  return `/collection/${encodeURIComponent(slug)}`;
}

type FailureHandler = (
  err: unknown,
  retry?: () => void,
  onError?: (message: string) => void,
) => string | null;

interface ConfirmOptions {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
}

/* ------------------------------------------------------------------ */
/* Modal focus behavior                                                */
/* ------------------------------------------------------------------ */

function useModalFocus(
  open: boolean,
  onClose: () => void,
  dialogRef: RefObject<HTMLDivElement | null>,
  initialFocusRef?: RefObject<HTMLElement | null>,
) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const timer = window.setTimeout(() => {
      const target =
        initialFocusRef?.current ??
        dialogRef.current?.querySelector<HTMLElement>(
          "input, textarea, select, button:not([disabled]), a[href]",
        );
      target?.focus();
    }, 0);

    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
          ),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (!dialogRef.current.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener("keydown", handleKey);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKey);
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [open, dialogRef, initialFocusRef]);
}

/* ------------------------------------------------------------------ */
/* Confirm dialog                                                      */
/* ------------------------------------------------------------------ */

function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const bodyId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useModalFocus(open, onCancel, dialogRef, cancelRef);
  if (!open) return null;

  return (
    <div
      className="us-modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="us-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
      >
        <h2 id={titleId} className="us-modal-title">
          {title}
        </h2>
        <div id={bodyId} className="us-modal-body">
          {body}
        </div>
        <div className="us-modal-actions">
          <button
            ref={cancelRef}
            type="button"
            className="u-btn u-btn-ghost us-btn-sm"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="u-btn us-btn-danger us-btn-sm"
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Token dialog                                                        */
/* ------------------------------------------------------------------ */

function TokenDialog({
  open,
  error,
  onClose,
  onSaved,
  onForget,
}: {
  open: boolean;
  error: string | null;
  onClose: () => void;
  onSaved: (token: string) => void;
  onForget: () => void;
}) {
  const titleId = useId();
  const helpId = useId();
  const errorId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [exists, setExists] = useState(false);

  useEffect(() => {
    if (open) {
      setValue("");
      setLocalError(null);
      setExists(Boolean(getAdminToken()));
    }
  }, [open]);

  useModalFocus(open, onClose, dialogRef, inputRef);
  if (!open) return null;

  const shownError = localError || error;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) {
      setLocalError("Enter the admin token.");
      inputRef.current?.focus();
      return;
    }
    setLocalError(null);
    onSaved(trimmed);
  }

  return (
    <div
      className="us-modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="us-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={helpId}
      >
        <div className="us-modal-head">
          <span className="us-modal-icon" aria-hidden="true">
            <LockIcon />
          </span>
          <div>
            <h2 id={titleId} className="us-modal-title">
              Admin token required
            </h2>
            <p id={helpId} className="us-modal-body">
              This server has an admin token configured. Enter it to make changes. The token is
              kept in this tab’s session storage only and is sent as an Authorization header.
            </p>
          </div>
        </div>
        <form className="us-token-form" onSubmit={handleSubmit} noValidate>
          <div className="us-field">
            <label htmlFor="us-token-input">Admin token</label>
            <input
              ref={inputRef}
              id="us-token-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              aria-invalid={shownError ? true : undefined}
              aria-describedby={shownError ? errorId : helpId}
              placeholder="Paste the token from UMBRA_ADMIN_TOKEN"
            />
          </div>
          {shownError ? (
            <p id={errorId} className="us-form-error" role="alert">
              {shownError}
            </p>
          ) : null}
          <div className="us-modal-actions">
            {exists ? (
              <button
                type="button"
                className="u-btn u-btn-ghost us-btn-sm"
                onClick={onForget}
              >
                Forget token
              </button>
            ) : null}
            <button type="button" className="u-btn u-btn-ghost us-btn-sm" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="u-btn u-btn-primary us-btn-sm">
              Unlock studio
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Work form (create + edit)                                           */
/* ------------------------------------------------------------------ */

interface WorkFormValues {
  title: string;
  creator: string;
  tier: Tier;
  description: string;
  tags: string[];
  collectionSlug: string | null;
  views?: number;
}

function WorkForm({
  mode,
  initial,
  collections,
  onSubmit,
  onCancel,
  onDelete,
}: {
  mode: "create" | "edit";
  initial?: ArchiveWork;
  collections: ArchiveCollection[];
  onSubmit: (values: WorkFormValues) => Promise<string | null>;
  onCancel?: () => void;
  onDelete?: () => void;
}) {
  const uid = useId();
  const [title, setTitle] = useState(initial?.title ?? "");
  const [creator, setCreator] = useState(initial?.creator ?? "");
  const [tier, setTier] = useState<Tier>(initial?.tier ?? "innocent");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [tagsInput, setTagsInput] = useState((initial?.tags ?? []).join(", "));
  const [collectionSlug, setCollectionSlug] = useState(
    initial?.collectionSlug && collections.some((c) => c.slug === initial.collectionSlug)
      ? initial.collectionSlug
      : "",
  );
  const [viewsInput, setViewsInput] = useState(String(initial?.views ?? 0));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ title?: string; creator?: string; views?: string }>({});
  const titleRef = useRef<HTMLInputElement>(null);
  const creatorRef = useRef<HTMLInputElement>(null);
  const viewsRef = useRef<HTMLInputElement>(null);

  const tagsPreview = useMemo(() => parseTagsInput(tagsInput), [tagsInput]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const nextErrors: { title?: string; creator?: string; views?: string } = {};
    if (!title.trim()) nextErrors.title = "Enter a title.";
    else if (title.trim().length > 160) nextErrors.title = "Use 160 characters or fewer.";
    if (!creator.trim()) nextErrors.creator = "Enter a creator name.";
    else if (creator.trim().length > 100) nextErrors.creator = "Use 100 characters or fewer.";
    let views: number | undefined;
    if (mode === "edit") {
      const rawViews = viewsInput.trim();
      const parsed = Number(rawViews);
      if (rawViews === "" || !Number.isInteger(parsed) || parsed < 0 || parsed > 1_000_000_000) {
        nextErrors.views = "Views must be a whole number between 0 and 1,000,000,000.";
      } else {
        views = parsed;
      }
    }
    if (description.length > 5000) {
      setError("Description must be 5,000 characters or fewer.");
    }
    setFieldErrors(nextErrors);
    if (nextErrors.title) {
      titleRef.current?.focus();
      return;
    }
    if (nextErrors.creator) {
      creatorRef.current?.focus();
      return;
    }
    if (nextErrors.views) {
      viewsRef.current?.focus();
      return;
    }
    if (description.length > 5000) return;

    setBusy(true);
    setError(null);
    try {
      const message = await onSubmit({
        title: title.trim(),
        creator: creator.trim(),
        tier,
        description,
        tags: parseTagsInput(tagsInput),
        collectionSlug: collectionSlug || null,
        views,
      });
      if (message) setError(message);
    } finally {
      setBusy(false);
    }
  }

  const titleFieldId = `${uid}-title`;
  const creatorFieldId = `${uid}-creator`;
  const tierFieldId = `${uid}-tier`;
  const descFieldId = `${uid}-description`;
  const tagsFieldId = `${uid}-tags`;
  const collectionFieldId = `${uid}-collection`;
  const viewsFieldId = `${uid}-views`;

  return (
    <section className="us-panel" aria-labelledby={`${uid}-heading`}>
      <div className="us-panel-head">
        <div>
          <h2 id={`${uid}-heading`}>
            {mode === "create" ? "New work" : "Edit work"}
          </h2>
          <p className="us-panel-sub">
            {mode === "create"
              ? "Add the details first, then upload photos from the work’s photo manager."
              : `Work ID: ${initial?.id}`}
          </p>
        </div>
        {mode === "edit" && initial ? (
          <Link
            to={publicWorkPath(initial.id)}
            target="_blank"
            rel="noreferrer"
            className="u-btn u-btn-ghost us-btn-sm"
          >
            <ArrowUpRightIcon />
            Public page
          </Link>
        ) : null}
      </div>

      <form className="us-form" onSubmit={handleSubmit} noValidate>
        <div className="us-form-grid">
          <div className="us-field">
            <label htmlFor={titleFieldId}>Title</label>
            <input
              ref={titleRef}
              id={titleFieldId}
              type="text"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={160}
              required
              autoComplete="off"
              placeholder="e.g. Midnight Reverie"
              disabled={busy}
              aria-invalid={fieldErrors.title ? true : undefined}
              aria-describedby={fieldErrors.title ? `${titleFieldId}-err` : undefined}
            />
            {fieldErrors.title ? (
              <em id={`${titleFieldId}-err`} className="us-field-error">
                {fieldErrors.title}
              </em>
            ) : null}
          </div>

          <div className="us-field">
            <label htmlFor={creatorFieldId}>Creator</label>
            <input
              ref={creatorRef}
              id={creatorFieldId}
              type="text"
              value={creator}
              onChange={(event) => setCreator(event.target.value)}
              maxLength={100}
              required
              autoComplete="off"
              placeholder="e.g. Nyx"
              disabled={busy}
              aria-invalid={fieldErrors.creator ? true : undefined}
              aria-describedby={fieldErrors.creator ? `${creatorFieldId}-err` : undefined}
            />
            {fieldErrors.creator ? (
              <em id={`${creatorFieldId}-err`} className="us-field-error">
                {fieldErrors.creator}
              </em>
            ) : null}
          </div>

          <div className="us-field">
            <label htmlFor={tierFieldId}>Tier</label>
            <select
              id={tierFieldId}
              value={tier}
              onChange={(event) => setTier(event.target.value as Tier)}
              disabled={busy}
            >
              {TIERS.map((item) => (
                <option key={item} value={item}>
                  {TIER_LABEL[item]}
                </option>
              ))}
            </select>
          </div>

          <div className="us-field">
            <label htmlFor={collectionFieldId}>Collection (optional)</label>
            <select
              id={collectionFieldId}
              value={collectionSlug}
              onChange={(event) => setCollectionSlug(event.target.value)}
              disabled={busy}
            >
              <option value="">No collection</option>
              {collections.map((collection) => (
                <option key={collection.slug} value={collection.slug}>
                  {collection.title} ({collection.slug})
                </option>
              ))}
            </select>
          </div>

          {mode === "edit" ? (
            <div className="us-field">
              <label htmlFor={viewsFieldId}>Views</label>
              <input
                ref={viewsRef}
                id={viewsFieldId}
                type="number"
                min={0}
                max={1_000_000_000}
                step={1}
                value={viewsInput}
                onChange={(event) => setViewsInput(event.target.value)}
                disabled={busy}
                aria-invalid={fieldErrors.views ? true : undefined}
                aria-describedby={fieldErrors.views ? `${viewsFieldId}-err` : `${viewsFieldId}-help`}
              />
              <em id={`${viewsFieldId}-help`} className="us-field-help">
                Counts update the popular chart and sorting.
              </em>
              {fieldErrors.views ? (
                <em id={`${viewsFieldId}-err`} className="us-field-error">
                  {fieldErrors.views}
                </em>
              ) : null}
            </div>
          ) : null}

          <div className="us-field us-field-full">
            <label htmlFor={tagsFieldId}>Tags</label>
            <input
              id={tagsFieldId}
              type="text"
              value={tagsInput}
              onChange={(event) => setTagsInput(event.target.value)}
              placeholder="night, studio, portrait"
              autoComplete="off"
              disabled={busy}
              aria-describedby={`${tagsFieldId}-help`}
            />
            <em id={`${tagsFieldId}-help`} className="us-field-help">
              Separate with commas. Tags are trimmed, lowercased and de-duplicated.
              {tagsPreview.length > 0 ? ` Preview: ${tagsPreview.map((t) => `#${t}`).join(" ")}` : ""}
            </em>
          </div>

          <div className="us-field us-field-full">
            <label htmlFor={descFieldId}>Description</label>
            <textarea
              id={descFieldId}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={4}
              maxLength={5000}
              placeholder="A short note about this work or collection."
              disabled={busy}
            />
          </div>
        </div>

        {error ? (
          <p className="us-form-error us-alert" role="alert">
            {error}
          </p>
        ) : null}

        <div className="us-form-actions">
          <button type="submit" className="u-btn u-btn-primary us-btn-sm" disabled={busy}>
            {busy ? "Working…" : mode === "create" ? "Create work" : "Save changes"}
          </button>
          {onCancel ? (
            <button
              type="button"
              className="u-btn u-btn-ghost us-btn-sm"
              onClick={onCancel}
              disabled={busy}
            >
              Cancel
            </button>
          ) : null}
          {mode === "edit" && onDelete ? (
            <button
              type="button"
              className="u-btn us-btn-danger us-btn-sm us-push-right"
              onClick={onDelete}
              disabled={busy}
            >
              <TrashIcon />
              Delete work
            </button>
          ) : null}
        </div>
      </form>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Photo manager                                                       */
/* ------------------------------------------------------------------ */

function PhotoManager({
  work,
  onFailure,
}: {
  work: ArchiveWork;
  onFailure: FailureHandler;
}) {
  const inputId = useId();
  const helpId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const managerRef = useRef<HTMLDivElement>(null);

  const photos = useMemo(
    () => [...(work.photos ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    [work.photos],
  );

  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ photo: ArchivePhoto; index: number } | null>(null);
  const pendingFocusRef = useRef<{ kind: "photo"; photoId: string } | { kind: "first" } | null>(null);

  useEffect(() => {
    if (uploading || photoBusy !== null || !pendingFocusRef.current) return;
    const request = pendingFocusRef.current;
    pendingFocusRef.current = null;
    let target: HTMLElement | null = null;
    if (request.kind === "photo") {
      const card = managerRef.current?.querySelector<HTMLElement>(
        `[data-photo-card="${request.photoId}"]`,
      );
      target =
        card?.querySelector<HTMLButtonElement>(".us-photo-actions button:not([disabled])") ?? null;
    }
    if (!target) {
      target =
        managerRef.current?.querySelector<HTMLElement>(
          ".us-photo-card .us-photo-actions button:not([disabled])",
        ) ?? null;
    }
    target?.focus();
    if (!target) inputRef.current?.focus();
  }, [photos, photoBusy, uploading]);

  async function uploadFiles(files: File[]) {
    if (uploading) return;
    setUploadError(null);
    const validationError = validateUploadFiles(files);
    if (validationError) {
      setUploadError(validationError);
      pushToast("error", validationError);
      return;
    }
    setUploading(true);
    setProgress(0);
    try {
      await uploadPhotos(work.id, files, (loaded, total) => {
        setProgress(total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0);
      });
      await refreshCatalog();
      setProgress(100);
      pushToast(
        "success",
        `${files.length} photo${files.length === 1 ? "" : "s"} added to “${work.title}”.`,
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setUploadError("Upload cancelled.");
      } else {
        onFailure(err, () => void uploadFiles(files), setUploadError);
      }
    } finally {
      setUploading(false);
    }
  }

  function handleSelectedFiles(list: FileList | null) {
    if (!list || list.length === 0) return;
    const files = Array.from(list);
    if (inputRef.current) inputRef.current.value = "";
    void uploadFiles(files);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    if (uploading) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) void uploadFiles(files);
  }

  async function copyPublicLink() {
    const url = `${window.location.origin}${publicWorkPath(work.id)}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        throw new Error("clipboard unavailable");
      }
      pushToast("success", "Public collection link copied.");
    } catch {
      pushToast("info", `Copy this link: ${url}`);
    }
  }

  async function makeCover(photo: ArchivePhoto, index: number) {
    if (photoBusy || uploading) return;
    setActionError(null);
    setPhotoBusy(photo.id);
    try {
      await setCover(work.id, photo.id);
      await refreshCatalog();
      pushToast("success", `Cover set to photo ${index + 1}.`);
    } catch (err) {
      onFailure(err, () => void makeCover(photo, index), setActionError);
    } finally {
      setPhotoBusy(null);
    }
  }

  async function movePhoto(photo: ArchivePhoto, direction: -1 | 1) {
    if (photoBusy || uploading) return;
    const index = photos.findIndex((item) => item.id === photo.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= photos.length) return;
    const ids = photos.map((item) => item.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    setActionError(null);
    setPhotoBusy(photo.id);
    try {
      await reorderPhotos(work.id, ids);
      await refreshCatalog();
      pendingFocusRef.current = { kind: "photo", photoId: photo.id };
      pushToast("success", `Moved photo ${index + 1} ${direction < 0 ? "up" : "down"}.`);
    } catch (err) {
      onFailure(err, () => void movePhoto(photo, direction), setActionError);
    } finally {
      setPhotoBusy(null);
    }
  }

  async function performDeletePhoto(photo: ArchivePhoto, index: number) {
    if (photoBusy || uploading) return;
    setActionError(null);
    setPhotoBusy(photo.id);
    try {
      await deletePhoto(work.id, photo.id);
      await refreshCatalog();
      pendingFocusRef.current = { kind: "first" };
      pushToast("success", `Deleted photo ${index + 1}.`);
    } catch (err) {
      onFailure(err, () => void performDeletePhoto(photo, index), setActionError);
    } finally {
      setPhotoBusy(null);
    }
  }

  const uploadBusy = uploading || photoBusy !== null;

  return (
    <section className="us-panel" aria-labelledby={`${inputId}-heading`}>
      <div className="us-panel-head us-photos-head">
        <div>
          <h2 id={`${inputId}-heading`}>
            Photos
            <span className="us-count-pill" aria-label={`${photos.length} photos`}>
              {photos.length}
            </span>
          </h2>
          <p className="us-panel-sub">
            Upload, order and choose the cover for “{work.title}”.
          </p>
        </div>
        <div className="us-head-actions">
          <button
            type="button"
            className="u-btn u-btn-ghost us-btn-sm"
            onClick={() => void copyPublicLink()}
          >
            <CopyIcon />
            Copy public link
          </button>
          <Link
            to={publicWorkPath(work.id)}
            target="_blank"
            rel="noreferrer"
            className="u-btn u-btn-ghost us-btn-sm"
          >
            <ArrowUpRightIcon />
            Public page
          </Link>
        </div>
      </div>

      <div className="us-photo-manager" ref={managerRef}>
        <div
          className={`us-dropzone${dragActive ? " is-drag" : ""}${uploading ? " is-busy" : ""}`}
          onDragEnter={(event) => {
            event.preventDefault();
            if (!uploading) setDragActive(true);
          }}
          onDragOver={(event) => {
            event.preventDefault();
            if (!uploading) setDragActive(true);
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            setDragActive(false);
          }}
          onDrop={handleDrop}
          aria-busy={uploading}
        >
          <input
            ref={inputRef}
            id={inputId}
            className="us-drop-input"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
            multiple
            onChange={(event) => handleSelectedFiles(event.target.files)}
            disabled={uploading}
            aria-label="Upload photos"
            aria-describedby={uploadError ? `${helpId} ${errorId}` : helpId}
          />
          <span className="us-drop-icon" aria-hidden="true">
            {uploading ? <span className="us-spinner" /> : <UploadIcon />}
          </span>
          <span className="us-drop-title" aria-live="polite">
            {uploading ? `Uploading ${progress}%…` : "Drag photos here or click to choose"}
          </span>
          <span id={helpId} className="us-drop-help">
            JPEG, PNG, WebP, GIF or AVIF · up to 25 MB each · up to 40 files per upload
          </span>
          {uploading ? (
            <progress
              className="us-progress"
              value={progress}
              max={100}
              aria-label="Upload progress"
            />
          ) : null}
        </div>

        {uploadError ? (
          <p id={errorId} className="us-form-error us-alert" role="alert">
            {uploadError}
          </p>
        ) : null}
        {actionError ? (
          <p className="us-form-error us-alert" role="alert">
            {actionError}
          </p>
        ) : null}

        {photos.length === 0 ? (
          <div className="us-empty us-empty-compact" role="status">
            <span className="us-empty-icon" aria-hidden="true">
              <ImageIcon />
            </span>
            <div>
              <h3>No photos yet</h3>
              <p>The first upload becomes the cover automatically. You can change it any time.</p>
            </div>
          </div>
        ) : (
          <ul className="us-photo-grid" aria-label={`Photos for ${work.title}`}>
            {photos.map((photo, index) => {
              const isCover = work.coverPhotoId === photo.id;
              const src = photo.url || photoImageUrl(photo);
              const name = photo.originalName || `Photo ${index + 1}`;
              return (
                <li
                  key={photo.id}
                  data-photo-card={photo.id}
                  className={`us-photo-card${isCover ? " is-cover" : ""}`}
                >
                  <div className="us-photo-preview">
                    <img
                      className="us-photo-img"
                      src={src}
                      alt={`${work.title} — ${name}`}
                      loading="lazy"
                      decoding="async"
                    />
                    {isCover ? (
                      <span className="us-cover-badge">
                        <CheckIcon />
                        Cover
                      </span>
                    ) : null}
                    <span className="us-photo-order" aria-hidden="true">
                      #{String(index + 1).padStart(2, "0")}
                    </span>
                  </div>
                  <div className="us-photo-body">
                    <span className="us-photo-name" title={name}>
                      {name}
                    </span>
                    <span className="us-photo-meta">
                      {photo.width && photo.height
                        ? `${photo.width} × ${photo.height}px · `
                        : ""}
                      {formatDate(photo.addedAt)}
                    </span>
                    <div
                      className="us-photo-actions"
                      role="group"
                      aria-label={`Actions for ${name}`}
                    >
                      <button
                        type="button"
                        className={`us-mini-btn${isCover ? " is-current" : " us-mini-primary"}`}
                        disabled={isCover || uploadBusy}
                        aria-label={isCover ? `${name} is the current cover` : `Set ${name} as cover`}
                        onClick={() => void makeCover(photo, index)}
                      >
                        {isCover ? "Current cover" : "Set cover"}
                      </button>
                      <button
                        type="button"
                        className="us-mini-btn us-mini-icon"
                        disabled={index === 0 || uploadBusy}
                        aria-label={`Move ${name} up`}
                        title="Move up"
                        onClick={() => void movePhoto(photo, -1)}
                      >
                        <UpIcon />
                      </button>
                      <button
                        type="button"
                        className="us-mini-btn us-mini-icon"
                        disabled={index === photos.length - 1 || uploadBusy}
                        aria-label={`Move ${name} down`}
                        title="Move down"
                        onClick={() => void movePhoto(photo, 1)}
                      >
                        <DownIcon />
                      </button>
                      <button
                        type="button"
                        className="us-mini-btn us-mini-icon us-mini-danger"
                        disabled={uploadBusy}
                        aria-label={`Delete ${name}`}
                        title="Delete photo"
                        onClick={() => setPendingDelete({ photo, index })}
                      >
                        <TrashIcon />
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <span className="u-visually-hidden" aria-live="polite">
          {uploading
            ? `Uploading ${progress} percent`
            : photoBusy
              ? "Updating photos"
              : ""}
        </span>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Delete photo?"
        body={
          pendingDelete ? (
            <>
              <strong>
                {pendingDelete.photo.originalName || `Photo ${pendingDelete.index + 1}`}
              </strong>{" "}
              will be removed from “{work.title}” and its file deleted from the server. If it was
              the cover, the next photo becomes the cover. This cannot be undone.
            </>
          ) : null
        }
        confirmLabel="Delete photo"
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          const target = pendingDelete;
          setPendingDelete(null);
          if (target) void performDeletePhoto(target.photo, target.index);
        }}
      />
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Collection form                                                     */
/* ------------------------------------------------------------------ */

interface CollectionFormValues {
  title: string;
  creator: string;
  slug?: string;
  tiers: Tier[];
  description: string;
  tags: string[];
}

function CollectionForm({
  mode,
  initial,
  onSubmit,
  onCancel,
  onDelete,
}: {
  mode: "create" | "edit";
  initial?: ArchiveCollection;
  onSubmit: (values: CollectionFormValues) => Promise<string | null>;
  onCancel?: () => void;
  onDelete?: () => void;
}) {
  const uid = useId();
  const [title, setTitle] = useState(initial?.title ?? "");
  const [creator, setCreator] = useState(initial?.creator ?? "");
  const [slugTouched, setSlugTouched] = useState(false);
  const [slugInput, setSlugInput] = useState(initial?.slug ?? "");
  const [tiers, setTiers] = useState<Tier[]>(initial?.tiers ?? []);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [tagsInput, setTagsInput] = useState((initial?.tags ?? []).join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ title?: string; creator?: string; slug?: string }>({});
  const titleRef = useRef<HTMLInputElement>(null);
  const creatorRef = useRef<HTMLInputElement>(null);
  const slugRef = useRef<HTMLInputElement>(null);

  const autoSlug = slugifyTitle(title) || "collection";
  const effectiveSlug = slugTouched ? slugInput : autoSlug;
  const tagsPreview = useMemo(() => parseTagsInput(tagsInput), [tagsInput]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const nextErrors: { title?: string; creator?: string; slug?: string } = {};
    if (!title.trim()) nextErrors.title = "Enter a collection title.";
    else if (title.trim().length > 160) nextErrors.title = "Use 160 characters or fewer.";
    if (!creator.trim()) nextErrors.creator = "Enter a creator name.";
    else if (creator.trim().length > 100) nextErrors.creator = "Use 100 characters or fewer.";
    if (mode === "create") {
      const slug = slugTouched ? slugInput.trim() : "";
      if (slug && !/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug)) {
        nextErrors.slug = "Use lowercase letters, digits and dashes (max 80 characters).";
      }
    }
    setFieldErrors(nextErrors);
    if (nextErrors.title) {
      titleRef.current?.focus();
      return;
    }
    if (nextErrors.creator) {
      creatorRef.current?.focus();
      return;
    }
    if (nextErrors.slug) {
      slugRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const message = await onSubmit({
        title: title.trim(),
        creator: creator.trim(),
        slug: mode === "create" && slugTouched && slugInput.trim() ? slugInput.trim() : undefined,
        tiers,
        description,
        tags: parseTagsInput(tagsInput),
      });
      if (message) setError(message);
    } finally {
      setBusy(false);
    }
  }

  const titleFieldId = `${uid}-ctitle`;
  const creatorFieldId = `${uid}-ccreator`;
  const slugFieldId = `${uid}-cslug`;
  const descFieldId = `${uid}-cdesc`;
  const tagsFieldId = `${uid}-ctags`;

  return (
    <section className="us-panel" aria-labelledby={`${uid}-heading`}>
      <div className="us-panel-head">
        <div>
          <h2 id={`${uid}-heading`}>
            {mode === "create" ? "New collection" : "Edit collection"}
          </h2>
          <p className="us-panel-sub">
            {mode === "create"
              ? "The slug is generated from the title unless you set one."
              : `Public link: /collection/${initial?.slug}`}
          </p>
        </div>
        {mode === "edit" && initial ? (
          <Link
            to={publicCollectionPath(initial.slug)}
            target="_blank"
            rel="noreferrer"
            className="u-btn u-btn-ghost us-btn-sm"
          >
            <ArrowUpRightIcon />
            Public page
          </Link>
        ) : null}
      </div>

      <form className="us-form" onSubmit={handleSubmit} noValidate>
        <div className="us-form-grid">
          <div className="us-field">
            <label htmlFor={titleFieldId}>Title</label>
            <input
              ref={titleRef}
              id={titleFieldId}
              type="text"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={160}
              required
              autoComplete="off"
              placeholder="e.g. Velvet Hours"
              disabled={busy}
              aria-invalid={fieldErrors.title ? true : undefined}
              aria-describedby={fieldErrors.title ? `${titleFieldId}-err` : undefined}
            />
            {fieldErrors.title ? (
              <em id={`${titleFieldId}-err`} className="us-field-error">
                {fieldErrors.title}
              </em>
            ) : null}
          </div>

          <div className="us-field">
            <label htmlFor={creatorFieldId}>Creator</label>
            <input
              ref={creatorRef}
              id={creatorFieldId}
              type="text"
              value={creator}
              onChange={(event) => setCreator(event.target.value)}
              maxLength={100}
              required
              autoComplete="off"
              placeholder="e.g. Nyx"
              disabled={busy}
              aria-invalid={fieldErrors.creator ? true : undefined}
              aria-describedby={fieldErrors.creator ? `${creatorFieldId}-err` : undefined}
            />
            {fieldErrors.creator ? (
              <em id={`${creatorFieldId}-err`} className="us-field-error">
                {fieldErrors.creator}
              </em>
            ) : null}
          </div>

          {mode === "create" ? (
            <div className="us-field">
              <label htmlFor={slugFieldId}>Slug / public URL</label>
              <input
                ref={slugRef}
                id={slugFieldId}
                type="text"
                value={effectiveSlug}
                onChange={(event) => {
                  setSlugTouched(true);
                  setSlugInput(event.target.value.toLowerCase().replace(/\s+/g, "-"));
                }}
                onBlur={() => {
                  if (!slugTouched) return;
                  if (!slugInput.trim()) setSlugTouched(false);
                }}
                maxLength={80}
                autoComplete="off"
                spellCheck={false}
                placeholder="auto from title"
                disabled={busy}
                aria-invalid={fieldErrors.slug ? true : undefined}
                aria-describedby={fieldErrors.slug ? `${slugFieldId}-err` : `${slugFieldId}-help`}
              />
              <em id={`${slugFieldId}-help`} className="us-field-help">
                {slugTouched
                  ? "Lowercase letters, digits and dashes."
                  : "Generated automatically from the title; edit to override."}
              </em>
              {fieldErrors.slug ? (
                <em id={`${slugFieldId}-err`} className="us-field-error">
                  {fieldErrors.slug}
                </em>
              ) : null}
            </div>
          ) : (
            <div className="us-field">
              <span>Slug (immutable)</span>
              <span className="us-readonly">{initial?.slug}</span>
            </div>
          )}

          <fieldset className="us-field us-field-full us-fieldset">
            <legend>Tiers (optional)</legend>
            <div className="us-check-row">
              {TIERS.map((item) => (
                <label key={item} className="us-check">
                  <input
                    type="checkbox"
                    checked={tiers.includes(item)}
                    onChange={(event) => {
                      setTiers((prev) =>
                        event.target.checked
                          ? [...prev, item]
                          : prev.filter((value) => value !== item),
                      );
                    }}
                    disabled={busy}
                  />
                  <span>{TIER_LABEL[item]}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="us-field us-field-full">
            <label htmlFor={tagsFieldId}>Tags</label>
            <input
              id={tagsFieldId}
              type="text"
              value={tagsInput}
              onChange={(event) => setTagsInput(event.target.value)}
              placeholder="night, velvet, studio"
              autoComplete="off"
              disabled={busy}
              aria-describedby={`${tagsFieldId}-help`}
            />
            <em id={`${tagsFieldId}-help`} className="us-field-help">
              Separate with commas.
              {tagsPreview.length > 0 ? ` Preview: ${tagsPreview.map((t) => `#${t}`).join(" ")}` : ""}
            </em>
          </div>

          <div className="us-field us-field-full">
            <label htmlFor={descFieldId}>Description</label>
            <textarea
              id={descFieldId}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={4}
              maxLength={5000}
              placeholder="A short note about this collection."
              disabled={busy}
            />
          </div>
        </div>

        {error ? (
          <p className="us-form-error us-alert" role="alert">
            {error}
          </p>
        ) : null}

        <div className="us-form-actions">
          <button type="submit" className="u-btn u-btn-primary us-btn-sm" disabled={busy}>
            {busy ? "Working…" : mode === "create" ? "Create collection" : "Save changes"}
          </button>
          {onCancel ? (
            <button
              type="button"
              className="u-btn u-btn-ghost us-btn-sm"
              onClick={onCancel}
              disabled={busy}
            >
              Cancel
            </button>
          ) : null}
          {mode === "edit" && onDelete ? (
            <button
              type="button"
              className="u-btn us-btn-danger us-btn-sm us-push-right"
              onClick={onDelete}
              disabled={busy}
            >
              <TrashIcon />
              Delete collection
            </button>
          ) : null}
        </div>
      </form>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Studio page                                                         */
/* ------------------------------------------------------------------ */

export default function ArchiveStudioPage() {
  const catalog = useCatalog();
  const [tab, setTab] = useState<"works" | "collections">("works");

  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);
  const [creatingWork, setCreatingWork] = useState(false);
  const [selectedCollectionSlug, setSelectedCollectionSlug] = useState<string | null>(null);
  const [creatingCollection, setCreatingCollection] = useState(false);

  const [confirm, setConfirm] = useState<ConfirmOptions | null>(null);
  const [tokenModalOpen, setTokenModalOpen] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [tokenConfigured, setTokenConfigured] = useState(() => Boolean(getAdminToken()));
  const [refreshing, setRefreshing] = useState(false);
  const retryRef = useRef<(() => void) | null>(null);

  const sortedWorks = useMemo(
    () =>
      [...catalog.works].sort(
        (a, b) =>
          (b.updatedAt ?? b.addedAt ?? 0) - (a.updatedAt ?? a.addedAt ?? 0),
      ),
    [catalog.works],
  );

  const sortedCollections = useMemo(
    () => [...catalog.collections].sort((a, b) => a.title.localeCompare(b.title)),
    [catalog.collections],
  );

  const totalPhotos = useMemo(
    () =>
      catalog.works.reduce((sum, work) => sum + (work.photos?.length ?? 0), 0),
    [catalog.works],
  );

  const selectedWork =
    catalog.works.find((work) => work.id === selectedWorkId) ?? null;
  const selectedCollection =
    catalog.collections.find((collection) => collection.slug === selectedCollectionSlug) ?? null;

  useEffect(() => {
    if (selectedWorkId && !catalog.works.some((work) => work.id === selectedWorkId)) {
      setSelectedWorkId(null);
    }
  }, [catalog.works, selectedWorkId]);

  useEffect(() => {
    if (
      selectedCollectionSlug &&
      !catalog.collections.some((collection) => collection.slug === selectedCollectionSlug)
    ) {
      setSelectedCollectionSlug(null);
    }
  }, [catalog.collections, selectedCollectionSlug]);

  function openTokenPrompt(retry?: () => void, message?: string) {
    retryRef.current = retry ?? null;
    setTokenError(message ?? null);
    setTokenModalOpen(true);
  }

  const handleFailure: FailureHandler = (err, retry, onError) => {
    if (err instanceof ArchiveApiError && err.status === 401) {
      openTokenPrompt(retry, err.message || "Admin token required.");
      return null;
    }
    const message = errorMessage(err);
    onError?.(message);
    pushToast("error", message);
    return message;
  };

  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshCatalog();
      pushToast("success", "Catalog refreshed from the server.");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCreateWork(values: WorkFormValues): Promise<string | null> {
    try {
      const work = await createWork({
        title: values.title,
        creator: values.creator,
        tier: values.tier,
        description: values.description,
        tags: values.tags,
        collectionSlug: values.collectionSlug,
      });
      await refreshCatalog();
      setSelectedWorkId(work.id);
      setCreatingWork(false);
      pushToast("success", `Created “${work.title}”. Add photos below.`);
      return null;
    } catch (err) {
      return handleFailure(err, () => void handleCreateWork(values));
    }
  }

  async function handleUpdateWork(workId: string, values: WorkFormValues): Promise<string | null> {
    try {
      const updated = await updateWork(workId, {
        title: values.title,
        creator: values.creator,
        tier: values.tier,
        description: values.description,
        tags: values.tags,
        collectionSlug: values.collectionSlug,
        ...(typeof values.views === "number" ? { views: values.views } : {}),
      });
      await refreshCatalog();
      pushToast("success", `Saved “${updated.title}”.`);
      return null;
    } catch (err) {
      return handleFailure(err, () => void handleUpdateWork(workId, values));
    }
  }

  async function performDeleteWork(work: ArchiveWork) {
    try {
      await deleteWork(work.id);
      await refreshCatalog();
      setSelectedWorkId((current) => (current === work.id ? null : current));
      pushToast("success", `Deleted “${work.title}” and its media files.`);
    } catch (err) {
      handleFailure(err, () => void performDeleteWork(work));
    }
  }

  function requestDeleteWork(work: ArchiveWork) {
    const photoCount = work.photos?.length ?? 0;
    setConfirm({
      title: "Delete work?",
      body: (
        <>
          <strong>{work.title}</strong> by {work.creator} and its {photoCount} uploaded photo
          {photoCount === 1 ? "" : "s"} will be permanently removed from the catalog and media
          storage. This cannot be undone.
        </>
      ),
      confirmLabel: "Delete work",
      onConfirm: () => {
        setConfirm(null);
        void performDeleteWork(work);
      },
    });
  }

  async function handleCreateCollection(values: CollectionFormValues): Promise<string | null> {
    try {
      const collection = await createCollection({
        title: values.title,
        creator: values.creator,
        ...(values.slug ? { slug: values.slug } : {}),
        tiers: values.tiers,
        description: values.description,
        tags: values.tags,
      });
      await refreshCatalog();
      setSelectedCollectionSlug(collection.slug);
      setCreatingCollection(false);
      pushToast("success", `Created collection “${collection.title}”.`);
      return null;
    } catch (err) {
      return handleFailure(err, () => void handleCreateCollection(values));
    }
  }

  async function handleUpdateCollection(
    slug: string,
    values: CollectionFormValues,
  ): Promise<string | null> {
    try {
      const updated = await updateCollection(slug, {
        title: values.title,
        creator: values.creator,
        tiers: values.tiers,
        description: values.description,
        tags: values.tags,
      });
      await refreshCatalog();
      pushToast("success", `Saved collection “${updated.title}”.`);
      return null;
    } catch (err) {
      return handleFailure(err, () => void handleUpdateCollection(slug, values));
    }
  }

  async function performDeleteCollection(collection: ArchiveCollection) {
    try {
      await deleteCollection(collection.slug);
      await refreshCatalog();
      setSelectedCollectionSlug((current) =>
        current === collection.slug ? null : current,
      );
      pushToast("success", `Deleted collection “${collection.title}”. Its works were kept.`);
    } catch (err) {
      handleFailure(err, () => void performDeleteCollection(collection));
    }
  }

  function requestDeleteCollection(collection: ArchiveCollection) {
    setConfirm({
      title: "Delete collection?",
      body: (
        <>
          <strong>{collection.title}</strong> will be removed. Works filed in it stay published
          and become unlinked from any collection. This cannot be undone.
        </>
      ),
      confirmLabel: "Delete collection",
      onConfirm: () => {
        setConfirm(null);
        void performDeleteCollection(collection);
      },
    });
  }

  function handleTokenSaved(token: string) {
    setAdminToken(token);
    setTokenConfigured(true);
    setTokenError(null);
    setTokenModalOpen(false);
    pushToast("success", "Admin token saved for this tab.");
    const retry = retryRef.current;
    retryRef.current = null;
    retry?.();
  }

  function handleTokenForget() {
    setAdminToken(null);
    setTokenConfigured(false);
    retryRef.current = null;
    setTokenModalOpen(false);
    pushToast("info", "Admin token cleared from this tab.");
  }

  return (
    <div className="us-page u-shell">
      <nav className="ud-crumbs" aria-label="Breadcrumb">
        <Link to="/">Archive</Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page">Studio</span>
      </nav>

      <header className="us-hero">
        <div className="us-hero-main">
          <h1 className="us-hero-title">
            Studio <span className="us-hero-title-accent">desk</span>
          </h1>
          <p className="us-hero-lede">
            Publish works, arrange uploaded photos, and curate collections. Every save refreshes
            the public catalog so the index, directories, and search update immediately.
          </p>
          <dl className="us-hero-stats">
            <div>
              <dt>Works</dt>
              <dd>{String(catalog.works.length).padStart(3, "0")}</dd>
            </div>
            <div>
              <dt>Photos</dt>
              <dd>{String(totalPhotos).padStart(3, "0")}</dd>
            </div>
            <div>
              <dt>Collections</dt>
              <dd>{String(catalog.collections.length).padStart(3, "0")}</dd>
            </div>
          </dl>
        </div>
        <div className="us-hero-side">
          <div className="us-hero-actions">
            <button
              type="button"
              className="u-btn u-btn-primary us-btn-sm"
              onClick={() => {
                setTab("works");
                setCreatingWork(true);
                setSelectedWorkId(null);
              }}
            >
              <PlusIcon />
              New work
            </button>
            <Link to="/" className="u-btn u-btn-ghost us-btn-sm">
              <ArrowUpRightIcon />
              View index
            </Link>
            <button
              type="button"
              className="u-btn u-btn-ghost us-btn-sm"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
            >
              <RefreshIcon />
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
          </div>
          <button
            type="button"
            className={`us-token-status${tokenConfigured ? " is-set" : ""}`}
            onClick={() => openTokenPrompt()}
            aria-label={
              tokenConfigured
                ? "Admin token stored in this tab. Change or clear token."
                : "Admin token not set. Enter an admin token."
            }
          >
            <span className="us-token-icon" aria-hidden="true">
              {tokenConfigured ? <ShieldIcon /> : <LockIcon />}
            </span>
            <span>
              <strong>{tokenConfigured ? "Admin token stored" : "Admin token not set"}</strong>
              <small>
                Only needed when the server sets UMBRA_ADMIN_TOKEN. Stored for this tab only.
              </small>
            </span>
          </button>
        </div>
      </header>

      <div className="us-tabs-row">
        <div className="u-tabs" role="group" aria-label="Studio sections">
          <button
            type="button"
            className="u-tab"
            aria-pressed={tab === "works"}
            onClick={() => setTab("works")}
          >
            Works
            <span className="u-tab-count">{catalog.works.length}</span>
          </button>
          <button
            type="button"
            className="u-tab"
            aria-pressed={tab === "collections"}
            onClick={() => setTab("collections")}
          >
            Collections
            <span className="u-tab-count">{catalog.collections.length}</span>
          </button>
        </div>
        <p className="us-tabs-note" aria-live="polite">
          {tab === "works"
            ? "Select a work to manage its details and photos."
            : "Collections group works under a public /collection/:slug page."}
        </p>
      </div>

      {tab === "works" ? (
        <div className="us-workspace">
          <section className="us-panel us-rail-panel" aria-labelledby="us-works-heading">
            <div className="us-panel-head">
              <div>
                <h2 id="us-works-heading">Works</h2>
                <p className="us-panel-sub">
                  {sortedWorks.length} in catalog · {totalPhotos} photo
                  {totalPhotos === 1 ? "" : "s"}
                </p>
              </div>
              <button
                type="button"
                className="u-btn u-btn-primary us-btn-sm"
                onClick={() => {
                  setCreatingWork(true);
                  setSelectedWorkId(null);
                }}
              >
                <PlusIcon />
                New work
              </button>
            </div>

            {sortedWorks.length === 0 ? (
              <div className="us-empty us-empty-compact" role="status">
                <span className="us-empty-icon" aria-hidden="true">
                  <ImageIcon />
                </span>
                <div>
                  <h3>No works yet</h3>
                  <p>Create the first work to start uploading photos.</p>
                </div>
              </div>
            ) : (
              <ul className="us-work-list">
                {sortedWorks.map((work) => {
                  const cover = workCoverUrl(work);
                  const photoCount = work.photos?.length ?? 0;
                  const active = !creatingWork && selectedWorkId === work.id;
                  return (
                    <li
                      key={work.id}
                      className={`us-work-item${active ? " is-selected" : ""}`}
                    >
                      <button
                        type="button"
                        className="us-work-main"
                        aria-pressed={active}
                        aria-label={`Edit ${work.title}`}
                        onClick={() => {
                          setCreatingWork(false);
                          setSelectedWorkId(work.id);
                        }}
                      >
                        <span className="us-work-thumb">
                          {cover ? (
                            <img
                              src={cover}
                              alt={`${work.title} cover`}
                              loading="lazy"
                              decoding="async"
                            />
                          ) : (
                            <ImageIcon aria-hidden="true" />
                          )}
                        </span>
                        <span className="us-work-info">
                          <span className="us-work-title">{work.title}</span>
                          <span className="us-work-creator">{work.creator}</span>
                          <span className="us-work-meta">
                            <TierBadge tier={work.tier} />
                            <span className="us-work-meta-text">
                              {photoCount} photo{photoCount === 1 ? "" : "s"} ·{" "}
                              {formatCount(work.views)} views
                            </span>
                          </span>
                        </span>
                      </button>
                      <div className="us-work-actions">
                        <Link
                          to={publicWorkPath(work.id)}
                          target="_blank"
                          rel="noreferrer"
                          className="us-inline-link"
                          aria-label={`Open public page for ${work.title}`}
                        >
                          Public
                          <ArrowUpRightIcon />
                        </Link>
                        <button
                          type="button"
                          className="us-inline-btn us-inline-danger"
                          onClick={() => requestDeleteWork(work)}
                          aria-label={`Delete work ${work.title}`}
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <div className="us-workbench">
            {creatingWork ? (
              <WorkForm
                key="create-work"
                mode="create"
                collections={sortedCollections}
                onSubmit={handleCreateWork}
                onCancel={() => setCreatingWork(false)}
              />
            ) : selectedWork ? (
              <>
                <WorkForm
                  key={`edit-${selectedWork.id}`}
                  mode="edit"
                  initial={selectedWork}
                  collections={sortedCollections}
                  onSubmit={(values) => handleUpdateWork(selectedWork.id, values)}
                  onDelete={() => requestDeleteWork(selectedWork)}
                />
                <PhotoManager
                  key={`photos-${selectedWork.id}`}
                  work={selectedWork}
                  onFailure={handleFailure}
                />
              </>
            ) : (
              <section className="us-panel us-placeholder" aria-labelledby="us-placeholder-title">
                <div className="us-placeholder-head">
                  <span className="us-placeholder-icon" aria-hidden="true">
                    <UmbraMark />
                  </span>
                  <h2 id="us-placeholder-title">
                    {catalog.works.length === 0 ? "No works yet" : "Select a work to edit"}
                  </h2>
                </div>
                <p>
                  {catalog.works.length === 0
                    ? "Create a work with a title, creator and tier, then upload photos and pick a cover. It will appear on the public index straight away."
                    : "Pick a work from the list to edit its details, manage its photos, or choose a new cover. You can also start a new work."}
                </p>
                <div className="us-placeholder-actions">
                  <button
                    type="button"
                    className="u-btn u-btn-primary us-btn-sm"
                    onClick={() => setCreatingWork(true)}
                  >
                    <PlusIcon />
                    New work
                  </button>
                  <Link to="/" className="u-link u-link-button">
                    Public index
                    <ArrowUpRightIcon />
                  </Link>
                </div>
              </section>
            )}
          </div>
        </div>
      ) : (
        <div className="us-workspace">
          <section className="us-panel us-rail-panel" aria-labelledby="us-collections-heading">
            <div className="us-panel-head">
              <div>
                <h2 id="us-collections-heading">Collections</h2>
                <p className="us-panel-sub">{sortedCollections.length} in catalog</p>
              </div>
              <button
                type="button"
                className="u-btn u-btn-primary us-btn-sm"
                onClick={() => {
                  setCreatingCollection(true);
                  setSelectedCollectionSlug(null);
                }}
              >
                <PlusIcon />
                New collection
              </button>
            </div>

            {sortedCollections.length === 0 ? (
              <div className="us-empty us-empty-compact" role="status">
                <span className="us-empty-icon" aria-hidden="true">
                  <TagIcon />
                </span>
                <div>
                  <h3>No collections yet</h3>
                  <p>Create a collection to group works under a shareable page.</p>
                </div>
              </div>
            ) : (
              <ul className="us-collection-list">
                {sortedCollections.map((collection) => {
                  const active = !creatingCollection && selectedCollectionSlug === collection.slug;
                  return (
                    <li
                      key={collection.slug}
                      className={`us-work-item${active ? " is-selected" : ""}`}
                    >
                      <button
                        type="button"
                        className="us-work-main us-collection-main"
                        aria-pressed={active}
                        aria-label={`Edit collection ${collection.title}`}
                        onClick={() => {
                          setCreatingCollection(false);
                          setSelectedCollectionSlug(collection.slug);
                        }}
                      >
                        <span className="us-work-info">
                          <span className="us-work-title">{collection.title}</span>
                          <span className="us-work-creator">
                            {collection.creator} · /{collection.slug}
                          </span>
                          <span className="us-work-meta">
                            {collection.tiers.map((tier) => (
                              <TierBadge key={tier} tier={tier} />
                            ))}
                            <span className="us-work-meta-text">
                              {collection.works} work{collection.works === 1 ? "" : "s"} ·{" "}
                              {formatCount(collection.views)} views
                            </span>
                          </span>
                        </span>
                      </button>
                      <div className="us-work-actions">
                        <Link
                          to={publicCollectionPath(collection.slug)}
                          target="_blank"
                          rel="noreferrer"
                          className="us-inline-link"
                          aria-label={`Open public page for ${collection.title}`}
                        >
                          Public
                          <ArrowUpRightIcon />
                        </Link>
                        <button
                          type="button"
                          className="us-inline-btn us-inline-danger"
                          onClick={() => requestDeleteCollection(collection)}
                          aria-label={`Delete collection ${collection.title}`}
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <div className="us-workbench">
            {creatingCollection ? (
              <CollectionForm
                key="create-collection"
                mode="create"
                onSubmit={handleCreateCollection}
                onCancel={() => setCreatingCollection(false)}
              />
            ) : selectedCollection ? (
              <CollectionForm
                key={`edit-collection-${selectedCollection.slug}`}
                mode="edit"
                initial={selectedCollection}
                onSubmit={(values) =>
                  handleUpdateCollection(selectedCollection.slug, values)
                }
                onDelete={() => requestDeleteCollection(selectedCollection)}
              />
            ) : (
              <section className="us-panel us-placeholder" aria-labelledby="us-col-placeholder-title">
                <div className="us-placeholder-head">
                  <span className="us-placeholder-icon" aria-hidden="true">
                    <TagIcon />
                  </span>
                  <h2 id="us-col-placeholder-title">
                    {sortedCollections.length === 0
                      ? "No collections yet"
                      : "Select a collection to edit"}
                  </h2>
                </div>
                <p>
                  {sortedCollections.length === 0
                    ? "Collections gather works under one public page. Create one, then assign works to it from the work edit form."
                    : "Pick a collection from the list to edit its title, creator, description, tiers or tags, or create a new one."}
                </p>
                <div className="us-placeholder-actions">
                  <button
                    type="button"
                    className="u-btn u-btn-primary us-btn-sm"
                    onClick={() => setCreatingCollection(true)}
                  >
                    <PlusIcon />
                    New collection
                  </button>
                </div>
              </section>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirm?.title ?? ""}
        body={confirm?.body ?? null}
        confirmLabel={confirm?.confirmLabel ?? "Confirm"}
        onCancel={() => setConfirm(null)}
        onConfirm={() => confirm?.onConfirm()}
      />

      <TokenDialog
        open={tokenModalOpen}
        error={tokenError}
        onClose={() => {
          setTokenModalOpen(false);
          setTokenError(null);
        }}
        onSaved={handleTokenSaved}
        onForget={handleTokenForget}
      />
    </div>
  );
}
