import { Link } from "react-router-dom";

export default function NotFoundPage() {
  return (
    <div className="page-shell empty-state">
      <p className="eyebrow">404</p>
      <h1>This page is not part of the demo</h1>
      <p className="is-dim">
        Try the <Link to="/">catalog</Link> or the <Link to="/e/neon-city">embed player</Link>.
      </p>
    </div>
  );
}
