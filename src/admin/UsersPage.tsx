import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AdminPageHeader } from "./AdminLayout";
import { PlusIcon, SearchIcon, TrashIcon } from "./icons";
import { formatNumber } from "./metrics";
import {
  addUser,
  removeUser,
  setUserRole,
  setUsersStatus,
  useAdminState,
} from "./store";
import type { UserRole, UserStatus } from "./types";
import { Badge, ConfirmDialog, DemoTag, EmptyState, Modal, Toast } from "./ui";

const STATUS_TONE: Record<UserStatus, "green" | "red" | "amber"> = {
  active: "green",
  suspended: "red",
  pending: "amber",
};

export default function UsersPage() {
  const { state } = useAdminState();
  const [query, setQuery] = useState("");
  const [role, setRole] = useState<"all" | UserRole>("all");
  const [showAdd, setShowAdd] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; email: string; role: UserRole; status: UserStatus }>({
    name: "",
    email: "",
    role: "viewer",
    status: "active",
  });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const users = useMemo(() => {
    if (!state) return [];
    const needle = query.trim().toLowerCase();
    return state.users.filter((user) => {
      if (role !== "all" && user.role !== role) return false;
      if (!needle) return true;
      return [user.name, user.email, user.handle].join(" ").toLowerCase().includes(needle);
    });
  }, [state, query, role]);

  if (!state) {
    return (
      <div className="adm-page">
        <p className="status-line">Loading users…</p>
      </div>
    );
  }

  const counts = {
    admins: state.users.filter((user) => user.role === "admin").length,
    active: state.users.filter((user) => user.status === "active").length,
    suspended: state.users.filter((user) => user.status === "suspended").length,
  };

  const onAdd = (event: FormEvent) => {
    event.preventDefault();
    if (!draft.name.trim()) return setError("A name is required.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim())) return setError("Enter a valid email.");
    if (state.users.some((user) => user.email.toLowerCase() === draft.email.trim().toLowerCase())) {
      return setError("That email already exists.");
    }
    const added = addUser(draft);
    setShowAdd(false);
    setError(null);
    setDraft({ name: "", email: "", role: "viewer", status: "active" });
    if (added) setToast(`Added ${added.name}`);
  };

  const confirmRemove = () => {
    if (!pendingRemove) return;
    const user = state.users.find((item) => item.id === pendingRemove);
    removeUser(pendingRemove);
    setPendingRemove(null);
    if (user) setToast(`Removed ${user.name}`);
  };

  return (
    <div className="adm-page">
      <AdminPageHeader
        eyebrow="Audience"
        title="Users & Channels"
        description={`${state.users.length} accounts · ${counts.admins} admins · ${counts.active} active`}
        actions={
          <>
            <DemoTag />
            <button type="button" className="adm-btn is-primary" onClick={() => setShowAdd(true)}>
              <PlusIcon /> Add user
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
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search name, email, handle…"
            aria-label="Search users"
            data-testid="users-search"
          />
        </label>
        <div className="adm-filter-group" role="group" aria-label="Filter by role">
          {(["all", "admin", "editor", "viewer"] as const).map((item) => (
            <button
              key={item}
              type="button"
              className={`adm-filter${role === item ? " is-active" : ""}`}
              aria-pressed={role === item}
              onClick={() => setRole(item)}
            >
              {item === "all" ? "All roles" : item}
            </button>
          ))}
        </div>
      </div>

      {users.length === 0 ? (
        <EmptyState title="No users match" message="Try a different search or role filter." />
      ) : (
        <div className="adm-table-wrap">
          <table className="adm-table" data-testid="users-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Status</th>
                <th className="adm-num">Subscribers</th>
                <th>Joined</th>
                <th className="adm-actions-cell">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id} data-user-id={user.id}>
                  <td>
                    <div className="adm-user-cell">
                      <span
                        className="avatar"
                        style={{ background: `linear-gradient(135deg, ${user.color}, #111827)` }}
                        aria-hidden="true"
                      >
                        {user.initials}
                      </span>
                      <span className="adm-user-text">
                        <strong>{user.name}</strong>
                        <span className="is-dim">
                          {user.email} · {user.handle}
                        </span>
                      </span>
                    </div>
                  </td>
                  <td>
                    <select
                      className="adm-select is-compact"
                      value={user.role}
                      aria-label={`Role for ${user.name}`}
                      onChange={(event) => {
                        setUserRole(user.id, event.target.value as UserRole);
                        setToast(`${user.name} is now ${event.target.value}`);
                      }}
                    >
                      <option value="admin">admin</option>
                      <option value="editor">editor</option>
                      <option value="viewer">viewer</option>
                    </select>
                  </td>
                  <td>
                    <Badge tone={STATUS_TONE[user.status]} dot>
                      {user.status}
                    </Badge>
                  </td>
                  <td className="adm-num">{formatNumber(user.subscribers)}</td>
                  <td className="adm-muted-cell">{user.joined}</td>
                  <td className="adm-actions-cell">
                    <div className="adm-row-actions">
                      <button
                        type="button"
                        className={`adm-btn is-small${user.status === "active" ? "" : " is-primary"}`}
                        onClick={() => {
                          const next: UserStatus = user.status === "active" ? "suspended" : "active";
                          setUsersStatus([user.id], next);
                          setToast(`${user.name} ${next === "active" ? "reactivated" : "suspended"}`);
                        }}
                      >
                        {user.status === "active" ? "Suspend" : "Activate"}
                      </button>
                      <button
                        type="button"
                        className="adm-icon-btn is-danger"
                        aria-label={`Remove ${user.name}`}
                        onClick={() => setPendingRemove(user.id)}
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
      )}

      {showAdd ? (
        <Modal
          title="Add demo user"
          onClose={() => {
            setShowAdd(false);
            setError(null);
          }}
          footer={
            <>
              <button type="button" className="adm-btn" onClick={() => setShowAdd(false)}>
                Cancel
              </button>
              <button type="submit" form="adm-add-user" className="adm-btn is-primary">
                Add user
              </button>
            </>
          }
        >
          <form id="adm-add-user" className="adm-form-stack" onSubmit={onAdd} noValidate>
            <label className="adm-field">
              <span className="adm-field-label">Name</span>
              <input
                type="text"
                name="name"
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                placeholder="Ada Lovelace"
                autoFocus
              />
            </label>
            <label className="adm-field">
              <span className="adm-field-label">Email</span>
              <input
                type="email"
                name="email"
                value={draft.email}
                onChange={(event) => setDraft({ ...draft, email: event.target.value })}
                placeholder="ada@demotube.demo"
              />
            </label>
            <div className="adm-field-row">
              <label className="adm-field">
                <span className="adm-field-label">Role</span>
                <select
                  className="adm-select"
                  value={draft.role}
                  onChange={(event) => setDraft({ ...draft, role: event.target.value as UserRole })}
                >
                  <option value="viewer">viewer</option>
                  <option value="editor">editor</option>
                  <option value="admin">admin</option>
                </select>
              </label>
              <label className="adm-field">
                <span className="adm-field-label">Status</span>
                <select
                  className="adm-select"
                  value={draft.status}
                  onChange={(event) => setDraft({ ...draft, status: event.target.value as UserStatus })}
                >
                  <option value="active">active</option>
                  <option value="pending">pending</option>
                  <option value="suspended">suspended</option>
                </select>
              </label>
            </div>
            {error ? (
              <p className="adm-form-error" role="alert">
                {error}
              </p>
            ) : null}
          </form>
        </Modal>
      ) : null}

      {pendingRemove ? (
        <ConfirmDialog
          title="Remove user?"
          message={<p>This demo user is removed from the local store. Their past uploads are kept.</p>}
          confirmLabel="Remove"
          danger
          onCancel={() => setPendingRemove(null)}
          onConfirm={confirmRemove}
        />
      ) : null}
    </div>
  );
}
