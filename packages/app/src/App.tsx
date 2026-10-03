import { useCallback, useEffect, useMemo, useState, type CSSProperties, type FormEvent } from "react";
import type { Note as SharedNote, Project as SharedProject, Realm as SharedRealm, Task as SharedTask } from "@ascend/shared";
import { api } from "./api";
import { isDotfileNote, RealmTabs, Widget, widgetsFor, type Span } from "./layout";
import { FileExplorer } from "./explorer/FileExplorer";
import { Rail, type PanelId } from "./panels/Rail";
import { RightPanel } from "./panels/RightPanel";
import {
  NotesWidget,
  ProjectsWidget,
  TaskPoolWidget,
  TaskWidget,
  YesterdayWidget,
} from "./widgets";

const EMPTY_NOTE: SharedNote = {
  path: "",
  id: undefined,
  title: "",
  content: "",
  realm: "Core",
  updated_at: "",
};

export function App() {
  const [realms, setRealms] = useState<SharedRealm[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const [selectedRealm, setSelectedRealm] = useState("Core");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [note, setNote] = useState<SharedNote>(EMPTY_NOTE);
  const [draft, setDraft] = useState("");
  const [tasks, setTasks] = useState<SharedTask[]>([]);
  const [yesterday, setYesterday] = useState<SharedTask[]>([]);
  const [projects, setProjects] = useState<SharedProject[]>([]);
  const [pins, setPins] = useState<string[]>([]);
  const [openTabs, setOpenTabs] = useState<Record<string, string[]>>({});
  const [panel, setPanel] = useState<PanelId | null>(null);
  const [taskText, setTaskText] = useState("");
  const [realmDraft, setRealmDraft] = useState({ name: "", purpose: "" });
  const [creatingRealm, setCreatingRealm] = useState(false);
  const [status, setStatus] = useState({ ok: false, port: 0, gitState: "unavailable" });
  const [inboxCount, setInboxCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const realm = realms.find((item) => item.path === selectedRealm);
  const widgets = useMemo(() => widgetsFor(realm), [realm]);

  // Switching Realm repaints the workspace from that Realm's own `view:` block.
  const realmStyle = useMemo<CSSProperties>(() => {
    const view = realm?.config.view;
    if (!view || typeof view !== "object") return {};
    const { background, accent } = view as Record<string, unknown>;
    // `background` is the Realm's dark hue: the wash behind the whole canvas.
    // Typography is deliberately not switched per Realm — the screenshots use
    // one interface face throughout, and colour carries the identity.
    return {
      ...(typeof background === "string" ? { "--wash": background } : {}),
      ...(typeof accent === "string" ? { "--accent": accent } : {}),
    } as CSSProperties;
  }, [realm]);

  const openTab = useCallback((path: string, forRealm: string) => {
    setOpenTabs((current) => {
      const existing = current[forRealm] ?? [];
      return existing.includes(path) ? current : { ...current, [forRealm]: [...existing, path] };
    });
  }, []);

  const openNote = useCallback(async (path: string) => {
    const owner = path.split("/")[0] ?? "Core";
    openTab(path, owner);
    setSelectedPath(path);
    const next = await api.notes(path);
    setNote(next);
    setDraft(next.content);
  }, [openTab]);

  const load = useCallback(async (nextRealm: string, keepPath: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const [bootstrap, statusData] = await Promise.all([api.bootstrap(), api.status()]);
      setFiles(bootstrap.files);
      setRealms(bootstrap.realms);
      setInboxCount(bootstrap.inboxCount ?? 0);
      setStatus({ ok: statusData.ok, port: statusData.port, gitState: statusData.gitState });

      const realmPath = bootstrap.realms.some((item) => item.path === nextRealm)
        ? nextRealm
        : bootstrap.realms[0]?.path ?? "Core";
      setSelectedRealm(realmPath);

      // Today's Daily Note is created on demand and is what the user lands on:
      // DESIGN.md §5 makes the plan the first thing you see.
      const [taskData, projectData, pinData, yesterdayData, dailyNote] = await Promise.all([
        api.tasks(realmPath),
        api.projects(realmPath),
        api.pins().catch(() => ({ pins: [] })),
        api.yesterday().catch(() => ({ tasks: [] as SharedTask[] })),
        api.daily().catch(() => null),
      ]);
      const daily = realmPath === "Core" ? dailyNote?.path ?? null : null;
      setTasks(taskData.tasks);
      setProjects(projectData.projects);
      setPins(pinData.pins);
      setYesterday(yesterdayData.tasks);

      // Keep whatever is open. This also runs on the focus rescan, where
      // re-picking a file would throw the user out of the note they are in.
      const keep = keepPath && bootstrap.files.includes(keepPath) ? keepPath : null;
      // Never land the user in `.realm.md`: it is configuration, not a note.
      const fallback = bootstrap.files.find(
        (file) => file.startsWith(`${realmPath}/`) && !isDotfileNote(file),
      ) ?? null;
      const target = keep ?? daily ?? fallback;
      if (target) await openNote(target);
      else {
        setSelectedPath(null);
        setNote(EMPTY_NOTE);
        setDraft("");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load workspace");
    } finally {
      setLoading(false);
    }
  }, [openNote]);

  useEffect(() => {
    void load("Core", null);
    // Once, on mount; `load` is stable and re-running it here would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onFocus = () => {
      void api.rescan()
        .then((result) => (result.changed > 0 || result.removed > 0 ? load(selectedRealm, selectedPath) : undefined))
        .catch(() => undefined);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load, selectedRealm, selectedPath]);

  const refreshTasks = useCallback(async (forRealm: string) => {
    const [taskData, yesterdayData] = await Promise.all([
      api.tasks(forRealm),
      api.yesterday().catch(() => ({ tasks: [] as SharedTask[] })),
    ]);
    setTasks(taskData.tasks);
    setYesterday(yesterdayData.tasks);
  }, []);

  const guard = async (work: () => Promise<void>, message: string) => {
    setError(null);
    try {
      await work();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : message);
    }
  };

  const selectRealm = (next: string) => void guard(() => load(next, null), "Unable to switch Realm");

  /**
   * A checkbox ticked in the editor. The note is saved first so nothing typed
   * alongside it is lost, then the completion goes through the task route —
   * which is the only thing that cascades through subtasks and reaches the
   * other copy of a committed task (ADR-0008).
   */
  const persistToggle = (path: string, change: { content: string; line: number; done: boolean }) =>
    void guard(async () => {
      await api.saveNote(path, change.content);
      await api.completeLine(path, change.line, change.done);
      await load(selectedRealm, path);
    }, "Unable to save note");

  const createRealm = (event: FormEvent) => {
    event.preventDefault();
    const name = realmDraft.name.trim();
    if (!name) return;
    void guard(async () => {
      const created = await api.createRealm(name, realmDraft.purpose.trim());
      setRealmDraft({ name: "", purpose: "" });
      setCreatingRealm(false);
      await load(created.path, null);
    }, "Unable to create Realm");
  };

  const createNote = (folder: string = selectedRealm) => void guard(async () => {
    const title = window.prompt(`New note in ${folder}/`);
    const trimmed = title?.trim();
    if (!trimmed) return;
    // The folder a note lands in is the folder the user asked from, which is
    // also how folders come into being: a Markdown vault has no empty ones.
    const slug = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "untitled";
    const created = await api.createNote(selectedRealm, trimmed, `${folder}/${slug}.md`);
    await load(selectedRealm, created.path);
  }, "Unable to create note");

  const createFolder = (parent: string = selectedRealm) => void guard(async () => {
    const name = window.prompt(`New folder in ${parent}/`);
    const trimmed = name?.trim();
    if (!trimmed) return;
    const slug = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "untitled";
    // A Markdown vault has no empty folders, so the folder is created by
    // creating its index note — the same shape ADR-0021 gives a project.
    const created = await api.createNote(selectedRealm, trimmed, `${parent}/${slug}/index.md`);
    await load(selectedRealm, created.path);
  }, "Unable to create folder");

  const createTask = (event: FormEvent) => {
    event.preventDefault();
    const text = taskText.trim();
    if (!text) return;
    void guard(async () => {
      await api.createTask(`${selectedRealm}/Tasks.md`, text);
      setTaskText("");
      await refreshTasks(selectedRealm);
    }, "Unable to add task");
  };

  const closeTab = (path: string) => {
    setOpenTabs((current) => ({
      ...current,
      [selectedRealm]: (current[selectedRealm] ?? []).filter((item) => item !== path),
    }));
    if (selectedPath !== path) return;
    const remaining = (openTabs[selectedRealm] ?? []).filter((item) => item !== path);
    const next = remaining.at(-1) ?? pins.at(-1);
    if (next) void openNote(next);
    else {
      setSelectedPath(null);
      setNote(EMPTY_NOTE);
      setDraft("");
    }
  };

  const togglePin = () => {
    if (!selectedPath) return;
    const next = pins.includes(selectedPath)
      ? pins.filter((pin) => pin !== selectedPath)
      : [...pins, selectedPath].slice(-3);
    setPins(next);
    void api.setPins(next).catch(() => setError("Unable to save pins"));
  };

  const renderWidget = (id: string, span: Span, open: boolean) => {
    switch (id) {
      case "notes":
        return (
          <Widget
            key={id}
            title="Notes"
            span={span}
            defaultOpen={open}
            action={selectedPath ? (
              <button className="text-button" onClick={togglePin} type="button">
                {pins.includes(selectedPath) ? "Unpin" : "Pin"}
              </button>
            ) : undefined}
          >
            <NotesWidget
              tabs={openTabs[selectedRealm] ?? []}
              pins={pins}
              selectedPath={selectedPath}
              note={note}
              draft={draft}
              onSelect={(path) => void openNote(path)}
              onClose={closeTab}
              onChange={setDraft}
              onAction={(change) => selectedPath && persistToggle(selectedPath, change)}
              emptyAction={createNote}
            />
          </Widget>
        );
      case "task-pool":
        return (
          <Widget
            key={id}
            title="Task Pool"
            span={span}
            defaultOpen={open}
            action={<TaskWidget value={taskText} onChange={setTaskText} onSubmit={createTask} destination={`${selectedRealm}/Tasks`} />}
          >
            <TaskPoolWidget
              tasks={tasks}
              realm={selectedRealm}
              onCommit={(task) => void guard(async () => {
                await api.commitTask(task);
                await refreshTasks(selectedRealm);
              }, "Unable to commit task")}
              onToggle={(task, done) => void guard(async () => {
                await api.updateTask(task, done);
                await refreshTasks(selectedRealm);
              }, "Unable to update task")}
              onRemove={(task) => void guard(async () => {
                await api.removeTask(task);
                await refreshTasks(selectedRealm);
              }, "Unable to remove task")}
            />
          </Widget>
        );
      case "projects":
        return (
          <Widget key={id} title="Projects" span={span} defaultOpen={open}>
            <ProjectsWidget projects={projects} onOpen={(project) => void openNote(project.index_path)} />
          </Widget>
        );
      case "yesterday-review":
        // It leaves the page entirely when nothing is pending: an empty review
        // is worse than no review.
        if (yesterday.length === 0) return null;
        return (
          <Widget key={id} title="Yesterday's Review" span={span} defaultOpen={open}>
            <YesterdayWidget
              tasks={yesterday}
              onComplete={(task) => void guard(async () => {
                await api.updateTask(task, true);
                await refreshTasks(selectedRealm);
              }, "Unable to complete task")}
              onCarry={(task) => void guard(async () => {
                await api.carryTask(task);
                await load(selectedRealm, selectedPath);
              }, "Unable to carry task")}
              onDefer={(task) => void guard(async () => {
                await api.deferTask(task);
                await refreshTasks(selectedRealm);
              }, "Unable to defer task")}
              onRemove={(task) => void guard(async () => {
                await api.removeTask(task);
                await refreshTasks(selectedRealm);
              }, "Unable to remove task")}
            />
          </Widget>
        );
      default:
        return null;
    }
  };

  return (
    <div className={`app-shell ${panel ? "with-panel" : ""}`} style={realmStyle}>
      <RealmTabs
        realms={realms}
        selected={selectedRealm}
        gitState={status.gitState}
        onSelect={selectRealm}
        onCreate={() => setCreatingRealm(true)}
      />

      <div className="workspace">
        <FileExplorer
          realm={selectedRealm}
          purpose={typeof realm?.config.purpose === "string" ? realm.config.purpose : undefined}
          files={files}
          selected={selectedPath}
          inboxCount={inboxCount}
          loading={loading}
          onSelect={(path) => void openNote(path)}
          onNewNote={createNote}
          onNewFolder={createFolder}
        />

        <main className="page">
          {error && (
            <div className="error-banner">{error}<button onClick={() => setError(null)} type="button">×</button></div>
          )}
          <div className="page-inner">
            {widgets.map((config) => renderWidget(config.id, config.span, config.open))}
          </div>
        </main>

        {panel && (
          <RightPanel
            panel={panel}
            realm={selectedRealm}
            note={note}
            draft={draft}
            onSelect={(path) => void openNote(path)}
            onCreateProject={async (name) => {
              const created = await api.createProject(selectedRealm, name);
              await load(selectedRealm, created.index_path);
            }}
            onClose={() => setPanel(null)}
          />
        )}
      </div>

      <Rail
        open={panel}
        onToggle={(id) => setPanel((current) => (current === id ? null : id))}
      />

      <div
        className={`service-dot ${status.ok ? "ok" : ""}`}
        title={status.ok ? `Service on ${status.port}` : "Service offline"}
      />

      {creatingRealm && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="New Realm">
          <form className="overlay-card" onSubmit={createRealm}>
            <h2>A new Realm</h2>
            <p className="muted">
              A Realm is an area of work with its own notes, its own look and its own widgets.
              Switching into it should feel like walking into a different room.
            </p>
            <label htmlFor="realm-name">Name</label>
            <input
              id="realm-name"
              autoFocus
              value={realmDraft.name}
              onChange={(event) => setRealmDraft((value) => ({ ...value, name: event.target.value }))}
              placeholder="Coding, Studying, Writing…"
            />
            <label htmlFor="realm-purpose">What is it for?</label>
            <input
              id="realm-purpose"
              value={realmDraft.purpose}
              onChange={(event) => setRealmDraft((value) => ({ ...value, purpose: event.target.value }))}
              placeholder="One line. The Steward reads this first."
            />
            <div className="overlay-actions">
              <button className="ghost-button" onClick={() => setCreatingRealm(false)} type="button">Cancel</button>
              <button className="primary-button" type="submit">Create Realm</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
