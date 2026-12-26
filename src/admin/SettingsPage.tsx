import { useEffect, useState } from "react";
import { AdminPageHeader } from "./AdminLayout";
import { resetAdminState, saveSettings, useAdminState } from "./store";
import { DEFAULT_SETTINGS } from "./seed";
import type { SiteSettings, VideoStatus } from "./types";
import { Badge, ConfirmDialog, DemoTag, Toggle } from "./ui";

const ACCENTS = ["#8b5cf6", "#22d3ee", "#34d399", "#fb7185", "#fbbf24", "#60a5fa"];

export default function SettingsPage() {
  const { state } = useAdminState();
  const [draft, setDraft] = useState<SiteSettings | null>(null);
  const [status, setStatus] = useState<"idle" | "saved" | "reset" | "cleared">("idle");
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (state && !draft) setDraft(state.settings);
  }, [state, draft]);

  useEffect(() => {
    if (status === "idle") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2800);
    return () => window.clearTimeout(timer);
  }, [status]);

  if (!state || !draft) {
    return (
      <div className="adm-page">
        <p className="status-line">Loading settings…</p>
      </div>
    );
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(state.settings);
  const set = <K extends keyof SiteSettings>(key: K, value: SiteSettings[K]) =>
    setDraft((previous) => (previous ? { ...previous, [key]: value } : previous));

  const onSave = () => {
    saveSettings(draft);
    setStatus("saved");
  };

  const onReset = () => {
    setDraft({ ...DEFAULT_SETTINGS });
    setStatus("reset");
  };

  return (
    <div className="adm-page">
      <AdminPageHeader
        eyebrow="Configuration"
        title="Settings"
        description="Branding, playback toggles and upload defaults. Saved locally in this browser."
        actions={<DemoTag />}
      />

      {status !== "idle" ? (
        <div className="adm-toast is-green" role="status" data-testid="settings-feedback">
          {status === "saved"
            ? "Settings saved to this browser."
            : status === "reset"
              ? "Restored the form to defaults — press Save to apply."
              : "Demo data cleared. Public catalog reseeded."}
        </div>
      ) : null}

      <div className="adm-settings">
        <section className="adm-card adm-pad">
          <h2 className="adm-card-title">Branding</h2>
          <label className="adm-field">
            <span className="adm-field-label">Site name</span>
            <input
              type="text"
              name="siteName"
              value={draft.siteName}
              onChange={(event) => set("siteName", event.target.value)}
            />
          </label>
          <label className="adm-field">
            <span className="adm-field-label">Tagline</span>
            <input
              type="text"
              name="tagline"
              value={draft.tagline}
              onChange={(event) => set("tagline", event.target.value)}
            />
          </label>
          <div className="adm-field">
            <span className="adm-field-label">Accent color</span>
            <div className="adm-swatches">
              {ACCENTS.map((color) => (
                <button
                  key={color}
                  type="button"
                  className={`adm-swatch${draft.accent === color ? " is-active" : ""}`}
                  style={{ background: color }}
                  aria-label={`Accent ${color}`}
                  aria-pressed={draft.accent === color}
                  onClick={() => set("accent", color)}
                />
              ))}
              <label className="adm-swatch-custom">
                <input
                  type="color"
                  value={draft.accent}
                  onChange={(event) => set("accent", event.target.value)}
                  aria-label="Custom accent color"
                />
              </label>
              <code>{draft.accent}</code>
            </div>
          </div>
          <div className="adm-preview-banner" style={{ borderColor: draft.accent }}>
            <span className="adm-preview-mark" style={{ background: draft.accent }} />
            <div>
              <strong>{draft.siteName || "DemoTube"}</strong>
              <span className="is-dim">{draft.tagline || "No tagline set"}</span>
            </div>
          </div>
        </section>

        <section className="adm-card adm-pad">
          <h2 className="adm-card-title">Playback &amp; moderation</h2>
          <Toggle
            name="downloadsEnabled"
            label="Downloads enabled"
            description="Show the download menu on watch pages."
            checked={draft.downloadsEnabled}
            onChange={(value) => set("downloadsEnabled", value)}
          />
          <Toggle
            name="commentsEnabled"
            label="Comments enabled"
            description="Allow approved comments to appear on watch pages."
            checked={draft.commentsEnabled}
            onChange={(value) => set("commentsEnabled", value)}
          />
          <Toggle
            name="maintenance"
            label="Maintenance mode"
            description="Show a maintenance banner on the public site."
            checked={draft.maintenance}
            onChange={(value) => set("maintenance", value)}
          />
        </section>

        <section className="adm-card adm-pad">
          <h2 className="adm-card-title">Upload defaults</h2>
          <div className="adm-field-row">
            <label className="adm-field">
              <span className="adm-field-label">Default status</span>
              <select
                className="adm-select"
                name="defaultStatus"
                value={draft.defaultStatus}
                onChange={(event) => set("defaultStatus", event.target.value as VideoStatus)}
              >
                <option value="draft">draft</option>
                <option value="processing">processing</option>
                <option value="published">published</option>
              </select>
            </label>
            <label className="adm-field">
              <span className="adm-field-label">Default author</span>
              <input
                type="text"
                name="defaultAuthor"
                value={draft.defaultAuthor}
                onChange={(event) => set("defaultAuthor", event.target.value)}
              />
            </label>
          </div>
          <label className="adm-field">
            <span className="adm-field-label">Default tags</span>
            <input
              type="text"
              name="defaultTags"
              value={draft.defaultTags}
              onChange={(event) => set("defaultTags", event.target.value)}
            />
          </label>
        </section>

        <section className="adm-card adm-pad">
          <h2 className="adm-card-title">Demo data</h2>
          <p className="is-dim">
            This admin panel keeps all data in <code>localStorage</code>. Clear it to reseed the
            catalog from <code>/api/videos.json</code>.
          </p>
          <div className="adm-settings-actions">
            <button type="button" className="adm-btn is-danger" onClick={() => setConfirmClear(true)}>
              Clear demo data
            </button>
            <Badge tone="slate">localStorage only</Badge>
          </div>
        </section>
      </div>

      <div className={`adm-settings-bar${dirty ? " is-dirty" : ""}`}>
        <span>{dirty ? "You have unsaved changes." : "All changes saved."}</span>
        <div className="adm-settings-bar-actions">
          <button type="button" className="adm-btn is-ghost" onClick={onReset}>
            Reset to defaults
          </button>
          <button
            type="button"
            className="adm-btn is-primary"
            onClick={onSave}
            disabled={!dirty}
            data-testid="settings-save"
          >
            Save settings
          </button>
        </div>
      </div>

      {confirmClear ? (
        <ConfirmDialog
          title="Clear all demo data?"
          message={
            <p>
              Videos, users, comments, settings and activity are reset to the seed. This cannot be
              undone.
            </p>
          }
          confirmLabel="Clear data"
          danger
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => {
            resetAdminState();
            setDraft({ ...DEFAULT_SETTINGS });
            setConfirmClear(false);
            setStatus("cleared");
          }}
        />
      ) : null}
    </div>
  );
}
