import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArchiveApiError,
  createGatewayLink,
  deleteGatewayLink,
  getGatewayAdminState,
  listGatewayLinks,
  resetGatewayLinkClicks,
  updateGatewayLink,
  updateGatewaySettings,
  type GatewayAdminState,
  type GatewayLink,
  type GatewaySettings,
} from "../archiveApi";
import { pushToast } from "../archiveStore";
import { ConfirmDialog } from "./StudioDialog";
import { formatDateTime, type FailureHandler } from "./studioUtils";

const TARGET_SUGGESTIONS = ["TeraBox", "Gofile", "Mega", "Google Drive", "Pixeldrain"];

const AD_SLOTS: { key: keyof GatewaySettings; label: string; hint: string }[] = [
  { key: "ad_banner_160x600", label: "Banner 160×600", hint: "Skyscraper kiri (desktop)" },
  { key: "ad_banner_160x300", label: "Banner 160×300", hint: "Skyscraper kanan (desktop)" },
  { key: "ad_banner_728x90", label: "Banner 728×90", hint: "Leaderboard atas" },
  { key: "ad_banner_468x60", label: "Banner 468×60", hint: "Banner inline" },
  { key: "ad_banner_300x250", label: "Banner 300×250", hint: "Medium rectangle" },
  { key: "ad_banner_320x50", label: "Banner 320×50", hint: "Banner mobile" },
  { key: "ad_native", label: "Native Ads", hint: "URL script Adsterra Native" },
  { key: "ad_social_bar", label: "Social Bar", hint: "URL script Adsterra Social Bar" },
];

function LinkIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1.5 1.5" />
      <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1.5-1.5" />
    </svg>
  );
}
function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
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
function ArrowUpRightIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 17 17 7M9 7h8v8" />
    </svg>
  );
}

function errorMessage(err: unknown): string {
  if (err instanceof ArchiveApiError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return "Terjadi kesalahan. Coba lagi.";
}

function slugPreview(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 8);
}

interface LinkFormValues {
  destination_url: string;
  target_label: string;
  slug?: string;
  is_active: boolean;
  vip_direct_url: string;
}

function LinkForm({
  mode,
  initial,
  baseUrl,
  onSaved,
  onDeleted,
  onFailure,
}: {
  mode: "create" | "edit";
  initial?: GatewayLink;
  baseUrl: string;
  onSaved: (link: GatewayLink) => void;
  onDeleted?: () => void;
  onFailure: FailureHandler;
}) {
  const uid = useId();
  const [destinationUrl, setDestinationUrl] = useState(initial?.destination_url ?? "");
  const [targetLabel, setTargetLabel] = useState(initial?.target_label ?? "");
  const [slug, setSlug] = useState(initial?.slug ?? "");
  const [isActive, setIsActive] = useState(initial ? initial.is_active : true);
  const [vipUrl, setVipUrl] = useState(initial?.vip_direct_url ?? "");
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);

  const destinationId = `${uid}-destination`;
  const labelId = `${uid}-label`;
  const slugId = `${uid}-slug`;
  const vipId = `${uid}-vip`;
  const activeId = `${uid}-active`;

  const gatewayUrl = initial ? `${baseUrl}/${initial.slug}` : "";

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const destination = destinationUrl.trim();
    if (!/^https?:\/\//i.test(destination)) {
      setFieldError("URL tujuan harus diawali http:// atau https://");
      urlRef.current?.focus();
      return;
    }
    setFieldError(null);
    setError(null);
    setBusy(true);
    try {
      const values: LinkFormValues = {
        destination_url: destination,
        target_label: targetLabel.trim(),
        is_active: isActive,
        vip_direct_url: vipUrl.trim(),
      };
      let saved: GatewayLink;
      if (mode === "create") {
        const manualSlug = slugPreview(slug);
        if (manualSlug && !/^[a-z0-9]{6,8}$/.test(manualSlug)) {
          setFieldError("Slug harus 6–8 karakter huruf kecil/angka (atau kosongkan untuk dibuat otomatis).");
          return;
        }
        saved = await createGatewayLink({
          ...values,
          ...(manualSlug ? { slug: manualSlug } : {}),
        });
        pushToast("success", `Tautan /${saved.slug} dibuat.`);
      } else if (initial) {
        saved = await updateGatewayLink(initial.slug, {
          destination_url: values.destination_url,
          target_label: values.target_label,
          is_active: values.is_active,
          vip_direct_url: values.vip_direct_url || null,
        });
        pushToast("success", `Tautan /${initial.slug} disimpan.`);
      } else {
        return;
      }
      onSaved(saved);
    } catch (err) {
      onFailure(err, () => undefined, setError);
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy() {
    if (!gatewayUrl) return;
    try {
      await navigator.clipboard.writeText(gatewayUrl);
      pushToast("success", "URL gateway disalin.");
    } catch {
      pushToast("error", "Gagal menyalin URL.");
    }
  }

  async function handleResetClicks() {
    if (!initial || resetting) return;
    setResetting(true);
    setError(null);
    try {
      const updated = await resetGatewayLinkClicks(initial.slug);
      pushToast("success", `Jumlah klik /${initial.slug} direset.`);
      onSaved(updated);
    } catch (err) {
      onFailure(err, () => void handleResetClicks(), setError);
    } finally {
      setResetting(false);
    }
  }

  async function handleDelete() {
    if (!initial) return;
    setConfirmDelete(false);
    setBusy(true);
    setError(null);
    try {
      await deleteGatewayLink(initial.slug);
      pushToast("success", `Tautan /${initial.slug} dihapus.`);
      onDeleted?.();
    } catch (err) {
      onFailure(err, () => undefined, setError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="us-panel" aria-labelledby={`${uid}-heading`}>
      <div className="us-panel-head">
        <div>
          <h2 id={`${uid}-heading`}>
            {mode === "create" ? "Tautan baru" : `Edit tautan /${initial?.slug ?? ""}`}
          </h2>
          <p className="us-panel-sub">
            {mode === "create"
              ? "Slug 6–8 karakter dibuat otomatis bila dikosongkan."
              : `Dibuat ${formatDateTime(initial?.created_at)} · ${initial?.click_count ?? 0} klik`}
          </p>
        </div>
        {mode === "edit" && gatewayUrl ? (
          <div className="us-head-actions">
            <a
              href={gatewayUrl}
              target="_blank"
              rel="noreferrer"
              className="u-btn u-btn-ghost us-btn-sm"
            >
              <ArrowUpRightIcon />
              Buka gateway
            </a>
          </div>
        ) : null}
      </div>

      <form className="us-form" onSubmit={handleSubmit} noValidate>
        <div className="us-form-grid">
          <div className="us-field us-field-full">
            <label htmlFor={destinationId}>URL tujuan (rahasia)</label>
            <input
              ref={urlRef}
              id={destinationId}
              type="url"
              value={destinationUrl}
              onChange={(event) => setDestinationUrl(event.target.value)}
              placeholder="https://terabox.com/s/..."
              autoComplete="off"
              required
              disabled={busy}
              aria-invalid={fieldError ? true : undefined}
              aria-describedby={fieldError ? `${destinationId}-err` : `${destinationId}-help`}
            />
            {fieldError ? (
              <em id={`${destinationId}-err`} className="us-field-error">
                {fieldError}
              </em>
            ) : (
              <em id={`${destinationId}-help`} className="us-field-help">
                Tidak pernah dikirim ke halaman publik sebelum verifikasi captcha berhasil.
              </em>
            )}
          </div>

          <div className="us-field">
            <label htmlFor={labelId}>Label tujuan</label>
            <input
              id={labelId}
              type="text"
              value={targetLabel}
              onChange={(event) => setTargetLabel(event.target.value)}
              list={`${labelId}-list`}
              maxLength={40}
              placeholder="TeraBox"
              autoComplete="off"
              disabled={busy}
            />
            <datalist id={`${labelId}-list`}>
              {TARGET_SUGGESTIONS.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          </div>

          <div className="us-field">
            <label htmlFor={slugId}>Slug {mode === "create" ? "(opsional)" : ""}</label>
            <input
              id={slugId}
              type="text"
              value={slug}
              onChange={(event) => setSlug(slugPreview(event.target.value))}
              maxLength={8}
              placeholder="otomatis"
              autoComplete="off"
              disabled={busy || mode === "edit"}
              aria-describedby={`${slugId}-help`}
            />
            <em id={`${slugId}-help`} className="us-field-help">
              {mode === "create"
                ? "6–8 huruf kecil/angka. Kosongkan untuk dibuat otomatis."
                : `Gateway: ${gatewayUrl}`}
            </em>
          </div>

          <div className="us-field us-field-full">
            <label htmlFor={vipId}>URL langsung VIP (opsional)</label>
            <input
              id={vipId}
              type="url"
              value={vipUrl}
              onChange={(event) => setVipUrl(event.target.value)}
              placeholder="https://..."
              autoComplete="off"
              disabled={busy}
              aria-describedby={`${vipId}-help`}
            />
            <em id={`${vipId}-help`} className="us-field-help">
              Tujuan alternatif tanpa gateway untuk pengunjung VIP (hook ekstensi; kosongkan bila belum dipakai).
            </em>
          </div>

          <div className="us-field us-field-full">
            <label className="us-check" htmlFor={activeId}>
              <input
                id={activeId}
                type="checkbox"
                checked={isActive}
                onChange={(event) => setIsActive(event.target.checked)}
                disabled={busy}
              />
              <span>Aktif — tampilkan halaman gateway</span>
            </label>
          </div>
        </div>

        {error ? (
          <p className="us-form-error us-alert" role="alert">
            {error}
          </p>
        ) : null}

        <div className="us-form-actions">
          <button type="submit" className="u-btn u-btn-primary us-btn-sm" disabled={busy}>
            {busy ? "Menyimpan…" : mode === "create" ? "Buat tautan" : "Simpan perubahan"}
          </button>
          {mode === "edit" ? (
            <button
              type="button"
              className="u-btn u-btn-ghost us-btn-sm"
              onClick={() => void handleCopy()}
            >
              <CopyIcon />
              Salin URL gateway
            </button>
          ) : null}
          {mode === "edit" ? (
            <button
              type="button"
              className="u-btn u-btn-ghost us-btn-sm"
              onClick={() => void handleResetClicks()}
              disabled={busy || resetting || (initial?.click_count ?? 0) === 0}
            >
              {resetting ? "Mereset…" : "Reset klik"}
            </button>
          ) : null}
          {mode === "edit" && onDeleted ? (
            <button
              type="button"
              className="u-btn us-btn-danger us-btn-sm"
              onClick={() => setConfirmDelete(true)}
              disabled={busy}
            >
              Hapus tautan
            </button>
          ) : null}
        </div>
      </form>

      <ConfirmDialog
        open={confirmDelete}
        title="Hapus tautan?"
        body={
          <p>
            Tautan <code>/{initial?.slug}</code> akan dihapus permanen beserta statistik kliknya.
          </p>
        }
        confirmLabel="Hapus"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void handleDelete()}
      />
    </section>
  );
}

function SettingsForm({
  initial,
  captcha,
  onFailure,
}: {
  initial: GatewaySettings;
  captcha: GatewayAdminState["captcha"];
  onFailure: FailureHandler;
}) {
  const uid = useId();
  const [values, setValues] = useState<GatewaySettings>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    setValues(initial);
  }, [initial]);

  function setField<K extends keyof GatewaySettings>(key: K, value: string) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await updateGatewaySettings(values);
      setValues(saved);
      setSavedAt(Date.now());
      pushToast("success", "Pengaturan gateway disimpan.");
    } catch (err) {
      onFailure(err, () => undefined, setError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="us-panel" aria-labelledby={`${uid}-heading`}>
      <div className="us-panel-head">
        <div>
          <h2 id={`${uid}-heading`}>Pengaturan gateway &amp; iklan</h2>
          <p className="us-panel-sub">
            Smartlink popunder, slot iklan Adsterra, dan teks modal AdBlock. Semua kosong = slot
            iklan tidak dirender.
          </p>
        </div>
        <span className={`us-pill${captcha.devMode ? " is-warn" : ""}`}>
          {captcha.devMode ? "Captcha: mode pengembangan" : "Captcha: Turnstile aktif"}
        </span>
      </div>

      <form className="us-form" onSubmit={handleSubmit} noValidate>
        <div className="us-form-grid">
          <div className="us-field us-field-full">
            <label htmlFor={`${uid}-smartlinks`}>Smartlink URL (satu per baris)</label>
            <textarea
              id={`${uid}-smartlinks`}
              value={values.global_smartlink_url}
              onChange={(event) => setField("global_smartlink_url", event.target.value)}
              rows={4}
              placeholder={"https://smartlink-anda-1\nhttps://smartlink-anda-2"}
              disabled={busy}
              aria-describedby={`${uid}-smartlinks-help`}
            />
            <em id={`${uid}-smartlinks-help`} className="us-field-help">
              Dipilih acak saat tombol lanjut diklik (popunder). Dikirim lewat GET /api/settings.
            </em>
          </div>

          {AD_SLOTS.map((slot) => (
            <div className="us-field" key={slot.key}>
              <label htmlFor={`${uid}-${slot.key}`}>
                {slot.label} <span className="us-field-opt">{slot.hint}</span>
              </label>
              <input
                id={`${uid}-${slot.key}`}
                type="text"
                value={values[slot.key]}
                onChange={(event) => setField(slot.key, event.target.value)}
                placeholder="Kunci iklan atau URL script"
                autoComplete="off"
                disabled={busy}
              />
            </div>
          ))}

          <div className="us-field us-field-full">
            <label htmlFor={`${uid}-adblock`}>Teks modal AdBlock</label>
            <textarea
              id={`${uid}-adblock`}
              value={values.adblock_modal_text}
              onChange={(event) => setField("adblock_modal_text", event.target.value)}
              rows={3}
              maxLength={2000}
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
            {busy ? "Menyimpan…" : "Simpan pengaturan"}
          </button>
          {savedAt ? (
            <span className="us-field-help" aria-live="polite">
              Tersimpan {formatDateTime(savedAt)}
            </span>
          ) : null}
        </div>
      </form>
    </section>
  );
}

export default function GatewayLinksPanel({ onFailure }: { onFailure: FailureHandler }) {
  const [links, setLinks] = useState<GatewayLink[]>([]);
  const [adminState, setAdminState] = useState<GatewayAdminState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const baseUrl = useMemo(() => {
    if (adminState?.baseUrl) return adminState.baseUrl;
    if (typeof window !== "undefined") return window.location.origin;
    return "";
  }, [adminState]);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [nextLinks, nextState] = await Promise.all([
        listGatewayLinks(),
        getGatewayAdminState(),
      ]);
      setLinks(nextLinks);
      setAdminState(nextState);
    } catch (err) {
      if (err instanceof ArchiveApiError && err.status === 401) return;
      setLoadError(errorMessage(err));
      onFailure(err, () => void load(), setLoadError);
    } finally {
      setLoading(false);
    }
  }, [onFailure]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalClicks = useMemo(
    () => links.reduce((sum, link) => sum + (Number(link.click_count) || 0), 0),
    [links],
  );
  const activeCount = useMemo(() => links.filter((link) => link.is_active).length, [links]);
  const selected = links.find((link) => link.slug === selectedSlug) ?? null;

  useEffect(() => {
    if (selectedSlug && !links.some((link) => link.slug === selectedSlug)) {
      setSelectedSlug(null);
    }
  }, [links, selectedSlug]);

  function handleSaved(link: GatewayLink) {
    setLinks((current) => {
      const exists = current.some((item) => item.slug === link.slug);
      const next = exists
        ? current.map((item) => (item.slug === link.slug ? link : item))
        : [link, ...current];
      return [...next].sort((a, b) => b.created_at - a.created_at || a.slug.localeCompare(b.slug));
    });
    setCreating(false);
    setSelectedSlug(link.slug);
  }

  async function handleCopyLink(slug: string) {
    try {
      await navigator.clipboard.writeText(`${baseUrl}/${slug}`);
      pushToast("success", `URL /${slug} disalin.`);
    } catch {
      pushToast("error", "Gagal menyalin URL.");
    }
  }

  return (
    <div className="us-gateway" data-impeccable-ignore="first-viewport-column-overflow">
      <section className="us-panel us-gateway-summary" aria-label="Ringkasan gateway">
        <dl className="us-hero-stats us-gateway-stats">
          <div>
            <dt>Total tautan</dt>
            <dd>{links.length}</dd>
          </div>
          <div>
            <dt>Aktif</dt>
            <dd>{activeCount}</dd>
          </div>
          <div>
            <dt>Total klik</dt>
            <dd>{totalClicks.toLocaleString("id-ID")}</dd>
          </div>
        </dl>
        <p className="us-panel-sub us-gateway-base">
          Basis URL publik:{" "}
          <code>{baseUrl}</code>{" "}
          — atur lewat <code>GATEWAY_BASE_URL</code> bila gateway memakai domain terpisah.
        </p>
      </section>

      <div className="us-workspace">
        <section className="us-panel us-rail-panel" aria-labelledby="us-gateway-list-heading">
          <div className="us-panel-head">
            <div>
              <h2 id="us-gateway-list-heading">Gateway / Tautan</h2>
              <p className="us-panel-sub">
                {links.length} tautan · {totalClicks.toLocaleString("id-ID")} klik
              </p>
            </div>
            <button
              type="button"
              className="u-btn u-btn-primary us-btn-sm"
              onClick={() => {
                setCreating(true);
                setSelectedSlug(null);
              }}
            >
              <PlusIcon />
              Tautan baru
            </button>
          </div>

          {loading ? (
            <div className="us-empty us-empty-compact" role="status">
              <div>
                <h3>Memuat tautan…</h3>
                <p>Mengambil daftar tautan gateway dari server.</p>
              </div>
            </div>
          ) : loadError && links.length === 0 ? (
            <div className="us-empty us-empty-compact" role="alert">
              <div>
                <h3>Gagal memuat</h3>
                <p>{loadError}</p>
                <button type="button" className="u-btn u-btn-ghost us-btn-sm" onClick={() => void load()}>
                  Coba lagi
                </button>
              </div>
            </div>
          ) : links.length === 0 ? (
            <div className="us-empty us-empty-compact" role="status">
              <span className="us-empty-icon" aria-hidden="true">
                <LinkIcon />
              </span>
              <div>
                <h3>Belum ada tautan</h3>
                <p>Buat tautan gateway pertama untuk menyembunyikan URL unduhan di balik captcha.</p>
              </div>
            </div>
          ) : (
            <ul className="us-work-list us-gateway-list">
              {links.map((link) => {
                const active = !creating && selectedSlug === link.slug;
                return (
                  <li key={link.slug} className={`us-work-item${active ? " is-selected" : ""}`}>
                    <button
                      type="button"
                      className="us-work-main us-gateway-main"
                      aria-pressed={active}
                      aria-label={`Edit tautan ${link.slug}`}
                      onClick={() => {
                        setCreating(false);
                        setSelectedSlug(link.slug);
                      }}
                    >
                      <span className="us-gateway-code">/{link.slug}</span>
                      <span className="us-work-info">
                        <span className="us-work-title">
                          {link.target_label || "Tanpa label"}
                        </span>
                        <span className="us-work-creator">{link.destination_url}</span>
                        <span className="us-work-meta">
                          <span className={`us-pill${link.is_active ? "" : " is-muted"}`}>
                            {link.is_active ? "Aktif" : "Nonaktif"}
                          </span>
                          <span className="us-work-meta-text">
                            {Number(link.click_count).toLocaleString("id-ID")} klik
                          </span>
                        </span>
                      </span>
                    </button>
                    <div className="us-work-actions">
                      <button
                        type="button"
                        className="us-inline-btn"
                        onClick={() => void handleCopyLink(link.slug)}
                        aria-label={`Salin URL gateway /${link.slug}`}
                      >
                        Salin URL
                      </button>
                      <a
                        href={`${baseUrl}/${link.slug}`}
                        target="_blank"
                        rel="noreferrer"
                        className="us-inline-link"
                        aria-label={`Buka gateway /${link.slug}`}
                      >
                        Gateway
                        <ArrowUpRightIcon />
                      </a>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="us-workbench">
          {creating ? (
            <LinkForm
              key="create-link"
              mode="create"
              baseUrl={baseUrl}
              onSaved={handleSaved}
              onFailure={onFailure}
            />
          ) : selected ? (
            <LinkForm
              key={`edit-link-${selected.slug}`}
              mode="edit"
              initial={selected}
              baseUrl={baseUrl}
              onSaved={handleSaved}
              onDeleted={() => {
                setLinks((current) => current.filter((item) => item.slug !== selected.slug));
                setSelectedSlug(null);
              }}
              onFailure={onFailure}
            />
          ) : (
            <section className="us-panel us-placeholder" aria-labelledby="us-gateway-placeholder-title">
              <div className="us-placeholder-head">
                <span className="us-placeholder-icon" aria-hidden="true">
                  <LinkIcon />
                </span>
                <h2 id="us-gateway-placeholder-title">
                  {links.length === 0 ? "Belum ada tautan" : "Pilih tautan untuk diedit"}
                </h2>
              </div>
              <p>
                {links.length === 0
                  ? "Tautan gateway menyembunyikan URL unduhan asli di balik halaman hitung mundur, captcha, dan iklan."
                  : "Pilih tautan dari daftar untuk mengubah tujuan, label, atau status aktifnya."}
              </p>
              <div className="us-placeholder-actions">
                <button
                  type="button"
                  className="u-btn u-btn-primary us-btn-sm"
                  onClick={() => setCreating(true)}
                >
                  <PlusIcon />
                  Tautan baru
                </button>
              </div>
            </section>
          )}

          {adminState ? (
            <SettingsForm
              initial={adminState.settings}
              captcha={adminState.captcha}
              onFailure={onFailure}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
