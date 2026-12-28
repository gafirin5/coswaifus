import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  EyeIcon,
  ImageIcon,
  LockIcon,
  ShieldIcon,
  TagIcon,
  CoswaifusMark,
} from "../ArchiveIcons";
import {
  ArchiveApiError,
  adminLogin,
  type AdminSession,
} from "../archiveApi";
import "../../styles/archive-studio-auth.css";

function EyeOffIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden="true">
      <path d="M3 3l18 18" strokeLinecap="round" />
      <path
        d="M10.6 6.1A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-3 3.6M6.5 7.5A15.7 15.7 0 0 0 2.5 12S6 18 12 18a9 9 0 0 0 4.2-1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function studioCrumb() {
  return (
    <nav className="ud-crumbs" aria-label="Breadcrumb">
      <Link to="/">Archive</Link>
      <span aria-hidden="true">/</span>
      <span aria-current="page">Studio</span>
    </nav>
  );
}

export function StudioAuthCheck() {
  return (
    <div className="us-page u-shell">
      {studioCrumb()}
      <section
        className="us-auth us-auth-checking"
        aria-labelledby="us-auth-checking-title"
        aria-busy="true"
      >
        <span className="us-auth-checking-mark" aria-hidden="true">
          <CoswaifusMark />
        </span>
        <h1 id="us-auth-checking-title">Checking studio access</h1>
        <p role="status">Verifying your admin session…</p>
        <span className="us-auth-progress" aria-hidden="true">
          <span />
        </span>
      </section>
    </div>
  );
}

function messageForSignInError(err: unknown): string {
  if (err instanceof ArchiveApiError) {
    if (err.status === 0) {
      return "Could not reach the archive server. Check your connection and try again.";
    }
    if (err.status === 429) {
      return err.message || "Too many failed attempts. Try again later.";
    }
    if (err.status === 401) {
      return "That password wasn’t accepted. Check it and try again.";
    }
    return err.message || `Sign in failed (${err.status}).`;
  }
  return "Something went wrong while signing in. Try again.";
}

export default function StudioLogin({
  notice,
  onAuthenticated,
}: {
  notice: string | null;
  onAuthenticated: (session: AdminSession) => void;
}) {
  const titleId = useId();
  const panelTitleId = useId();
  const passwordId = useId();
  const passwordHelpId = useId();
  const errorId = useId();
  const noticeId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    if (!password) {
      setError("Enter the admin password.");
      inputRef.current?.focus();
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const session = await adminLogin(password, remember);
      setPassword("");
      onAuthenticated(session);
    } catch (err) {
      setError(messageForSignInError(err));
      inputRef.current?.focus();
      inputRef.current?.select();
    } finally {
      setSubmitting(false);
    }
  }

  const describedBy = [notice ? noticeId : null, error ? errorId : passwordHelpId]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="us-page u-shell">
      {studioCrumb()}
      <section className="us-auth" aria-labelledby={titleId}>
        <div className="us-auth-frame">
          <div className="us-auth-brand">
            <h1 id={titleId}>
              Publish with
              <span className="us-auth-title-mark">intent.</span>
            </h1>
            <p className="us-auth-lede">
              The studio is where the archive is kept: publish works, arrange their photos,
              group collections and carry a backup of everything.
            </p>
            <ul className="us-auth-points" aria-label="Studio tools">
              <li>
                <span aria-hidden="true">
                  <ImageIcon />
                </span>
                Works, photos and cover order
              </li>
              <li>
                <span aria-hidden="true">
                  <TagIcon />
                </span>
                Collections and their public pages
              </li>
              <li>
                <span aria-hidden="true">
                  <ShieldIcon />
                </span>
                Full archive backup and restore
              </li>
            </ul>
          </div>

          <div className="us-auth-panel" aria-labelledby={panelTitleId}>
            <div className="us-auth-panel-head">
              <span className="us-auth-lock" aria-hidden="true">
                <LockIcon />
              </span>
              <div>
                <h2 id={panelTitleId}>Admin sign in</h2>
                <p>Use the admin password for this archive to open the studio.</p>
              </div>
            </div>

            {notice ? (
              <p id={noticeId} className="us-auth-notice" role="status">
                {notice}
              </p>
            ) : null}

            <form className="us-auth-form" onSubmit={handleSubmit} noValidate>
              <div className="us-auth-field">
                <label htmlFor={passwordId}>Admin password</label>
                <div className="us-auth-password">
                  <input
                    ref={inputRef}
                    id={passwordId}
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    spellCheck={false}
                    autoCapitalize="none"
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value);
                      if (error) setError(null);
                    }}
                    disabled={submitting}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={describedBy || undefined}
                    placeholder="Enter admin password"
                  />
                  <button
                    type="button"
                    className="us-auth-reveal"
                    onClick={() => setShowPassword((current) => !current)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    aria-pressed={showPassword}
                    disabled={submitting}
                  >
                    <span aria-hidden="true">{showPassword ? <EyeOffIcon /> : <EyeIcon />}</span>
                    <span>{showPassword ? "Hide" : "Show"}</span>
                  </button>
                </div>
                <p id={passwordHelpId} className="us-auth-help">
                  Never stored in this browser; sent only to this archive’s server.
                </p>
              </div>

              <label className="us-auth-remember">
                <input
                  type="checkbox"
                  name="remember"
                  checked={remember}
                  onChange={(event) => setRemember(event.target.checked)}
                  disabled={submitting}
                />
                <span>
                  <strong>Keep me signed in for 7 days</strong>
                  <small>Otherwise this browser signs out after 12 hours.</small>
                </span>
              </label>

              {error ? (
                <p id={errorId} className="us-auth-error" role="alert">
                  {error}
                </p>
              ) : null}

              <button
                type="submit"
                className="u-btn u-btn-primary us-auth-submit"
                disabled={submitting}
                aria-busy={submitting}
              >
                {submitting ? (
                  <>
                    <span className="us-auth-spinner" aria-hidden="true" />
                    Signing in…
                  </>
                ) : (
                  "Sign in to studio"
                )}
              </button>
            </form>

            <p className="us-auth-foot">
              <Link to="/">Back to public archive</Link>
              <span aria-hidden="true">·</span>
              <span>Protected by an HttpOnly session cookie.</span>
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
