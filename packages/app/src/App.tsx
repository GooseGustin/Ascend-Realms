import { FormEvent, useEffect, useMemo, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { Note as SharedNote, Project as SharedProject, Realm as SharedRealm, Task as SharedTask } from "@ascend/shared";
import { api } from "./api";
import { NoteEditor } from "./NoteEditor";

type View = "notes" | "tasks" | "daily" | "projects" | "search" | "settings";

interface TreeItem {
  name: string;
  path?: string;
  children: TreeItem[];
}

const emptyStatus = {
  ok: false,
  port: 0,
  vault: "",
  environment: "production",
  uptimeSeconds: 0,
  gitState: "",
  indexCount: 0,
};

const initialNote: SharedNote = {
  path: "",
  id: undefined,
  title: "Welcome to Ascend Realms",
  content: "# Welcome to Ascend Realms\n\nStart by choosing a Realm or creating a new note.\n",
  realm: "Core",
  updated_at: "",
};

function formatDateTime(value: string): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function inlineMarkdown(value: string): string {
  return value
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
}

function renderMarkdown(content: string): string {
  const lines = content.split("\n");
  let html = "";
  let inList = false;
  for (const line of lines) {
    const heading = line.match(/^(#{1,6})\s+(.*)/);
    if (heading) {
      if (inList) {
        html += "</ul>";
        inList = false;
      }
      const level = heading[1]!.length;
      html += `<h${level}>${escapeHtml(heading[2]!)}</h${level}>`;
      continue;
    }
    const listItem = line.match(/^\s*[-*+]\s+(.*)/);
    if (listItem) {
      if (!inList) {
        html += "<ul>";
        inList = true;
      }
      html += `<li>${inlineMarkdown(escapeHtml(listItem[1]!))}</li>`;
      continue;
    }
    if (inList) {
      html += "</ul>";
      inList = false;
    }
    html += line.trim() ? `<p>${inlineMarkdown(escapeHtml(line))}</p>` : "<br />";
  }
  if (inList) html += "</ul>";
  return html;
}

function buildTree(files: string[], realm: string): TreeItem[] {
  const root: TreeItem = { name: realm, children: [] };
  const normalized = files.filter((file) => file.startsWith(`${realm}/`) || file === ".realm.md").sort();
  for (const file of normalized) {
    const parts = file.split("/");
    let branch = root;
    parts.forEach((part, index) => {
      let item = branch.children.find((child) => child.name === part);
      if (!item) {
        item = { name: part, children: [], ...(index === parts.length - 1 ? { path: file } : {}) };
        branch.children.push(item);
      } else if (index === parts.length - 1) {
        item.path = file;
      }
      branch = item;
    });
  }
  return root.children;
}

function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="section-title"><h2>{children}</h2>{action}</div>;
}

function Tree({ items, selectedPath, onSelect }: { items: TreeItem[]; selectedPath: string | null; onSelect: (path: string) => void }) {
  return (
    <div className="tree">
      {items.map((item) => (
        <div key={item.name}>
          {item.path ? (
            <button className={`tree-file ${selectedPath === item.path ? "active" : ""}`} onClick={() => item.path && onSelect(item.path)} type="button">
              <span className="file-icon">M</span><span>{item.name}</span>
            </button>
          ) : (
            <div className="tree-folder"><span>⌄</span><span>{item.name}</span></div>
          )}
          {item.children.length > 0 && <Tree items={item.children} selectedPath={selectedPath} onSelect={onSelect} />}
        </div>
      ))}
    </div>
  );
}

export function App() {
  const [realms, setRealms] = useState<SharedRealm[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const [selectedRealm, setSelectedRealm] = useState("Core");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [note, setNote] = useState<SharedNote>(initialNote);
  const [draft, setDraft] = useState(initialNote.content);
  const [tasks, setTasks] = useState<SharedTask[]>([]);
  const [projects, setProjects] = useState<SharedProject[]>([]);
  const [daily, setDaily] = useState<SharedNote | null>(null);
  const [dailyDraft, setDailyDraft] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SharedNote[]>([]);
  const [backlinks, setBacklinks] = useState<string[]>([]);
  const [status, setStatus] = useState(emptyStatus);
  const [logs, setLogs] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCreateRealm, setShowCreateRealm] = useState(false);
  const [realmName, setRealmName] = useState("");
  const [taskText, setTaskText] = useState("");
  const [projectName, setProjectName] = useState("");
  const [view, setView] = useState<View>("notes");
  // Open tabs are per Realm: switching Realm is meant to change the whole
  // interface, not carry the last Realm's notes across. Pins are the explicit
  // exception — global, at most three (DESIGN.md §5).
  const [openTabs, setOpenTabs] = useState<Record<string, string[]>>({});
  const [pins, setPins] = useState<string[]>([]);

  const realmFiles = useMemo(() => buildTree(files, selectedRealm), [files, selectedRealm]);

  // Switching Realm changes the whole interface, deliberately (DESIGN.md §3).
  // The palette comes from the Realm's own .realm.md `view:` block, so it is
  // the user's file that decides, not a table in the app.
  const realmStyle = useMemo<CSSProperties>(() => {
    const view = realms.find((realm) => realm.path === selectedRealm)?.config.view;
    if (!view || typeof view !== "object") return {};
    const { background, accent, typography } = view as Record<string, unknown>;
    const fonts: Record<string, string> = {
      mono: "var(--mono)",
      serif: "var(--serif)",
      sans: "var(--sans)",
    };
    return {
      ...(typeof background === "string" ? { "--bg": background } : {}),
      ...(typeof accent === "string" ? { "--accent": accent } : {}),
      ...(typeof typography === "string" && fonts[typography] ? { "--sans": fonts[typography] } : {}),
    } as CSSProperties;
  }, [realms, selectedRealm]);

  const loadWorkspace = async (realm = selectedRealm) => {
    setLoading(true);
    setError(null);
    try {
      const [bootstrap, statusData, logData] = await Promise.all([
        api.bootstrap(),
        api.status(),
        api.logs(80),
      ]);
      setFiles(bootstrap.files);
      setRealms(bootstrap.realms);
      setStatus(statusData);
      setLogs(logData.logs);
      const nextRealm = bootstrap.realms.some((item) => item.path === realm) ? realm : bootstrap.realms[0]?.path ?? "Core";
      setSelectedRealm(nextRealm);
      const realmFileList = bootstrap.files.filter((file) => file.startsWith(`${nextRealm}/`) || file === ".realm.md");
      // Keep the note the user is in. loadWorkspace also runs on the focus
      // rescan, and re-picking the first file there would throw them out of
      // whatever they were editing every time they came back to the tab.
      const keepCurrent = selectedPath && bootstrap.files.includes(selectedPath) ? selectedPath : null;
      const preferredPath =
        keepCurrent ?? realmFileList.find((file) => file !== `${nextRealm}/.realm.md`) ?? realmFileList[0] ?? null;
      if (preferredPath) {
        const nextNote = await api.notes(preferredPath);
        setNote(nextNote);
        setDraft(nextNote.content);
        setSelectedPath(preferredPath);
        openTab(preferredPath, nextRealm);
        const links = await api.backlinks(preferredPath);
        setBacklinks(links.links);
      } else {
        setNote({ ...initialNote, realm: nextRealm });
        setDraft("");
        setSelectedPath(null);
        setBacklinks([]);
      }
      const [taskData, projectData, dailyData] = await Promise.all([
        api.tasks(nextRealm),
        api.projects(nextRealm),
        api.daily(),
      ]);
      setTasks(taskData.tasks);
      setProjects(projectData.projects);
      setPins((await api.pins().catch(() => ({ pins: [] }))).pins);
      setDaily(dailyData);
      setDailyDraft(dailyData.content);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load workspace");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadWorkspace("Core");
  }, []);

  useEffect(() => {
    if (!selectedPath) {
      setBacklinks([]);
      return;
    }
    let active = true;
    api.backlinks(selectedPath)
      .then((result) => active && setBacklinks(result.links))
      .catch(() => undefined);
    return () => { active = false; };
  }, [selectedPath]);

  useEffect(() => {
    if (daily) setDailyDraft(daily.content);
  }, [daily?.path]);

  // There are no filesystem change notifications, so the vault is rescanned
  // whenever the tab comes back into focus — the user may have been editing in
  // Obsidian in between. The Service also polls every 30 seconds for the case
  // where this tab stays open and untouched.
  useEffect(() => {
    const onFocus = () => {
      void api.rescan()
        .then((result) => (result.changed > 0 || result.removed > 0 ? loadWorkspace(selectedRealm) : undefined))
        .catch(() => undefined);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
    // selectedPath is a dependency so the handler closes over the note that is
    // open *now*; with a stale closure the rescan reloads the workspace with an
    // old path and throws the user back to whatever was open before.
  }, [selectedRealm, selectedPath]);

  useEffect(() => {
    if (searchQuery.trim().length < 2) {
      setSearchResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      api.search(searchQuery).then((result) => setSearchResults(result.results)).catch(() => undefined);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const selectRealm = async (realm: string) => {
    setSelectedRealm(realm);
    await loadWorkspace(realm);
  };

  const openTab = (path: string, realm: string) => {
    setOpenTabs((current) => {
      const existing = current[realm] ?? [];
      return existing.includes(path) ? current : { ...current, [realm]: [...existing, path] };
    });
  };

  const closeTab = (path: string) => {
    setOpenTabs((current) => ({
      ...current,
      [selectedRealm]: (current[selectedRealm] ?? []).filter((item) => item !== path),
    }));
    if (selectedPath === path) {
      const remaining = (openTabs[selectedRealm] ?? []).filter((item) => item !== path);
      const next = remaining.at(-1) ?? pins.at(-1) ?? null;
      if (next) void selectNote(next);
      else {
        setSelectedPath(null);
        setDraft("");
      }
    }
  };

  const togglePin = async (path: string) => {
    const next = pins.includes(path)
      ? pins.filter((pin) => pin !== path)
      : [...pins, path].slice(-3);
    setPins(next);
    await api.setPins(next).catch((caught) =>
      setError(caught instanceof Error ? caught.message : "Unable to save pins"),
    );
  };

  const selectNote = async (path: string, realm?: string) => {
    const owningRealm = realm ?? path.split("/")[0] ?? selectedRealm;
    if (realm && realm !== selectedRealm) setSelectedRealm(realm);
    openTab(path, owningRealm);
    setSelectedPath(path);
    const nextNote = await api.notes(path);
    setNote(nextNote);
    setDraft(nextNote.content);
    setView("notes");
    const links = await api.backlinks(path);
    setBacklinks(links.links);
  };

  /** Persists content the editor produced by itself, such as a ticked box. */
  const persistNow = async (path: string, content: string) => {
    setError(null);
    try {
      const saved = await api.saveNote(path, content);
      setNote(saved);
      setDraft(saved.content);
      setTasks((await api.tasks(selectedRealm)).tasks);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save note");
    }
  };

  const saveNote = async () => {
    if (!selectedPath) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await api.saveNote(selectedPath, draft);
      setNote(saved);
      await loadWorkspace(selectedRealm);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save note");
    } finally {
      setSaving(false);
    }
  };

  const createNote = (event: FormEvent) => {
    event.preventDefault();
    const title = realmName.trim();
    if (!title) return;
    api.createNote(selectedRealm, title)
      .then(async (created) => {
        setRealmName("");
        setShowCreateRealm(false);
        await selectNote(created.path);
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : "Unable to create note"));
  };

  const deleteNote = async () => {
    if (!selectedPath || !window.confirm(`Delete ${selectedPath}?`)) return;
    try {
      await api.deleteNote(selectedPath);
      await loadWorkspace(selectedRealm);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to delete note");
    }
  };

  const createTask = (event: FormEvent) => {
    event.preventDefault();
    const text = taskText.trim();
    if (!text) return;
    api.createTask(`${selectedRealm}/Tasks.md`, text)
      .then(() => api.tasks(selectedRealm))
      .then((result) => setTasks(result.tasks))
      .catch((caught) => setError(caught instanceof Error ? caught.message : "Unable to create task"));
  };

  const updateTask = async (task: SharedTask, done: boolean) => {
    try {
      const body: { path: string; line: number; done: boolean; blockId?: string } = {
        path: task.path,
        line: task.line,
        done,
      };
      if (task.blockId) body.blockId = task.blockId;
      await api.updateTask(task, done);
      setTasks((await api.tasks(selectedRealm)).tasks);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to update task");
    }
  };

  const removeTask = async (task: SharedTask) => {
    try {
      const body: { path: string; line: number; blockId?: string } = {
        path: task.path,
        line: task.line,
      };
      if (task.blockId) body.blockId = task.blockId;
      await api.removeTask(task);
      setTasks((await api.tasks(selectedRealm)).tasks);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to remove task");
    }
  };

  const commitTask = async (task: SharedTask) => {
    try {
      await api.commitTask(task);
      setTasks((await api.tasks(selectedRealm)).tasks);
      await loadWorkspace(selectedRealm);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to commit task");
    }
  };

  const createProject = (event: FormEvent) => {
    event.preventDefault();
    const name = projectName.trim();
    if (!name) return;
    api.createProject(selectedRealm, name)
      .then(() => api.projects(selectedRealm))
      .then((result) => setProjects(result.projects))
      .catch((caught) => setError(caught instanceof Error ? caught.message : "Unable to create project"));
  };

  const openProject = async (project: SharedProject) => {
    const realm = project.path.split("/")[0] ?? selectedRealm;
    setSelectedRealm(realm);
    const projectNote = await api.notes(project.index_path);
    setNote(projectNote);
    setDraft(projectNote.content);
    setSelectedPath(project.index_path);
    setView("notes");
    const links = await api.backlinks(project.index_path);
    setBacklinks(links.links);
  };

  const saveDaily = async () => {
    if (!daily) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await api.saveNote(daily.path, dailyDraft);
      setDaily(saved);
      await loadWorkspace(selectedRealm);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save Daily Note");
    } finally {
      setSaving(false);
    }
  };

  const createRealm = (event: FormEvent) => {
    event.preventDefault();
    const name = realmName.trim();
    if (!name) return;
    api.createRealm(name)
      .then(async (created) => {
        setRealmName("");
        setShowCreateRealm(false);
        await selectRealm(created.path);
      })
      .catch((caught) => setError(caught instanceof Error ? caught.message : "Unable to create Realm"));
  };

  const reindex = async () => {
    setError(null);
    try {
      await api.reindex();
      await loadWorkspace(selectedRealm);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to reindex");
    }
  };

  const stopService = async () => {
    setError(null);
    try {
      await api.stop();
      setStatus({ ...emptyStatus, ok: false });
      setLogs("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to stop Service");
    }
  };

  return (
    <div className="app-shell" style={realmStyle}>
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">A</div>
          <div><strong>Ascend Realms</strong><span>local-first workspace</span></div>
        </div>
        <div className="topbar-actions">
          <span className={`status-pill ${status.ok ? "online" : ""}`}><i />{status.ok ? `Service · ${status.port}` : "Service offline"}</span>
          <button className="ghost-button" onClick={() => void loadWorkspace(selectedRealm)} disabled={loading}>Refresh</button>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar">
          <div className="sidebar-head"><span>REALMS</span><button className="icon-button" title="Create Realm" onClick={() => setShowCreateRealm((value) => !value)} type="button">+</button></div>
          {showCreateRealm && (
            <form className="inline-form" onSubmit={createRealm}>
              <input autoFocus value={realmName} onChange={(event) => setRealmName(event.target.value)} placeholder="Realm name" />
              <button type="submit">Add</button>
            </form>
          )}
          <nav className="realm-list">
            {realms.map((realm) => (
              <button key={realm.path} className={`realm-button ${realm.path === selectedRealm ? "active" : ""}`} onClick={() => void selectRealm(realm.path)} type="button">
                <span>{realm.path === "Core" ? "◆" : "◇"}</span>{realm.name}
              </button>
            ))}
          </nav>
          <div className="sidebar-head file-head"><span>FILES</span><button className="icon-button" title="New note" onClick={() => { setRealmName(""); setShowCreateRealm(true); }} type="button">+</button></div>
          {loading ? <div className="muted small">Loading workspace…</div> : <Tree items={realmFiles} selectedPath={selectedPath} onSelect={(path) => void selectNote(path)} />}
        </aside>

        <main className="main-column">
          <nav className="view-tabs">
            {(["notes", "tasks", "daily", "projects", "search", "settings"] as View[]).map((item) => (
              <button key={item} className={view === item ? "active" : ""} onClick={() => setView(item)} type="button">{item}</button>
            ))}
          </nav>
          {error && <div className="error-banner">{error}<button onClick={() => setError(null)} type="button">×</button></div>}

          {view === "notes" && (pins.length > 0 || (openTabs[selectedRealm] ?? []).length > 0) && (
            <div className="note-tabs" role="tablist">
              {pins.map((pin) => (
                <button
                  key={`pin-${pin}`}
                  className={`note-tab pinned ${selectedPath === pin ? "active" : ""}`}
                  onClick={() => void selectNote(pin)}
                  title={pin}
                  role="tab"
                  aria-selected={selectedPath === pin}
                  type="button"
                >
                  <span className="pin-mark" aria-hidden="true">|</span>
                  {pin.split("/").pop()?.replace(/\.md$/, "")}
                </button>
              ))}
              {(openTabs[selectedRealm] ?? [])
                .filter((path) => !pins.includes(path))
                .map((path) => (
                  <span key={path} className={`note-tab ${selectedPath === path ? "active" : ""}`}>
                    <button onClick={() => void selectNote(path)} title={path} role="tab" aria-selected={selectedPath === path} type="button">
                      {path.split("/").pop()?.replace(/\.md$/, "")}
                    </button>
                    <button className="tab-close" onClick={() => closeTab(path)} title="Close tab" aria-label={`Close ${path}`} type="button">×</button>
                  </span>
                ))}
            </div>
          )}

          {view === "notes" && selectedPath ? (
            <section className="editor-card">
              <div className="editor-toolbar">
                <div><span className="eyebrow">NOTE</span><h1>{note.title || "Untitled note"}</h1></div>
                <div className="toolbar-actions">
                  <button
                    className={`ghost-button ${pins.includes(selectedPath) ? "active" : ""}`}
                    onClick={() => void togglePin(selectedPath)}
                    title={pins.length >= 3 && !pins.includes(selectedPath) ? "Pinning this drops the oldest pin" : undefined}
                    type="button"
                  >
                    {pins.includes(selectedPath) ? "Unpin" : "Pin"}
                  </button>
                  <button className="ghost-button" onClick={() => void deleteNote()} type="button">Delete</button>
                  <button className="primary-button" onClick={() => void saveNote()} disabled={saving}>{saving ? "Saving…" : "Save note"}</button>
                </div>
              </div>
              <NoteEditor
                content={draft}
                onChange={setDraft}
                onAction={(content) => void persistNow(selectedPath, content)}
              />
              <div className="editor-footer"><span>{draft.length.toLocaleString()} characters</span><span>Markdown</span></div>
            </section>
          ) : view === "notes" ? (
            <div className="empty-state">
              <div className="empty-glyph">A</div>
              <h1>Your next thought starts here.</h1>
              <p>Select a file from the left, or create a new note in the current Realm.</p>
              <button className="primary-button" onClick={() => { setRealmName(""); setShowCreateRealm(true); }} type="button">Create a note</button>
            </div>
          ) : null}

          {view === "tasks" && (
            <section className="panel-grid">
              <div className="card task-card">
                <SectionTitle action={<form className="task-form" onSubmit={createTask}>
                  <input value={taskText} onChange={(event) => setTaskText(event.target.value)} placeholder="Capture a task…" aria-label="New task" />
                  <button className="primary-button compact" type="submit">Add</button>
                </form>}><span className="section-count">{tasks.length} tasks</span></SectionTitle>
                <div className="task-list">
                  {tasks.length === 0 ? <div className="muted small">No tasks in this Realm yet.</div> : tasks.map((task) => (
                    <div key={`${task.path}-${task.line}`} className={`task-row ${task.done ? "done" : ""}`} style={{ "--indent": `${Math.min((task.indent ?? 0) * 14, 56)}px` } as CSSProperties}>
                      <button className={`check-button ${task.done ? "checked" : ""}`} onClick={() => void updateTask(task, !task.done)} title={task.done ? "Reopen task" : "Complete task"} type="button">{task.done ? "✓" : ""}</button>
                      <div className="task-copy" style={{ paddingLeft: `${8 + Math.min((task.indent ?? 0) * 14, 56)}px` }}>
                        <strong>{task.text}</strong><span>{task.path}:{task.line}{task.blockId ? ` · ^${task.blockId}` : ""}</span>
                      </div>
                      <div className="task-actions"><button onClick={() => void commitTask(task)} type="button">Commit</button><button onClick={() => void removeTask(task)} type="button">Remove</button></div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="card tip-card">
                <span className="eyebrow">WORKFLOW</span><h3>Capture → commit → review</h3>
                <p>Tasks live in Markdown beside your notes. Commit a task to today's Daily Note, then revisit unfinished work during yesterday's review.</p>
                <div className="metric"><strong>{tasks.filter((task) => !task.done).length}</strong><span>open tasks</span></div>
              </div>
            </section>
          )}

          {view === "daily" && daily ? (
            <section className="panel-grid">
              <div className="card daily-card">
                <SectionTitle action={<button className="ghost-button" onClick={() => void saveDaily()} disabled={saving} type="button">{saving ? "Saving…" : "Save Daily"}</button>}><span className="section-count">{daily.title}</span></SectionTitle>
                <div className="daily-editor">
                  <NoteEditor
                    content={dailyDraft}
                    onChange={setDailyDraft}
                    onAction={(content) => void persistNow(daily.path, content)}
                  />
                </div>
                <div className="editor-footer"><span>{daily.path}</span><span>Updated {formatDateTime(daily.updated_at)}</span></div>
              </div>
              <div className="card tip-card"><span className="eyebrow">TODAY</span><h3>A calm place to plan</h3><p>Commit tasks from the Task Pool to this Daily Note. The note is plain Markdown, so it stays portable and easy to inspect.</p><div className="metric"><strong>{tasks.filter((task) => !task.done).length}</strong><span>open tasks</span></div></div>
            </section>
          ) : view === "daily" ? <div className="empty-state compact-empty"><h2>Daily Note</h2><p>Opening today's plain Markdown note.</p></div> : null}

          {view === "projects" && (
            <section className="panel-grid">
              <div className="card">
                <SectionTitle action={<form className="task-form" onSubmit={createProject}>
                  <input value={projectName} onChange={(event) => setProjectName(event.target.value)} placeholder="Project name…" aria-label="New project" />
                  <button className="primary-button compact" type="submit">Create</button>
                </form>}><span className="section-count">{projects.length} projects</span></SectionTitle>
                <div className="project-list">
                  {projects.length === 0 ? <div className="muted small">No projects in this Realm yet.</div> : projects.map((project) => (
                    <button key={project.path} className="project-row" onClick={() => void openProject(project)} type="button">
                      <div className="project-copy"><strong>{project.name}</strong><span>{project.path}</span></div>
                      <span className="badge">{project.task_count} tasks</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="card tip-card">
                <span className="eyebrow">STRUCTURE</span><h3>A project is a folder</h3>
                <p>Each project is a folder with an <code>index.md</code>, so it stays a normal part of the vault. Task counts roll up from every note inside it.</p>
              </div>
            </section>
          )}

          {view === "search" && (
            <section className="card search-card">
              <SectionTitle><span className="section-count">Search</span></SectionTitle>
              <input className="search-input" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search titles and contents…" aria-label="Search notes" />
              <div className="search-results">
                {searchQuery.trim().length < 2 ? (
                  <div className="muted small">Type at least two characters.</div>
                ) : searchResults.length === 0 ? (
                  <div className="muted small">No notes match “{searchQuery}”.</div>
                ) : searchResults.map((result) => (
                  <button key={result.path} className="search-row" onClick={() => void selectNote(result.path, result.realm)} type="button">
                    <strong>{result.title}</strong>
                    <span>{result.path} · {formatDateTime(result.updated_at)}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {view === "settings" && (
            <section className="panel-grid">
              <div className="card">
                <SectionTitle><span className="section-count">Service</span></SectionTitle>
                <dl className="status-grid">
                  <div><dt>State</dt><dd>{status.ok ? "Running" : "Offline"}</dd></div>
                  <div><dt>Port</dt><dd>{status.port || "—"}</dd></div>
                  <div><dt>Vault</dt><dd className="mono">{status.vault || "—"}</dd></div>
                  <div><dt>Environment</dt><dd>{status.environment}</dd></div>
                  <div><dt>Uptime</dt><dd>{status.uptimeSeconds ? `${Math.floor(status.uptimeSeconds / 60)}m ${status.uptimeSeconds % 60}s` : "—"}</dd></div>
                  <div><dt>Git</dt><dd>{status.gitState || "—"}</dd></div>
                  <div><dt>Indexed</dt><dd>{status.indexCount}</dd></div>
                </dl>
                <div className="toolbar-actions">
                  <button className="ghost-button" onClick={() => void reindex()} type="button">Reindex</button>
                  <button className="ghost-button danger" onClick={() => void stopService()} type="button">Stop Service</button>
                </div>
              </div>
              <div className="card">
                <SectionTitle><span className="section-count">Recent log</span></SectionTitle>
                <pre className="log-view">{logs || "No log output yet."}</pre>
              </div>
            </section>
          )}
        </main>

        <aside className="rail">
          {view === "notes" && selectedPath ? (
            <>
              <div className="card">
                <SectionTitle><span className="section-count">Preview</span></SectionTitle>
                <div className="preview" dangerouslySetInnerHTML={{ __html: renderMarkdown(draft) }} />
              </div>
              <div className="card">
                <SectionTitle><span className="section-count">Backlinks</span></SectionTitle>
                {backlinks.length === 0 ? <div className="muted small">Nothing links here yet.</div> : (
                  <div className="backlink-list">
                    {backlinks.map((link) => (
                      <button key={link} className="backlink-row" onClick={() => void selectNote(link)} type="button">{link}</button>
                    ))}
                  </div>
                )}
              </div>
              <div className="card">
                <SectionTitle><span className="section-count">Details</span></SectionTitle>
                <dl className="status-grid">
                  <div><dt>Realm</dt><dd>{note.realm}</dd></div>
                  <div><dt>Updated</dt><dd>{formatDateTime(note.updated_at)}</dd></div>
                  <div><dt>Path</dt><dd className="mono">{note.path}</dd></div>
                </dl>
              </div>
            </>
          ) : (
            <div className="card tip-card">
              <span className="eyebrow">REALM</span><h3>{selectedRealm}</h3>
              <p>{files.filter((file) => file.startsWith(`${selectedRealm}/`)).length} notes · {tasks.filter((task) => !task.done).length} open tasks · {projects.length} projects</p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
