import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AdminPageHeader } from "./AdminLayout";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EditIcon,
  ExternalIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
} from "./icons";
import { formatNumber, relativeTime } from "./metrics";
import { deleteVideos, setVideoStatus, useAdminState } from "./store";
import type { AdminVideo, VideoStatus } from "./types";
import { Badge, ConfirmDialog, DemoTag, EmptyState, Toast } from "./ui";
import { formatTime } from "../lib/format";

type SortKey = "updated" | "title" | "views" | "duration";
const PAGE_SIZE = 6;

const STATUS_TONE: Record<VideoStatus, "green" | "amber" | "cyan"> = {
  published: "green",
  draft: "amber",
  processing: "cyan",
};

const FILTERS: { key: "all" | VideoStatus; label: string }[] = [
  { key: "all", label: "All" },
  { key: "published", label: "Published" },
  { key: "draft", label: "Draft" },
  { key: "processing", label: "Processing" },
];

export default function VideosPage() {
  const { state } = useAdminState();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [status, setStatus] = useState<"all" | VideoStatus>("all");
  const [sort, setSort] = useState<SortKey>("updated");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    setQuery(params.get("q") ?? "");
    setPage(1);
  }, [params]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const filtered = useMemo(() => {
    if (!state) return [];
    const needle = query.trim().toLowerCase();
    const rows = state.videos.filter((video) => {
      if (status !== "all" && video.status !== status) return false;
      if (!needle) return true;
      return [video.title, video.description, video.author.name, ...video.tags]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
    rows.sort((a, b) => {
      switch (sort) {
        case "title":
          return a.title.localeCompare(b.title);
        case "views":
          return b.views - a.views;
        case "duration":
          return b.duration - a.duration;
        default:
          return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      }
    });
    return rows;
  }, [state, query, status, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageRows = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const pageIds = pageRows.map((video) => video.id);
  const allOnPageSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));

  if (!state) {
    return (
      <div className="adm-page">
        <p className="status-line">Loading videos…</p>
      </div>
    );
  }

  const updateQuery = (value: string) => {
    setQuery(value);
    setPage(1);
    const next = new URLSearchParams(params);
    if (value.trim()) next.set("q", value);
    else next.delete("q");
    setParams(next, { replace: true });
  };

  const toggleAll = () => {
    const next = new Set(selected);
    if (allOnPageSelected) pageIds.forEach((id) => next.delete(id));
    else pageIds.forEach((id) => next.add(id));
    setSelected(next);
  };

  const toggleOne = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const selectedIds = Array.from(selected);
  const counts = {
    all: state.videos.length,
    published: state.videos.filter((video) => video.status === "published").length,
    draft: state.videos.filter((video) => video.status === "draft").length,
    processing: state.videos.filter((video) => video.status === "processing").length,
  };

  const applyStatus = (next: VideoStatus) => {
    setVideoStatus(selectedIds, next);
    setSelected(new Set());
    setToast(`${selectedIds.length} video${selectedIds.length === 1 ? "" : "s"} set to ${next}`);
  };

  const confirmDelete = () => {
    if (!pendingDelete) return;
    deleteVideos(pendingDelete);
    setToast(`Deleted ${pendingDelete.length} video${pendingDelete.length === 1 ? "" : "s"}`);
    setSelected(new Set());
    setPendingDelete(null);
  };

  const togglePublish = (video: AdminVideo) => {
    const next: VideoStatus = video.status === "published" ? "draft" : "published";
    setVideoStatus([video.id], next);
    setToast(next === "published" ? `Published “${video.title}”` : `Unpublished “${video.title}”`);
  };

  return (
    <div className="adm-page">
      <AdminPageHeader
        eyebrow="Library"
        title="Videos"
        description={`${counts.all} videos · ${counts.published} published · ${counts.draft} drafts`}
        actions={
          <>
            <DemoTag />
            <button type="button" className="adm-btn is-primary" onClick={() => navigate("/admin/videos/new")}>
              <PlusIcon /> New video
            </button>
          </>
        }
      />

      {toast ? <Toast message={toast} /> : null}

      <div className="adm-toolbar">
        <label className="adm-search adm-toolbar-search">
          <SearchIcon className="adm-search-icon" />
          <input
            type="search"
            value={query}
            onChange={(event) => updateQuery(event.target.value)}
            placeholder="Search title, tags, author…"
            aria-label="Search videos"
            data-testid="videos-search"
          />
        </label>
        <div className="adm-filter-group" role="group" aria-label="Filter by status">
          {FILTERS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`adm-filter${status === item.key ? " is-active" : ""}`}
              aria-pressed={status === item.key}
              onClick={() => {
                setStatus(item.key);
                setPage(1);
              }}
            >
              {item.label}
              <span className="adm-filter-count">{counts[item.key]}</span>
            </button>
          ))}
        </div>
        <label className="adm-select-wrap">
          <span className="adm-field-label">Sort</span>
          <select
            className="adm-select"
            value={sort}
            onChange={(event) => setSort(event.target.value as SortKey)}
            aria-label="Sort videos"
          >
            <option value="updated">Recently updated</option>
            <option value="title">Title A–Z</option>
            <option value="views">Most views</option>
            <option value="duration">Longest</option>
          </select>
        </label>
      </div>

      {selectedIds.length > 0 ? (
        <div className="adm-bulkbar" role="region" aria-label="Bulk actions">
          <span className="adm-bulk-count">
            <CheckIcon /> {selectedIds.length} selected
          </span>
          <button type="button" className="adm-btn is-small" onClick={() => applyStatus("published")}>
            Publish
          </button>
          <button type="button" className="adm-btn is-small" onClick={() => applyStatus("draft")}>
            Unpublish
          </button>
          <button
            type="button"
            className="adm-btn is-small is-danger"
            onClick={() => setPendingDelete(selectedIds)}
          >
            Delete
          </button>
          <button type="button" className="adm-btn is-small is-ghost" onClick={() => setSelected(new Set())}>
            Clear
          </button>
        </div>
      ) : null}

      {filtered.length === 0 ? (
        <EmptyState
          title="No videos found"
          message={
            query || status !== "all"
              ? "Try a different search term or status filter."
              : "Add your first video to get started."
          }
          action={
            <button type="button" className="adm-btn is-primary" onClick={() => navigate("/admin/videos/new")}>
              <PlusIcon /> New video
            </button>
          }
        />
      ) : (
        <>
          <div className="adm-table-wrap">
            <table className="adm-table adm-video-table" data-testid="videos-table">
              <thead>
                <tr>
                  <th className="adm-check-cell">
                    <input
                      type="checkbox"
                      className="adm-check"
                      checked={allOnPageSelected}
                      onChange={toggleAll}
                      aria-label="Select all on page"
                    />
                  </th>
                  <th>Video</th>
                  <th>Status</th>
                  <th className="adm-num">Views</th>
                  <th className="adm-num">Duration</th>
                  <th>Updated</th>
                  <th className="adm-actions-cell">Actions</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((video) => (
                  <tr key={video.id} className={selected.has(video.id) ? "is-selected" : ""} data-video-id={video.id}>
                    <td className="adm-check-cell">
                      <input
                        type="checkbox"
                        className="adm-check"
                        checked={selected.has(video.id)}
                        onChange={() => toggleOne(video.id)}
                        aria-label={`Select ${video.title}`}
                      />
                    </td>
                    <td>
                      <div className="adm-video-cell">
                        <span className="adm-video-thumb">
                          <img src={video.poster} alt="" />
                          <span className="adm-video-dur">{formatTime(video.duration)}</span>
                        </span>
                        <span className="adm-video-text">
                          <Link to={`/admin/videos/${video.id}`} className="adm-video-title">
                            {video.title}
                          </Link>
                          <span className="adm-video-tags">
                            {video.tags.slice(0, 3).map((tag) => (
                              <span key={tag} className="tag">
                                #{tag}
                              </span>
                            ))}
                          </span>
                        </span>
                      </div>
                    </td>
                    <td>
                      <Badge tone={STATUS_TONE[video.status]} dot>
                        {video.status}
                      </Badge>
                    </td>
                    <td className="adm-num">{formatNumber(video.views)}</td>
                    <td className="adm-num">{formatTime(video.duration)}</td>
                    <td className="adm-muted-cell">{relativeTime(video.updatedAt)}</td>
                    <td className="adm-actions-cell">
                      <div className="adm-row-actions">
                        <button
                          type="button"
                          className="adm-icon-btn"
                          aria-label={video.status === "published" ? `Unpublish ${video.title}` : `Publish ${video.title}`}
                          title={video.status === "published" ? "Unpublish" : "Publish"}
                          onClick={() => togglePublish(video)}
                        >
                          <CheckIcon />
                        </button>
                        <Link
                          to={`/admin/videos/${video.id}`}
                          className="adm-icon-btn"
                          aria-label={`Edit ${video.title}`}
                          title="Edit"
                        >
                          <EditIcon />
                        </Link>
                        <Link
                          to={`/d/${video.id}`}
                          className="adm-icon-btn"
                          aria-label={`Preview ${video.title}`}
                          title="Preview /d/:id"
                          target="_blank"
                          rel="noreferrer"
                        >
                          <ExternalIcon />
                        </Link>
                        <button
                          type="button"
                          className="adm-icon-btn is-danger"
                          aria-label={`Delete ${video.title}`}
                          title="Delete"
                          onClick={() => setPendingDelete([video.id])}
                        >
                          <TrashIcon />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="adm-pagination">
            <span className="is-dim">
              Showing {(currentPage - 1) * PAGE_SIZE + 1}–
              {Math.min(currentPage * PAGE_SIZE, filtered.length)} of {filtered.length}
            </span>
            <div className="adm-pagination-controls">
              <button
                type="button"
                className="adm-icon-btn"
                aria-label="Previous page"
                disabled={currentPage === 1}
                onClick={() => setPage(currentPage - 1)}
              >
                <ChevronLeftIcon />
              </button>
              {Array.from({ length: pageCount }, (_, index) => index + 1).map((number) => (
                <button
                  key={number}
                  type="button"
                  className={`adm-page-btn${number === currentPage ? " is-active" : ""}`}
                  aria-current={number === currentPage ? "page" : undefined}
                  onClick={() => setPage(number)}
                >
                  {number}
                </button>
              ))}
              <button
                type="button"
                className="adm-icon-btn"
                aria-label="Next page"
                disabled={currentPage === pageCount}
                onClick={() => setPage(currentPage + 1)}
              >
                <ChevronRightIcon />
              </button>
            </div>
          </div>
        </>
      )}

      {pendingDelete ? (
        <ConfirmDialog
          title={pendingDelete.length === 1 ? "Delete video?" : `Delete ${pendingDelete.length} videos?`}
          message={
            <p>
              This removes the selection from the demo store and from the public catalog. You can
              reset demo data from Settings.
            </p>
          }
          confirmLabel="Delete"
          danger
          onCancel={() => setPendingDelete(null)}
          onConfirm={confirmDelete}
        />
      ) : null}

      <p className="adm-foot-note">
        Changes are stored in this browser only. Public pages at <code>/d/:id</code> and{" "}
        <code>/e/:id</code> reflect published videos immediately.
      </p>
    </div>
  );
}
