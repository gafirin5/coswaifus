import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { Logo } from "../components/SiteHeader";
import { ArrowLeftIcon } from "../components/icons";
import { ShieldIcon } from "./icons";
import { DEMO_CREDENTIALS } from "./seed";
import { signIn, useSession } from "./store";

export default function AdminLoginPage() {
  const session = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState(DEMO_CREDENTIALS.email);
  const [password, setPassword] = useState(DEMO_CREDENTIALS.password);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const from =
    (location.state as { from?: string } | null)?.from &&
    (location.state as { from?: string }).from !== "/admin/login"
      ? (location.state as { from?: string }).from
      : "/admin";

  if (session) return <Navigate to={from ?? "/admin"} replace />;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    window.setTimeout(() => {
      const result = signIn(email, password);
      setBusy(false);
      if (!result.ok) {
        setError(result.error ?? "Could not sign in");
        return;
      }
      navigate(from ?? "/admin", { replace: true });
    }, 350);
  };

  const fillDemo = () => {
    setEmail(DEMO_CREDENTIALS.email);
    setPassword(DEMO_CREDENTIALS.password);
    setError(null);
  };

  return (
    <div className="adm-login">
      <div className="adm-login-glow" aria-hidden="true" />
      <div className="adm-login-card">
        <div className="adm-login-head">
          <Link to="/" className="adm-login-brand" aria-label="Back to DemoTube">
            <Logo />
          </Link>
          <span className="adm-login-badge">
            <ShieldIcon /> Admin
          </span>
        </div>

        <h1>Sign in to the admin panel</h1>
        <p className="adm-login-sub">
          This is a demo-only console. No real accounts exist and nothing leaves this browser.
        </p>

        <div className="adm-demo-creds" data-testid="demo-credentials">
          <span className="adm-demo-creds-title">Demo credentials</span>
          <dl>
            <div>
              <dt>Email</dt>
              <dd>
                <code>{DEMO_CREDENTIALS.email}</code>
              </dd>
            </div>
            <div>
              <dt>Password</dt>
              <dd>
                <code>{DEMO_CREDENTIALS.password}</code>
              </dd>
            </div>
          </dl>
          <button type="button" className="adm-btn is-small is-ghost" onClick={fillDemo}>
            Fill credentials
          </button>
        </div>

        <form className="adm-login-form" onSubmit={onSubmit} noValidate>
          <label className="adm-field">
            <span className="adm-field-label">Email</span>
            <input
              type="email"
              name="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="admin@demotube.demo"
              required
            />
          </label>
          <label className="adm-field">
            <span className="adm-field-label">Password</span>
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="••••••••"
              required
            />
          </label>
          {error ? (
            <p className="adm-form-error" role="alert">
              {error}
            </p>
          ) : null}
          <button type="submit" className="adm-btn is-primary is-block" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>

        <Link to="/" className="adm-login-back">
          <ArrowLeftIcon />
          Back to the public site
        </Link>
      </div>
    </div>
  );
}
