import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import "./../styles/archive-agegate.css";
import {
  AGE_OK_STORAGE_KEY,
  LEGACY_AGE_OK_STORAGE_KEY,
  isStorageKey,
  readStorageItem,
  removeStorageItem,
  writeStorageItem,
} from "./archiveStorage";

const CONFIRM_HREF = "/tos";
const LEAVE_HREF = "https://www.google.com";

export interface AgeGateDecision {
  ok: true;
  at: string;
}

function readStored(): AgeGateDecision | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = readStorageItem(AGE_OK_STORAGE_KEY, LEGACY_AGE_OK_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      (parsed as { ok?: unknown }).ok === true &&
      typeof (parsed as { at?: unknown }).at === "string"
    ) {
      return parsed as AgeGateDecision;
    }
    return null;
  } catch {
    return null;
  }
}

function writeStored(): AgeGateDecision {
  const decision = { ok: true, at: new Date().toISOString() } satisfies AgeGateDecision;
  try {
    writeStorageItem(AGE_OK_STORAGE_KEY, LEGACY_AGE_OK_STORAGE_KEY, JSON.stringify(decision));
  } catch {
    /* Storage can be blocked (private mode / quota). The session still stands. */
  }
  return decision;
}

function clearStored() {
  removeStorageItem(AGE_OK_STORAGE_KEY, LEGACY_AGE_OK_STORAGE_KEY);
}

interface FocusableTarget {
  focus(): void;
  blur(): void;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableIn(root: HTMLElement): FocusableTarget[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ) as unknown as FocusableTarget[];
}

interface AgeGateProps {
  /** True when the mounted app is the Studio (owner area): the public gate is not shown. */
  exempt?: boolean;
  onDecline?: () => void;
}

export default function AgeGate({ exempt = false, onDecline }: AgeGateProps) {
  const [status, setStatus] = useState<"checking" | "blocked" | "open">(
    "checking",
  );
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (exempt) {
      setStatus("open");
      return;
    }
    setStatus(readStored() ? "open" : "blocked");
  }, [exempt]);

  // Screen-reader parity: when the gate is open the rest of the page must not be
  // reachable or announced. Skipped for inert-era browsers / assistive tech that
  // can already see the modal; harmless no-op when content is hidden.
  useEffect(() => {
    if (exempt || status !== "blocked") return;
    const root = document.getElementById("root");
    if (!root) return;
    const main = root.querySelector<HTMLElement>(".coswaifus, .umbra");
    if (!main) return;
    main.setAttribute("inert", "");
    const previouslyHidden = main.getAttribute("aria-hidden");
    main.setAttribute("aria-hidden", "true");
    return () => {
      main.removeAttribute("inert");
      if (previouslyHidden === null) main.removeAttribute("aria-hidden");
      else main.setAttribute("aria-hidden", previouslyHidden);
    };
  }, [exempt, status]);

  useEffect(() => {
    if (exempt || status !== "blocked") return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const previousFocus = document.activeElement as HTMLElement | null;
    lastFocused.current = previousFocus;
    window.setTimeout(() => confirmRef.current?.focus(), 0);

    const handleStorage = (event: StorageEvent) => {
      if (
        event.key !== null &&
        !isStorageKey(event.key, AGE_OK_STORAGE_KEY, LEGACY_AGE_OK_STORAGE_KEY)
      ) {
        return;
      }
      if (readStored()) {
        setStatus("open");
      } else {
        setStatus("blocked");
      }
    };
    window.addEventListener("storage", handleStorage);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("storage", handleStorage);
      const target = lastFocused.current;
      if (target && document.contains(target)) target.focus();
      lastFocused.current = null;
    };
  }, [exempt, status]);

  const handleConfirm = useCallback(() => {
    writeStored();
    setStatus("open");
  }, []);

  const handleDecline = useCallback(() => {
    clearStored();
    onDecline?.();
    window.location.assign(LEAVE_HREF);
  }, [onDecline]);

  function handleDialogKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      handleDecline();
      return;
    }
    if (event.key !== "Tab" || !dialogRef.current) return;
    const focusable = focusableIn(dialogRef.current);
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey && (active === first || !dialogRef.current.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !dialogRef.current.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  if (exempt) return null;
  if (status !== "blocked") return null;

  return (
    <div className="ag-root">
      <div className="ag-backdrop" aria-hidden="true" />
      <div
        className="ag-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ag-title"
        aria-describedby="ag-copy"
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={handleDialogKey}
      >
        <div className="ag-inner">
          <div className="ag-head">
            <span className="ag-eyebrow">18+ · Age gate</span>
            <span className="ag-badge" aria-hidden="true">
              18+
            </span>
          </div>

          {/* data-impeccable-ignore: modal overlay title overlaps the (hidden) page card behind the backdrop; the title is fully visible inside the dialog */}
          <h1
            className="ag-title"
            id="ag-title"
            tabIndex={-1}
            data-impeccable-ignore="text-occlusion"
          >
            This archive is for adults only
          </h1>

          <p className="ag-copy" id="ag-copy">
            Coswaifus Archive contains adult material intended for people who are 18
            or older, or the age of majority where you live. By entering you
            confirm you meet that age and that you accept the archive terms.
            If you are not, please leave.
          </p>

          <div className="ag-actions">
            <button
              ref={confirmRef}
              type="button"
              className="ag-btn ag-btn-primary"
              onClick={handleConfirm}
            >
              I am 18 or older — Enter
            </button>
            <button
              type="button"
              className="ag-btn ag-btn-secondary"
              onClick={handleDecline}
            >
              I am under 18 — Leave
            </button>
          </div>

          <p className="ag-legal">
            Under 18 or unsure? Do not enter.{" "}
            <a href={CONFIRM_HREF} className="ag-link">
              Read the terms of use
            </a>
            {" · "}
            <button
              type="button"
              className="ag-link ag-reset"
              onClick={() => {
                clearStored();
                setStatus("blocked");
              }}
            >
              Reset age confirmation
            </button>
          </p>
        </div>
      </div>
    </div>
  );
}