import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronRightIcon,
  DocIcon,
  ImageIcon,
  MailIcon,
  ShieldIcon,
  SparklesIcon,
  UsersIcon,
} from "./ArchiveIcons";
import { SkeletonLine } from "./ArchiveBits";
import { useCatalog, useSession, login, pushToast } from "./archiveStore";
import "../styles/archive.css";

/* ------------------------------------------------------------------ */
/* Shared frame                                                       */
/* ------------------------------------------------------------------ */

function InfoShell({
  breadcrumb,
  title,
  lede,
  aside,
  children,
}: {
  breadcrumb: string;
  title: string;
  lede: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="u-directory u-shell">
      <nav className="u-dcrumbs" aria-label="Breadcrumb">
        <Link to="/">Archive</Link>
        <ChevronRightIcon className="u-crumb-sep" />
        <span aria-current="page">{breadcrumb}</span>
      </nav>

      <header className="u-dir-hero">
        <div className="u-dir-hero-main">
          <h1 className="u-dir-title">{title}</h1>
          <p className="u-dir-lede">{lede}</p>
        </div>
        {aside ? <div className="u-dir-hero-aside">{aside}</div> : null}
      </header>

      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* About / info                                                       */
/* ------------------------------------------------------------------ */

const INFO_PRINCIPLES = [
  {
    icon: <ImageIcon />,
    title: "Structure before inventory",
    text: "Every plate, filter and stat has a home before a single work is published, so the archive reads well at zero.",
  },
  {
    icon: <UsersIcon />,
    title: "Fictional cast only",
    text: "The index is for fictional character works. No real people are depicted, and no scraped names or media ever appear.",
  },
  {
    icon: <ShieldIcon />,
    title: "Tiered, plainly",
    text: "Works are grouped into three neutral tiers. Labels describe intensity, never identity, and nothing is hidden behind a claim.",
  },
];

export function ArchiveInfoPage() {
  const catalog = useCatalog();
  const session = useSession();
  const [email, setEmail] = useState(session?.email ?? "");

  function handleSubscribe(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = login(email);
    if (!result) {
      pushToast("error", "Enter a valid email to follow the archive.");
      return;
    }
    pushToast("success", "You are on the list. This is a local demo sign-in.");
  }

  return (
    <InfoShell
      breadcrumb="About"
      title="An archive treated like a printed index"
      lede="Coswaifus is a dark, editorial gallery shell for fictional character works. It is a UI prototype: the structure is real, the content is intentionally empty."
      aside={
        <div className="u-dir-card">
          <span className="u-dir-card-label">Status</span>
          <span className="u-dir-card-value">
            <span className="u-dot u-dot-sage" aria-hidden="true" />
            Prototype
          </span>
          <span className="u-dir-card-label">Works indexed</span>
          <span className="u-dir-card-value">{String(catalog.works.length).padStart(3, "0")}</span>
          <span className="u-dir-card-label">License</span>
          <span className="u-dir-card-value">18+ fiction only</span>
        </div>
      }
    >
      <section className="u-dir-section" aria-labelledby="u-info-principles">
        <h2 id="u-info-principles" className="u-dir-section-title">
          What this is
        </h2>
        <ul className="u-principles">
          {INFO_PRINCIPLES.map((item) => (
            <li key={item.title} className="u-principle">
              <div className="u-principle-head">
                <span className="u-principle-icon" aria-hidden="true">
                  {item.icon}
                </span>
                <h3 className="u-principle-title">{item.title}</h3>
              </div>
              <p className="u-principle-text">{item.text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="u-dir-section" aria-labelledby="u-info-list">
        <h2 id="u-info-list" className="u-dir-section-title">
          Follow the archive
        </h2>
        <div className="u-signup">
          <div className="u-signup-copy">
            <h3>Get a note when the first collection opens</h3>
            <p>
              One quiet email when works go live. This is a local demo form: your address is kept
              in this browser only.
            </p>
          </div>
          <form className="u-signup-form" onSubmit={handleSubscribe}>
            <label className="u-field">
              <span>Email</span>
              <input
                type="email"
                name="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </label>
            <button type="submit" className="u-btn u-btn-primary">
              <MailIcon />
              Notify me
            </button>
          </form>
        </div>
      </section>

      <section className="u-dir-section" aria-labelledby="u-info-roadmap">
        <h2 id="u-info-roadmap" className="u-dir-section-title">
          Roadmap
        </h2>
        <ol className="u-roadmap">
          {[
            "Index and tier filters",
            "Collection viewer",
            "Favorites shelf",
            "Creator directory",
            "Submissions",
          ].map((step, index) => (
            <li key={step} className="u-roadmap-item">
              <span className={`u-roadmap-dot${index === 0 ? " is-done" : ""}`} aria-hidden="true">
                {index === 0 ? <CheckIcon /> : null}
              </span>
              <span className="u-roadmap-text">{step}</span>
              <span className="u-roadmap-state">
                {index === 0 ? "Live" : index < 3 ? "In build" : "Planned"}
              </span>
            </li>
          ))}
        </ol>
      </section>
    </InfoShell>
  );
}

/* ------------------------------------------------------------------ */
/* Terms of use                                                       */
/* ------------------------------------------------------------------ */

const TOS_SECTIONS = [
  {
    title: "Adults only",
    body: "Coswaifus is an 18+ archive for fictional character works. By continuing you confirm you are of legal adult age where you live.",
  },
  {
    title: "Fictional content",
    body: "Every entry depicts fictional characters. No real person is portrayed, named, or implied. Placeholder copy and gradients stand in for media until a real catalog exists.",
  },
  {
    title: "No redistribution",
    body: "This prototype ships no third-party media. Covers are drawn with CSS gradients; nothing is hotlinked, scraped, or reproduced from another site.",
  },
  {
    title: "Privacy",
    body: "This is a UI prototype with no backend. Favorites and the demo sign-in are stored in your own browser's local storage and never leave the device.",
  },
];

export function ArchiveTosPage() {
  return (
    <InfoShell
      breadcrumb="Terms"
      title="Terms of use"
      lede="A short, plain-language summary of how this prototype works. These are placeholder terms for a UI shell, not a legal contract."
      aside={
        <div className="u-dir-card">
          <span className="u-dir-card-label">Version</span>
          <span className="u-dir-card-value">Draft</span>
          <span className="u-dir-card-label">Last revised</span>
          <span className="u-dir-card-value">2026</span>
        </div>
      }
    >
      <div className="u-tos">
        <ol className="u-tos-list">
          {TOS_SECTIONS.map((section, index) => (
            <li key={section.title} className="u-tos-item">
              <span className="u-tos-num" aria-hidden="true">
                {String(index + 1).padStart(2, "0")}
              </span>
              <div>
                <h2 className="u-tos-title">{section.title}</h2>
                <p className="u-tos-body">{section.body}</p>
              </div>
            </li>
          ))}
        </ol>
        <aside className="u-tos-aside" aria-label="Need help">
          <div className="u-tos-aside-head">
            <span className="u-tos-aside-icon" aria-hidden="true">
              <DocIcon />
            </span>
            <h2>Questions about the terms?</h2>
          </div>
          <p>The contact page reaches the archive team.</p>
          <Link to="/contact" className="u-btn u-btn-ghost">
            Contact us
            <ArrowUpRightIcon />
          </Link>
        </aside>
      </div>
    </InfoShell>
  );
}

/* ------------------------------------------------------------------ */
/* Contact                                                            */
/* ------------------------------------------------------------------ */

const CONTACT_TOPICS = [
  "Report a broken page",
  "Ask about submitting work",
  "Creator onboarding",
  "Something else",
];

export function ArchiveContactPage() {
  const [topic, setTopic] = useState(CONTACT_TOPICS[0]);
  const [status, setStatus] = useState("");

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("Message captured locally. This preview has no backend, so nothing was sent.");
    pushToast("info", "Message saved locally. No backend in this preview.");
  }

  return (
    <InfoShell
      breadcrumb="Contact"
      title="Contact the archive"
      lede="Send a note to the team behind Coswaifus. This form is a placeholder: submissions stay in your browser and nothing is transmitted."
      aside={
        <div className="u-dir-card">
          <span className="u-dir-card-label">Response time</span>
          <span className="u-dir-card-value">Demo only</span>
          <span className="u-dir-card-label">Backend</span>
          <span className="u-dir-card-value">None</span>
        </div>
      }
    >
      <div className="u-contact">
        <form className="u-contact-form" onSubmit={handleSubmit} aria-labelledby="u-contact-form-title">
          <h2 id="u-contact-form-title" className="u-dir-section-title">
            Send a message
          </h2>

          <label className="u-field">
            <span>Name</span>
            <input type="text" name="name" autoComplete="name" placeholder="Your name" required />
          </label>
          <label className="u-field">
            <span>Email</span>
            <input
              type="email"
              name="email"
              autoComplete="email"
              placeholder="you@example.com"
              required
            />
          </label>
          <label className="u-field">
            <span>Topic</span>
            <select value={topic} onChange={(event) => setTopic(event.target.value)}>
              {CONTACT_TOPICS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
          <label className="u-field">
            <span>Message</span>
            <textarea
              name="message"
              rows={5}
              placeholder="Tell us what you need."
              required
            />
          </label>

          <button type="submit" className="u-btn u-btn-primary">
            <MailIcon />
            Send message
          </button>
          <p className="u-form-status" role="status">
            {status}
          </p>
        </form>

        <aside className="u-contact-aside" aria-label="Other ways to reach us">
          <div className="u-contact-card">
            <div className="u-contact-head">
              <span className="u-contact-icon" aria-hidden="true">
                <MailIcon />
              </span>
              <h2>By email</h2>
            </div>
            <p>hello@coswaifus.example (placeholder address, not monitored)</p>
          </div>
          <div className="u-contact-card">
            <div className="u-contact-head">
              <span className="u-contact-icon" aria-hidden="true">
                <ShieldIcon />
              </span>
              <h2>Safety reports</h2>
            </div>
            <p>Report content that depicts real people, or anything outside the 18+ fiction scope.</p>
          </div>
          <div className="u-contact-card">
            <div className="u-contact-head">
              <span className="u-contact-icon" aria-hidden="true">
                <SparklesIcon />
              </span>
              <h2>Creators</h2>
            </div>
            <p>Interested in a cosplayer profile? Mention it in your message and we will follow up.</p>
          </div>
          <div className="u-contact-placeholder" aria-hidden="true">
            <SkeletonLine width={82} />
            <SkeletonLine width={64} />
            <SkeletonLine width={74} />
          </div>
        </aside>
      </div>
    </InfoShell>
  );
}
