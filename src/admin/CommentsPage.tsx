import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AdminPageHeader } from "./AdminLayout";
import { CheckIcon, EyeOffIcon, SearchIcon, TrashIcon } from "./icons";
import { relativeTime } from "./metrics";
import { deleteComment, setCommentStatus, useAdminState } from "./store";
import type { CommentStatus } from "./types";
import { Badge, ConfirmDialog, DemoTag, EmptyState, Toast } from "./ui";

const STATUS_TONE: Record<CommentStatus, "amber" | "green" | "red"> = {
  pending: "amber",
  approved: "green",
  hidden: "red",
};

const FILTERS: { key: "all" | CommentStatus; label: string }[] = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "approved", label: "Approved" },
  { key: "hidden", label: "Hidden" },
];

export default function CommentsPage() {
  const { state } = useAdminState();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"all" | CommentStatus>("pending");
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const titleById = useMemo(() => {
    const map = new Map<string, string>();
    state?.videos.forEach((video) => map.set(video.id, video.title));
    return map;
  }, [state]);

  const comments = useMemo(() => {
    if (!state) return [];
    const needle = query.trim().toLowerCase();
    return state.comments
      .filter((comment) => {
        if (status !== "all" && comment.status !== status) return false;
        if (!needle) return true;
        return [comment.author, comment.body, titleById.get(comment.videoId) ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(needle);
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [state, query, status, titleById]);

  if (!state) {
    return (
      <div className="adm-page">
        <p className="status-line">Loading comments…</p>
      </div>
    );
  }

  const counts = {
    all: state.comments.length,
    pending: state.comments.filter((comment) => comment.status === "pending").length,
    approved: state.comments.filter((comment) => comment.status === "approved").length,
    hidden: state.comments.filter((comment) => comment.status === "hidden").length,
  };

  const act = (id: string, next: CommentStatus, label: string) => {
    setCommentStatus(id, next);
    setToast(`Comment ${label}`);
  };

  const confirmDelete = () => {
    if (!pendingDelete) return;
    deleteComment(pendingDelete);
    setPendingDelete(null);
    setToast("Comment deleted");
  };

  return (
    <div className="adm-page">
      <AdminPageHeader
        eyebrow="Moderation"
        title="Comments"
        description={`${counts.pending} awaiting review · ${counts.approved} approved · ${counts.hidden} hidden`}
        actions={<DemoTag />}
      />

      {toast ? <Toast message={toast} /> : null}

      <div className="adm-toolbar">
        <label className="adm-search adm-toolbar-search">
          <SearchIcon className="adm-search-icon" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search comments or authors…"
            aria-label="Search comments"
            data-testid="comments-search"
          />
        </label>
        <div className="adm-filter-group" role="group" aria-label="Filter by status">
          {FILTERS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`adm-filter${status === item.key ? " is-active" : ""}`}
              aria-pressed={status === item.key}
              onClick={() => setStatus(item.key)}
            >
              {item.label}
              <span className="adm-filter-count">{counts[item.key]}</span>
            </button>
          ))}
        </div>
      </div>

      {comments.length === 0 ? (
        <EmptyState
          title="Nothing here"
          message={
            status === "pending" && !query
              ? "The moderation queue is clear. Nice work."
              : "No comments match this filter."
          }
        />
      ) : (
        <ul className="adm-comment-list" data-testid="comments-list">
          {comments.map((comment) => (
            <li key={comment.id} className={`adm-comment is-${comment.status}`} data-comment-id={comment.id}>
              <span
                className="avatar"
                style={{ background: `linear-gradient(135deg, ${comment.color}, #111827)` }}
                aria-hidden="true"
              >
                {comment.initials}
              </span>
              <div className="adm-comment-body">
                <div className="adm-comment-head">
                  <strong>{comment.author}</strong>
                  <span className="is-dim">on</span>
                  <Link to={`/d/${comment.videoId}`} className="adm-comment-video" target="_blank" rel="noreferrer">
                    {titleById.get(comment.videoId) ?? comment.videoId}
                  </Link>
                  <span className="adm-comment-time">{relativeTime(comment.createdAt)}</span>
                  <Badge tone={STATUS_TONE[comment.status]} dot>
                    {comment.status}
                  </Badge>
                </div>
                <p className="adm-comment-text">{comment.body}</p>
                <div className="adm-comment-actions">
                  {comment.status !== "approved" ? (
                    <button
                      type="button"
                      className="adm-btn is-small"
                      onClick={() => act(comment.id, "approved", "approved")}
                    >
                      <CheckIcon /> Approve
                    </button>
                  ) : null}
                  {comment.status !== "hidden" ? (
                    <button
                      type="button"
                      className="adm-btn is-small"
                      onClick={() => act(comment.id, "hidden", "hidden")}
                    >
                      <EyeOffIcon /> Hide
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="adm-btn is-small is-danger"
                    onClick={() => setPendingDelete(comment.id)}
                  >
                    <TrashIcon /> Delete
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      {pendingDelete ? (
        <ConfirmDialog
          title="Delete comment?"
          message={<p>This permanently removes the comment from the demo store.</p>}
          confirmLabel="Delete"
          danger
          onCancel={() => setPendingDelete(null)}
          onConfirm={confirmDelete}
        />
      ) : null}
    </div>
  );
}
