import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AdminPageHeader } from "./AdminLayout";
import { ArrowLeftIcon } from "../components/icons";
import { ExternalIcon } from "./icons";
import { createVideo, parseTags, updateVideo, useAdminState, type VideoInput } from "./store";
import type { VideoStatus } from "./types";
import { Badge, DemoTag } from "./ui";
import { formatTime } from "../lib/format";

interface FormState {
  title: string;
  description: string;
  tags: string;
  authorName: string;
  poster: string;
  hls: string;
  mp4: string;
  duration: string;
  status: VideoStatus;
  releaseDate: string;
}

const EMPTY: FormState = {
  title: "",
  description: "",
  tags: "",
  authorName: "",
  poster: "",
  hls: "",
  mp4: "",
  duration: "30",
  status: "draft",
  releaseDate: new Date().toISOString().slice(0, 10),
};

function validate(form: FormState): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!form.title.trim()) errors.title = "A title is required.";
  if (!form.authorName.trim()) errors.authorName = "Pick or type an author.";
  if (!form.poster.trim()) errors.poster = "A poster URL is required.";
  if (!form.mp4.trim() && !form.hls.trim()) errors.mp4 = "Provide an MP4 or HLS source.";
  if (form.mp4.trim() && !/\.mp4(\?|#|$)/i.test(form.mp4.trim())) {
    errors.mp4 = "MP4 URLs should end in .mp4";
  }
  if (form.hls.trim() && !/\.m3u8(\?|#|$)/i.test(form.hls.trim())) {
    errors.hls = "HLS playlists should end in .m3u8";
  }
  const duration = Number(form.duration);
  if (!Number.isFinite(duration) || duration <= 0) errors.duration = "Duration must be a positive number of seconds.";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.releaseDate)) errors.releaseDate = "Use YYYY-MM-DD.";
  return errors;
}

export default function VideoEditorPage() {
  const { id } = useParams();
  const isNew = !id || id === "new";
  const navigate = useNavigate();
  const { state } = useAdminState();
  const [form, setForm] = useState<FormState>(EMPTY);
  const [touched, setTouched] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const existing = useMemo(
    () => (state && !isNew ? state.videos.find((video) => video.id === id) ?? null : null),
    [state, id, isNew],
  );

  const authors = useMemo(() => {
    const names = new Set<string>();
    state?.users.forEach((user) => names.add(user.name));
    state?.videos.forEach((video) => names.add(video.author.name));
    return Array.from(names);
  }, [state]);

  useEffect(() => {
    if (isNew) {
      setForm({
        ...EMPTY,
        status: state?.settings.defaultStatus ?? "draft",
        authorName: state?.settings.defaultAuthor ?? "",
        tags: state?.settings.defaultTags ?? "",
      });
      return;
    }
    if (existing) {
      setForm({
        title: existing.title,
        description: existing.description,
        tags: existing.tags.join(", "),
        authorName: existing.author.name,
        poster: existing.poster,
        hls: existing.hls ?? "",
        mp4: existing.mp4,
        duration: String(existing.duration),
        status: existing.status,
        releaseDate: existing.releaseDate,
      });
    }
  }, [existing, isNew, state]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  if (!state) {
    return (
      <div className="adm-page">
        <p className="status-line">Loading editor…</p>
      </div>
    );
  }

  if (!isNew && !existing) {
    return (
      <div className="adm-page">
        <div className="adm-empty">
          <strong>Video not found</strong>
          <p>No video with id “{id}” in the demo store.</p>
          <Link className="adm-btn is-primary" to="/admin/videos">
            Back to videos
          </Link>
        </div>
      </div>
    );
  }

  const errors = validate(form);
  const showError = (key: keyof FormState) => (touched ? errors[key] : undefined);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((previous) => ({ ...previous, [key]: value }));

  const submit = (stay = false) => {
    setTouched(true);
    if (Object.keys(errors).length > 0) return;
    const input: VideoInput = {
      title: form.title,
      description: form.description,
      tags: form.tags,
      authorName: form.authorName,
      poster: form.poster,
      hls: form.hls,
      mp4: form.mp4,
      duration: Number(form.duration),
      status: form.status,
      releaseDate: form.releaseDate,
    };
    if (isNew) {
      const created = createVideo(input);
      if (!created) return;
      if (stay) {
        setForm({ ...EMPTY, status: form.status, authorName: form.authorName });
        setTouched(false);
        setToast(`Saved “${created.title}”`);
      } else {
        navigate("/admin/videos", { state: { created: created.id } });
      }
    } else {
      const saved = updateVideo(id, input);
      if (saved) setToast(`Saved “${saved.title}”`);
    }
  };

  const tagList = parseTags(form.tags);

  return (
    <div className="adm-page">
      <AdminPageHeader
        eyebrow={isNew ? "New upload" : "Edit video"}
        title={isNew ? "Add a video" : form.title || existing?.title || "Edit video"}
        description={isNew ? "Fill in the metadata. Everything is stored locally." : `ID: ${id}`}
        actions={
          <>
            <DemoTag />
            {!isNew ? (
              <>
                <Link className="adm-btn is-ghost" to={`/d/${id}`} target="_blank" rel="noreferrer">
                  <ExternalIcon /> Watch page
                </Link>
                <Link className="adm-btn is-ghost" to={`/e/${id}`} target="_blank" rel="noreferrer">
                  <ExternalIcon /> Embed
                </Link>
              </>
            ) : null}
          </>
        }
      >
        <Link to="/admin/videos" className="adm-back">
          <ArrowLeftIcon /> Back to videos
        </Link>
      </AdminPageHeader>

      {toast ? <div className="adm-toast is-green" role="status">{toast}</div> : null}

      <form
        className="adm-editor"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          submit(false);
        }}
        noValidate
      >
        <div className="adm-editor-main">
          <section className="adm-card adm-pad">
            <h2 className="adm-card-title">Details</h2>
            <label className="adm-field">
              <span className="adm-field-label">Title</span>
              <input
                type="text"
                name="title"
                value={form.title}
                onChange={(event) => set("title", event.target.value)}
                onBlur={() => setTouched(true)}
                className={showError("title") ? "is-invalid" : ""}
                placeholder="Neon City Flythrough"
              />
              {showError("title") ? <span className="adm-field-error">{errors.title}</span> : null}
            </label>
            <label className="adm-field">
              <span className="adm-field-label">Description</span>
              <textarea
                name="description"
                rows={5}
                value={form.description}
                onChange={(event) => set("description", event.target.value)}
                placeholder="What is this video about?"
              />
            </label>
            <label className="adm-field">
              <span className="adm-field-label">Tags (comma separated)</span>
              <input
                type="text"
                name="tags"
                value={form.tags}
                onChange={(event) => set("tags", event.target.value)}
                placeholder="demo, gradient, hls"
              />
              {tagList.length > 0 ? (
                <span className="adm-chip-row">
                  {tagList.map((tag) => (
                    <span key={tag} className="tag">
                      #{tag}
                    </span>
                  ))}
                </span>
              ) : null}
            </label>
          </section>

          <section className="adm-card adm-pad">
            <h2 className="adm-card-title">Sources</h2>
            <div className="adm-field-row">
              <label className="adm-field">
                <span className="adm-field-label">Poster URL</span>
                <input
                  type="text"
                  name="poster"
                  value={form.poster}
                  onChange={(event) => set("poster", event.target.value)}
                  className={showError("poster") ? "is-invalid" : ""}
                  placeholder="/media/demo-1/poster.jpg"
                />
                {showError("poster") ? <span className="adm-field-error">{errors.poster}</span> : null}
              </label>
              <label className="adm-field">
                <span className="adm-field-label">Author</span>
                <input
                  type="text"
                  name="authorName"
                  list="adm-authors"
                  value={form.authorName}
                  onChange={(event) => set("authorName", event.target.value)}
                  className={showError("authorName") ? "is-invalid" : ""}
                  placeholder="DemoTube Studio"
                />
                <datalist id="adm-authors">
                  {authors.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                {showError("authorName") ? (
                  <span className="adm-field-error">{errors.authorName}</span>
                ) : null}
              </label>
            </div>
            <label className="adm-field">
              <span className="adm-field-label">MP4 URL</span>
              <input
                type="text"
                name="mp4"
                value={form.mp4}
                onChange={(event) => set("mp4", event.target.value)}
                className={showError("mp4") ? "is-invalid" : ""}
                placeholder="/media/demo-2/demo-2.mp4"
              />
              {showError("mp4") ? <span className="adm-field-error">{errors.mp4}</span> : null}
            </label>
            <label className="adm-field">
              <span className="adm-field-label">HLS playlist URL (optional)</span>
              <input
                type="text"
                name="hls"
                value={form.hls}
                onChange={(event) => set("hls", event.target.value)}
                className={showError("hls") ? "is-invalid" : ""}
                placeholder="/media/demo-1/master.m3u8"
              />
              {showError("hls") ? <span className="adm-field-error">{errors.hls}</span> : null}
            </label>
          </section>
        </div>

        <aside className="adm-editor-side">
          <section className="adm-card adm-pad">
            <h2 className="adm-card-title">Publishing</h2>
            <div className="adm-field">
              <span className="adm-field-label">Status</span>
              <div className="adm-radio-group" role="radiogroup" aria-label="Status">
                {(["draft", "processing", "published"] as VideoStatus[]).map((value) => (
                  <label key={value} className={`adm-radio${form.status === value ? " is-active" : ""}`}>
                    <input
                      type="radio"
                      name="status"
                      value={value}
                      checked={form.status === value}
                      onChange={() => set("status", value)}
                    />
                    {value}
                  </label>
                ))}
              </div>
            </div>
            <label className="adm-field">
              <span className="adm-field-label">Duration (seconds)</span>
              <input
                type="number"
                name="duration"
                min={1}
                value={form.duration}
                onChange={(event) => set("duration", event.target.value)}
                className={showError("duration") ? "is-invalid" : ""}
              />
              {showError("duration") ? <span className="adm-field-error">{errors.duration}</span> : null}
            </label>
            <label className="adm-field">
              <span className="adm-field-label">Release date</span>
              <input
                type="date"
                name="releaseDate"
                value={form.releaseDate}
                onChange={(event) => set("releaseDate", event.target.value)}
                className={showError("releaseDate") ? "is-invalid" : ""}
              />
              {showError("releaseDate") ? (
                <span className="adm-field-error">{errors.releaseDate}</span>
              ) : null}
            </label>
          </section>

          <section className="adm-card adm-pad">
            <h2 className="adm-card-title">Preview</h2>
            <div className="adm-poster-preview">
              {form.poster.trim() ? (
                <img src={form.poster} alt="" onError={(event) => (event.currentTarget.style.opacity = "0.15")} />
              ) : (
                <span className="is-dim">No poster</span>
              )}
              <span className="adm-video-dur">{formatTime(Number(form.duration) || 0)}</span>
            </div>
            <div className="adm-preview-meta">
              <strong>{form.title || "Untitled video"}</strong>
              <span className="is-dim">{form.authorName || "No author"}</span>
              <Badge tone={form.status === "published" ? "green" : form.status === "draft" ? "amber" : "cyan"} dot>
                {form.status}
              </Badge>
            </div>
          </section>

          <div className="adm-editor-actions">
            <button type="submit" className="adm-btn is-primary is-block">
              {isNew ? "Create video" : "Save changes"}
            </button>
            {isNew ? (
              <button
                type="button"
                className="adm-btn is-ghost is-block"
                onClick={() => submit(true)}
              >
                Save &amp; add another
              </button>
            ) : null}
            <button type="button" className="adm-btn is-ghost is-block" onClick={() => navigate("/admin/videos")}>
              Cancel
            </button>
          </div>
        </aside>
      </form>
    </div>
  );
}
