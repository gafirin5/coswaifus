import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  CheckIcon,
  ChevronRightIcon,
  EyeIcon,
  HeartIcon,
  LockIcon,
  LogoutIcon,
  MailIcon,
  ShieldIcon,
  TagIcon,
  CoswaifusMark,
  UserIcon,
} from "./ArchiveIcons";
import { login, logout, useSession } from "./archiveStore";
import "../styles/archive-detail.css";

const AUTH_POINTS = [
  {
    icon: <HeartIcon />,
    text: "Save collections and keep a private favorites shelf.",
  },
  {
    icon: <TagIcon />,
    text: "Filter by tier and follow the creators you return to.",
  },
  {
    icon: <LockIcon />,
    text: "18+ only. Fictional character works, never real people.",
  },
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 6;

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

/* Only allow same-origin internal paths as a redirect target. */
function safeNext(raw: string | null): string {
  if (!raw) return "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return "/";
  }
  return raw;
}

interface FieldErrors {
  email?: string;
  password?: string;
}

export default function LoginPage() {
  const session = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));

  const emailId = useId();
  const passwordId = useId();
  const emailErrorId = useId();
  const passwordErrorId = useId();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [remember, setRemember] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);

  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<number | null>(null);
  const transientRef = useRef(false);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  /* When "keep me signed in" is off, end the demo session as the tab closes. */
  useEffect(() => {
    function endTransientSession() {
      if (transientRef.current) logout();
    }
    window.addEventListener("pagehide", endTransientSession);
    return () => window.removeEventListener("pagehide", endTransientSession);
  }, []);

  function validate(): FieldErrors {
    const nextErrors: FieldErrors = {};
    const trimmed = email.trim();
    if (!trimmed) {
      nextErrors.email = "Enter your email address.";
    } else if (!EMAIL_RE.test(trimmed)) {
      nextErrors.email = "That email doesn’t look right. Use a name@domain format.";
    }
    if (!password) {
      nextErrors.password = "Enter a password.";
    } else if (password.length < MIN_PASSWORD) {
      nextErrors.password = `Use at least ${MIN_PASSWORD} characters.`;
    }
    return nextErrors;
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    const nextErrors = validate();
    setErrors(nextErrors);
    if (nextErrors.email) {
      emailRef.current?.focus();
      return;
    }
    if (nextErrors.password) {
      passwordRef.current?.focus();
      return;
    }

    setSubmitting(true);
    timerRef.current = window.setTimeout(() => {
      const created = login(email.trim(), name.trim() || undefined);
      setSubmitting(false);
      if (!created) {
        setErrors({ email: "That email can’t be used. Check the format and try again." });
        emailRef.current?.focus();
        return;
      }
      transientRef.current = !remember;
      /* Hold on the form briefly so the store's "signed in" toast is seen
         before the route changes. */
      timerRef.current = window.setTimeout(() => {
        navigate(next, { replace: true });
      }, 650);
    }, 450);
  }

  function handleLogout() {
    logout();
  }

  return (
    <div className="ud-simple u-shell">
      <nav className="ud-crumbs" aria-label="Breadcrumb">
        <Link to="/">Archive</Link>
        <ChevronRightIcon className="ud-crumb-sep" />
        <span aria-current="page">Login</span>
      </nav>

      <div className="ud-auth">
        <section className="ud-auth-aside" aria-labelledby="ud-login-title">
          <div className="u-brand u-login-brand">
            <CoswaifusMark className="u-brand-mark" />
            <span className="u-brand-word">COSWAIFUS</span>
            <span className="u-brand-sub">Archive</span>
          </div>
          <h1 id="ud-login-title">
            {session ? "You’re back in the archive" : "Step back into the archive"}
          </h1>
          <p>
            {session
              ? "Your demo session is active. Favorites are kept locally in this browser and stay put until you sign out."
              : "A session keeps your saved works, tier filters, and followed creators together in one quiet, dark shelf."}
          </p>
          <ul className="ud-auth-points">
            {AUTH_POINTS.map((point) => (
              <li key={point.text}>
                {point.icon}
                <span>{point.text}</span>
              </li>
            ))}
          </ul>
        </section>

        {session ? (
          <SignedInCard
            name={session.name}
            email={session.email}
            onLogout={handleLogout}
          />
        ) : (
          <section className="ud-auth-card" aria-labelledby="ud-signin-title">
            <h2 id="ud-signin-title">
              <span className="ud-demo-badge">Demo sign-in</span>
              Local demo sign-in
            </h2>
            <p>
              Enter any email and a password of {MIN_PASSWORD}+ characters to open a local demo
              session. Nothing is created on a server.
            </p>

            <div className="ud-notice">
              <ShieldIcon />
              <span>
                Demo only. This session lives in this browser, there is no server account, and no
                password is ever stored or sent. Publishing is separate — open the Studio and sign
                in with the archive’s admin password.
              </span>
            </div>

            <form onSubmit={handleSubmit} noValidate aria-busy={submitting}>
              <div className="ud-field">
                <label htmlFor={emailId}>Email</label>
                <div className="ud-input-wrap">
                  <MailIcon className="ud-input-icon" />
                  <input
                    id={emailId}
                    ref={emailRef}
                    type="email"
                    name="email"
                    autoComplete="email"
                    inputMode="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(event) => {
                      setEmail(event.target.value);
                      if (errors.email) setErrors((prev) => ({ ...prev, email: undefined }));
                    }}
                    aria-invalid={Boolean(errors.email)}
                    aria-describedby={errors.email ? emailErrorId : undefined}
                    disabled={submitting}
                    required
                  />
                </div>
                {errors.email ? (
                  <span className="ud-field-error" id={emailErrorId} role="alert">
                    {errors.email}
                  </span>
                ) : null}
              </div>

              <div className="ud-field">
                <label htmlFor={passwordId}>Password</label>
                <div className="ud-input-wrap">
                  <LockIcon className="ud-input-icon" />
                  <input
                    id={passwordId}
                    ref={passwordRef}
                    type={showPassword ? "text" : "password"}
                    name="password"
                    autoComplete="current-password"
                    placeholder={`At least ${MIN_PASSWORD} characters`}
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value);
                      if (errors.password) setErrors((prev) => ({ ...prev, password: undefined }));
                    }}
                    aria-invalid={Boolean(errors.password)}
                    aria-describedby={errors.password ? passwordErrorId : undefined}
                    disabled={submitting}
                    required
                  />
                  <button
                    type="button"
                    className="ud-input-toggle"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    aria-pressed={showPassword}
                    onClick={() => setShowPassword((value) => !value)}
                    disabled={submitting}
                  >
                    {showPassword ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                </div>
                {errors.password ? (
                  <span className="ud-field-error" id={passwordErrorId} role="alert">
                    {errors.password}
                  </span>
                ) : null}
              </div>

              <div className="ud-field">
                <label htmlFor="ud-name">
                  Display name <span className="ud-field-optional">(optional)</span>
                </label>
                <div className="ud-input-wrap">
                  <UserIcon className="ud-input-icon" />
                  <input
                    id="ud-name"
                    type="text"
                    name="name"
                    autoComplete="nickname"
                    placeholder="Shown in the header"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    disabled={submitting}
                  />
                </div>
              </div>

              <div className="ud-auth-row">
                <label className="ud-check">
                  <input
                    type="checkbox"
                    name="remember"
                    checked={remember}
                    onChange={(event) => setRemember(event.target.checked)}
                    disabled={submitting}
                  />
                  Keep me signed in
                </label>
                <span className="ud-check-note">
                  {remember ? "Saved on this device" : "Ends when this tab closes"}
                </span>
              </div>

              <button
                type="submit"
                className="u-btn u-btn-primary ud-auth-submit"
                disabled={submitting}
                aria-live="polite"
              >
                {submitting ? (
                  <>
                    <span className="ud-spinner" aria-hidden="true" />
                    Signing in…
                  </>
                ) : (
                  <>
                    Continue
                    <ChevronRightIcon />
                  </>
                )}
              </button>

              {Object.keys(errors).length > 0 ? (
                <p className="ud-form-status" role="status">
                  Check the highlighted field{Object.keys(errors).length > 1 ? "s" : ""} above.
                </p>
              ) : null}
            </form>

            <p className="ud-auth-foot">
              No account yet? <Link to="/">Browse first</Link> — this demo sign-in is optional.
              Publishing is separate: <Link to="/studio">open the Studio</Link> with the admin
              password.
            </p>
          </section>
        )}
      </div>
    </div>
  );
}

function SignedInCard({
  name,
  email,
  onLogout,
}: {
  name: string;
  email: string;
  onLogout: () => void;
}) {
  return (
    <section className="ud-auth-card ud-signedin" aria-labelledby="ud-signedin-title">
      <span className="ud-signedin-badge">
        <CheckIcon />
        Demo session
      </span>
      <h2 id="ud-signedin-title">Welcome, {name}</h2>
      <p>
        You’re signed in to this browser’s local demo session. Nothing is sent to a server, and this
        is not an admin sign-in.
      </p>

      <dl className="ud-signedin-meta">
        <div>
          <dt>Email</dt>
          <dd>{email}</dd>
        </div>
        <div>
          <dt>Session</dt>
          <dd>Local demo</dd>
        </div>
        <div>
          <dt>Stored</dt>
          <dd>In this browser</dd>
        </div>
      </dl>

      <div className="ud-signedin-actions">
        <Link to="/" className="u-btn u-btn-primary">
          Return to the archive
          <ChevronRightIcon />
        </Link>
        <Link to="/favorites" className="u-btn u-btn-ghost">
          <HeartIcon />
          Your favorites
        </Link>
        <Link to="/studio" className="u-btn u-btn-ghost">
          <ShieldIcon />
          Open Studio
        </Link>
      </div>

      <p className="ud-auth-foot">
        The Studio is separate: it asks for the archive’s admin password, not this demo session.
      </p>

      <button type="button" className="u-btn u-btn-ghost ud-signedin-logout" onClick={onLogout}>
        <LogoutIcon />
        Log out
      </button>

      <p className="ud-auth-foot">Signed in automatically until you log out or clear this browser.</p>
    </section>
  );
}
