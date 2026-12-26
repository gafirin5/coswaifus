import { useEffect, useState } from "react";
import { CloseIcon } from "./ArchiveIcons";
import { subscribeToasts, type Toast } from "./archiveStore";
import "../styles/archive-detail.css";

/*
 * Shared toast viewport, mounted once by the archive layout so a toast fired
 * from any route (favorite toggles on the home grid, login/logout, contact)
 * appears in the same corner. Pages do not mount it themselves.
 */
export function ToastViewport() {
  const [toasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    const unsubscribe = subscribeToasts((toast) => {
      setToasts((prev) => [...prev.slice(-2), toast]);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (toasts.length === 0) return;
    const timers = toasts.map((toast) =>
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== toast.id));
      }, 3600),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [toasts]);

  if (toasts.length === 0) return null;

  return (
    <div className="ud-toasts" role="region" aria-label="Notifications">
      {toasts.map((toast) => (
        <div key={toast.id} className={`ud-toast is-${toast.kind}`} role="status" aria-live="polite">
          <span className="ud-toast-dot" aria-hidden="true" />
          <span className="ud-toast-msg">{toast.message}</span>
          <button
            type="button"
            className="ud-toast-close"
            aria-label="Dismiss notification"
            onClick={() => setToasts((prev) => prev.filter((item) => item.id !== toast.id))}
          >
            <CloseIcon />
          </button>
        </div>
      ))}
    </div>
  );
}
