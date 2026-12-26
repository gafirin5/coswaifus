import { useEffect, useRef, type ReactNode } from "react";
import { CloseIcon } from "./icons";

export type Tone = "brand" | "green" | "amber" | "red" | "cyan" | "slate";

export function Badge({
  tone = "slate",
  children,
  dot = false,
  className = "",
}: {
  tone?: Tone;
  children: ReactNode;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span className={`adm-badge is-${tone}${className ? ` ${className}` : ""}`}>
      {dot ? <span className="adm-badge-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

export function DemoTag({ children = "Demo data" }: { children?: ReactNode }) {
  return (
    <span className="adm-demo-tag" title="Everything on this screen is local mock data">
      <span className="adm-demo-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  description,
  name,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description?: string;
  name?: string;
}) {
  return (
    <label className="adm-toggle-row">
      <span className="adm-toggle-text">
        <span className="adm-toggle-label">{label}</span>
        {description ? <span className="adm-toggle-desc">{description}</span> : null}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        data-name={name}
        className={`adm-switch${checked ? " is-on" : ""}`}
        onClick={() => onChange(!checked)}
      >
        <span className="adm-switch-knob" aria-hidden="true" />
      </button>
    </label>
  );
}

export function Modal({
  title,
  children,
  onClose,
  footer,
  width = 480,
  labelledBy,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  width?: number;
  labelledBy?: string;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  return (
    <div className="adm-modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="adm-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy ?? "adm-modal-title"}
        tabIndex={-1}
        style={{ maxWidth: width }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="adm-modal-head">
          <h2 id={labelledBy ?? "adm-modal-title"}>{title}</h2>
          <button type="button" className="adm-icon-btn" aria-label="Close dialog" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="adm-modal-body">{children}</div>
        {footer ? <div className="adm-modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = "Confirm",
  danger = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      title={title}
      width={420}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="adm-btn" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className={`adm-btn${danger ? " is-danger" : " is-primary"}`}
            onClick={onConfirm}
            autoFocus
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="adm-confirm-body">{message}</div>
    </Modal>
  );
}

export function Toast({ message, tone = "green" }: { message: string; tone?: Tone }) {
  return (
    <div className={`adm-toast is-${tone}`} role="status" aria-live="polite">
      {message}
    </div>
  );
}

export function EmptyState({
  title,
  message,
  action,
}: {
  title: string;
  message: string;
  action?: ReactNode;
}) {
  return (
    <div className="adm-empty">
      <strong>{title}</strong>
      <p>{message}</p>
      {action}
    </div>
  );
}

export function ProgressBar({ value, tone = "brand" }: { value: number; tone?: Tone }) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <div className="adm-progress" role="progressbar" aria-valuenow={Math.round(clamped)} aria-valuemin={0} aria-valuemax={100}>
      <span className={`adm-progress-fill is-${tone}`} style={{ width: `${clamped}%` }} />
    </div>
  );
}
