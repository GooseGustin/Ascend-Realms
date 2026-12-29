import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import type {
  Project as SharedProject,
  Realm as SharedRealm,
  Task as SharedTask,
} from "@ascend/shared";
import { hasEnded, isLightColour, localDateString, PRESETS_PATH, resolveTaskInput } from "@ascend/shared";
import {
  api,
  describeError,
  type Collapsed,
  type ErrorReport,
  type ReadingPosition,
  type ViewState,
} from "./api";
import { toWebp } from "./media";
import { FocusSettings } from "./focus/FocusSettings";
import { RealmSettings } from "./settings/RealmSettings";
import {
  isDotfileNote,
  type LayoutEntry,
  readLayout,
  RealmTabs,
  realmNumber,
  Widget,
  widgetIsOpen,
  widgetsFor,
  withWidgetCollapsed,
  type WidgetConfig,
} from "./layout";
import { NoteTabs } from "./notes/NoteTabs";
import { NoteSwitcher } from "./notes/NoteSwitcher";
import { type SaveState, useNoteSession } from "./notes/noteSession";
import { isDailyNotePath, rollDailyPin } from "./notes/dailyPin";
import { NewItemDialog, type NewItemKind } from "./explorer/NewItemDialog";
import { RenameDialog } from "./explorer/RenameDialog";
import { shortcutFor } from "./shortcuts";
import type { LinkTarget } from "./decorations";
import { PoolHead, TaskPoolWidget } from "./tasks/TaskPool";
import { CaptureOverlay } from "./tasks/CaptureOverlay";
import { FileExplorer, SidebarEdge } from "./explorer/FileExplorer";
import {
  pruneFolders,
  remapPathKeys,
  revealNote,
  withFolder,
  type FolderChoices,
} from "./explorer/folderState";
import { prunePositions, withPosition } from "./notes/readingPosition";
import { pruneLocked, withLock } from "./notes/noteLock";
import type { PositionReport } from "./NoteEditor";
import {
  DestinationPicker,
  type RelocateMode,
  type RelocateRequest,
} from "./explorer/DestinationPicker";
import { Rail, type PanelId } from "./panels/Rail";
import { RightPanel } from "./panels/RightPanel";
import { createOutlineLink } from "./outline";
import { BacklinksWidget, NotesWidget, ProjectsWidget, YesterdayWidget } from "./widgets";
import { CalendarWidget, serviceCalendar } from "./calendar/CalendarWidget";
import { viewOf } from "./calendar/model";
import { FlashcardsWidget } from "./flashcards/FlashcardsWidget";
import { withEntrySource } from "./flashcards/model";

import { GitConsentPanel } from "./GitConsent";
import { ImportRealmDialog } from "./ImportRealmDialog";
import { ASCEND_VERSION, type GitStatus, isNotice, versionMessage } from "@ascend/shared";
import { connectServiceEvents, documentPresence } from "./events";
import { addToast, noticeToast, Toasts, type Toast } from "./Toasts";

/**
 * What the live region reads out. "Unsaved" is left silent: it would be
 * spoken at the start of every burst of typing, and the save that follows a
 * moment later is the part worth hearing.
 */
const SAVE_ANNOUNCEMENT: Record<SaveState, string> = {
  saved: "All changes saved",
  saving: "Saving…",
  unsaved: "",
  conflict: "The note changed on disk while you were typing. Choose which version to keep.",
};

/** The Right Panel's accessible name, per panel. */
const PANEL_NAMES: Record<PanelId, string> = {
  outline: "Outline and backlinks",
  highlights: "Highlights and footnotes",
  search: "Search",
  project: "New project",
  triage: "Triage",
  chat: "The Steward",
  dungeon: "Dungeon",
};

/** How many recently opened notes the switcher remembers. */
const RECENT_LIMIT = 20;

/**
 * The open lines the Task Pool shows for one Realm. Core is the hub, so its
 * pool also carries every other Realm's pool, each fetched by the same
 * per-Realm query the Realm itself uses; the widget splits them back out.
 */
async function poolTasks(realm: string, realms: readonly SharedRealm[]): Promise<SharedTask[]> {
  if (realm !== "Core") return (await api.tasks(realm)).tasks;
  const others = realms.filter((item) => item.path !== "Core").map((item) => item.path);
  const results = await Promise.all(["Core", ...others].map((path) => api.tasks(path)));
  return results.flatMap((result) => result.tasks);
}

/**
 * The folders the Flashcards source picker offers. Defined once, outside
 * the component, so the widget's effect that loads them does not rerun on
 * every App render.
 */
async function loadRealmFolders(realm: string): Promise<string[]> {
  return (await api.realmFolders(realm)).folders;
}

/** The workspace shell: all state, all data loading, and the one keyboard listener. */
/**
 * The vault's Private paths. A failure reads as none: the lock icons are a
 * convenience, and they must never keep the workspace from loading.
 */
async function readPrivatePaths(): Promise<string[]> {
  const result = await api.privatePaths().catch(() => undefined);
  return Array.isArray(result?.paths) ? result.paths : [];
}

export function App() {
  const [realms, setRealms] = useState<SharedRealm[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const [selectedRealm, setSelectedRealm] = useState("Core");
  /** Where the user was, mirrored from the Service; see the mount effect. */
  const viewState = useRef<ViewState>({ realm: null, notes: {}, tabs: {}, collapsed: {}, folders: {}, positions: {}, locked: {} });
  /** False until the stored view state is read, so the default Core is never saved over it. */
  const viewStateReady = useRef(false);
  /** The pending debounced view-state save, so a later change reschedules it. */
  const viewSaveTimer = useRef<number | undefined>(undefined);
  /** Saves the view state shortly after the last change; every call restarts the wait. */
  const scheduleViewSave = useCallback(() => {
    window.clearTimeout(viewSaveTimer.current);
    viewSaveTimer.current = window.setTimeout(
      () => void api.setViewState(viewState.current).catch(() => undefined),
      300,
    );
  }, []);
  /**
   * False until the first load lands. Before then the shell would draw Core,
   * empty, which then jumped to where the user really was; a bare canvas
   * stands in instead.
   */
  const [ready, setReady] = useState(false);
  /**
   * Bumped by every `load`, so a slow load (the first of two quick Realm
   * switches) can tell it was superseded and drop what it fetched rather
   * than paint one Realm's tasks under another.
   */
  const loadGeneration = useRef(0);
  const [tasks, setTasks] = useState<SharedTask[]>([]);
  const [yesterday, setYesterday] = useState<SharedTask[]>([]);
  const [projects, setProjects] = useState<SharedProject[]>([]);
  const [pins, setPins] = useState<string[]>([]);
  const [openTabs, setOpenTabs] = useState<Record<string, string[]>>({});
  const [panel, setPanel] = useState<PanelId | null>(null);
  /** Bumped by Mod+J, so the Dungeon launcher moves focus to Start even when already open. */
  const [dungeonFocus, setDungeonFocus] = useState(0);
  /**
   * The Focus settings page, when open. Opened from the launcher it carries a
   * way to pick a Preset back into the launcher; from the gear it does not.
   */
  const [focusSettings, setFocusSettings] = useState<{
    choose: ((name: string) => void) | undefined;
  } | null>(null);
  /** Settings → Realms, when open. The gear opens it; its tab switches to Focus settings. */
  const [realmSettings, setRealmSettings] = useState<"realms" | "trash" | "import" | "export" | "git" | null>(null);
  /** Moves when Core/Presets.md may have changed, so every view of the Presets reads them again. */
  const [presetRevision, setPresetRevision] = useState(0);
  // Bumped whenever a review was logged, here or elsewhere, so every
  // Flashcards widget reads its counts again and overlapping decks agree.
  const [cardsRevision, setCardsRevision] = useState(0);
  /** Bumped on every `index.changed` for a note, so each Calendar widget reads its range again. */
  const [calendarRevision, setCalendarRevision] = useState(0);
  /** Moves on each `protection.gap` event, so an open Focus settings page re-reads its gaps. */
  const [gapRevision, setGapRevision] = useState(0);
  const [taskText, setTaskText] = useState("");
  const [realmDraft, setRealmDraft] = useState({ name: "", purpose: "" });
  const [creatingRealm, setCreatingRealm] = useState(false);
  const [importingRealm, setImportingRealm] = useState(false);
  const [status, setStatus] = useState({ ok: false, port: 0, gitState: "unavailable" });
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [showGitConsent, setShowGitConsent] = useState(false);
  const [inboxCount, setInboxCount] = useState(0);
  /** Vault paths marked Private, for the explorer's lock icons. */
  const [privatePaths, setPrivatePaths] = useState<string[]>([]);
  /** DESIGN.md §5: the Pool shows top-level lines by default. */
  const [flatPool, setFlatPool] = useState(false);
  const [showEndedTasks, setShowEndedTasks] = useState(false);
  const [taskProblem, setTaskProblem] = useState<string | undefined>(undefined);
  const [relocating, setRelocating] = useState<RelocateRequest | null>(null);
  /** The line to mark after following a link into a note. */
  const [highlightLine, setHighlightLine] = useState<number | undefined>(undefined);

  /** The New note / New folder dialog, when open, and the folder it creates in. */
  const [creating, setCreating] = useState<{ kind: NewItemKind; folder: string } | null>(null);
  /** The vault path of the note or folder the Rename dialog is open for. */
  const [renaming, setRenaming] = useState<string | null>(null);
  /** The Mod+P note switcher. */
  const [switching, setSwitching] = useState(false);
  /** Notes opened this session, most recent first, for the switcher. */
  const [recent, setRecent] = useState<string[]>([]);

  const [backlinks, setBacklinks] = useState<
    { path: string; title: string; blockId?: string; blockText?: string; raw: string }[]
  >([]);
  /** Left sidebar collapsed state */
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  /** Capture overlay state */
  const [showCapture, setShowCapture] = useState(false);
  /**
   * Which widgets the user collapsed or expanded, per Realm and widget key. A
   * widget not in here uses its `.realm.md` `open:` value. It is saved with
   * the view state, so it survives a reload on this machine, and never in
   * `.realm.md`, where every click would become a git commit (ADR-0035).
   */
  const [collapsed, setCollapsed] = useState<Collapsed>({});
  /**
   * The explorer folders the user opened or closed by hand, by folder path.
   * A folder with no entry is collapsed unless an open tab is inside it. Saved
   * with the view state, so the choice survives a reload.
   */
  const [folders, setFolders] = useState<FolderChoices>({});
  /**
   * The notes locked read-only in the editor, by path. Saved with the view
   * state, never in a note's frontmatter, so the vault stays free of app state.
   * The lock guards the editor only; the Service and the other widgets still write.
   */
  const [locked, setLocked] = useState<Record<string, true>>({});
  /** Carries the note editor's headings and cursor to the Outline panel, and jumps back. */
  const outline = useMemo(() => createOutlineLink(), []);

  const [loading, setLoading] = useState(true);
  const [error, setErrorReport] = useState<ErrorReport | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);

  /**
   * Says so, in plain words, when this app and the Service are on different
   * releases (issue #165). The app is served by the Service, so this happens
   * only when a tab outlives an update or a stale copy is cached.
   */
  const announceVersion = (serviceVersion: string | undefined) => {
    const message = serviceVersion ? versionMessage(serviceVersion, ASCEND_VERSION, "app") : undefined;
    if (!message) return;
    setToasts((current) =>
      addToast(current, { id: "version-mismatch", kind: "reminder", title: "Versions differ", body: message, missed: false }),
    );
  };

  /**
   * The open note: its path, text, draft and save state all live in the
   * session, which orders every save, open and write (issue #42). Everything
   * here that writes a note tells it to re-read afterwards.
   */
  const { session, current: openNoteState } = useNoteSession({ onError: setErrorReport });
  const { path: selectedPath, note, draft, saveState, conflict } = openNoteState;
  /** The notes the explorer must keep visible: this Realm's open tabs and the selected note. */
  const explorerOpenNotes = useMemo(
    () => [...(openTabs[selectedRealm] ?? []), selectedPath],
    [openTabs, selectedRealm, selectedPath],
  );

  // Notices (a Reminder ringing, a Dungeon ending on its own) are raised on
  // the Service's clock and arrive over the socket; the tab only shows them.
  // The tab also says whether the user is looking at it, so the Service can
  // skip the browser notification while the toast is in front of them. One
  // connection for the life of the app.
  useEffect(
    () =>
      connectServiceEvents({
        presence: documentPresence(),
        onEvent: (event) => {
          // A write or a poll that touched Core/Presets.md, from this tab,
          // another one, or a hand edit the 30 s rescan found.
          if (event.type === "index.changed") {
            const paths = (event.payload as { paths?: unknown } | undefined)?.paths;
            if (!Array.isArray(paths) || paths.includes(PRESETS_PATH)) {
              setPresetRevision((count) => count + 1);
            }
            // A review was logged, or a note holding Cards changed: the
            // Flashcards counts may be out of date.
            if (
              !Array.isArray(paths) ||
              paths.some((item) => typeof item === "string" && item.endsWith(".md"))
            ) {
              setCardsRevision((count) => count + 1);
              // Tasks, Sessions and Schedule.md are all notes; the calendar draws them.
              setCalendarRevision((count) => count + 1);
            }
            // The open note changed on disk: our own save, a Service write
            // such as a stamped block id, or an edit in Obsidian. The session
            // re-reads it; a clean editor takes the file, a dirty one merges
            // or holds a conflict, and our own save reads back as no change.
            const open = session.snapshot().path;
            if (open !== null && (!Array.isArray(paths) || paths.includes(open))) {
              void session
                .refresh()
                .catch((caught: unknown) => setErrorReport(describeError(caught, `Unable to re-read ${open}`)));
            }
            // A Preset rename rewrites the `.realm.md` files that name it;
            // the launcher reads its default from the Realm configs held here.
            if (Array.isArray(paths) && paths.some((item) => typeof item === "string" && item.endsWith("/.realm.md"))) {
              void api
                .realms()
                .then((result) => setRealms(result.realms))
                .catch((caught: unknown) => setErrorReport(describeError(caught, "Unable to re-read the Realms")));
            }
            return;
          }
          if (event.type === "protection.gap") {
            setGapRevision((count) => count + 1);
            return;
          }
          if (event.type !== "notice.raised" || !isNotice(event.payload)) return;
          const toast = noticeToast(event.payload, Date.now());
          if (toast) setToasts((current) => addToast(current, toast));
        },
      }),
    // `session` is created once and never changes.
    [session],
  );
  /** A message the app composed itself, which already says what to do. */
  const setError = useCallback(
    (message: string | null) =>
      setErrorReport(message === null ? null : { message, hint: undefined }),
    [],
  );
  /** A failed request: names what failed and what to try (see `describeError`). */
  const reportError = useCallback(
    (caught: unknown, failed: string) => setErrorReport(describeError(caught, failed)),
    [],
  );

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
      // Text on an accent fill: white on most accents, dark on a pale one
      // such as Black & White's, where white text would vanish.
      ...(typeof accent === "string" && isLightColour(accent) ? { "--on-accent": "#111111" } : {}),
    } as CSSProperties;
  }, [realm]);
  // A light canvas needs dark ink, and CSS cannot measure a colour's
  // lightness, so the app reads it here and styles.css switches on the mark.
  const realmBackground = (realm?.config.view as Record<string, unknown> | undefined)?.background;
  const realmTone = typeof realmBackground === "string" && isLightColour(realmBackground) ? "light" : "dark";

  // The Realm's colours live on .app-shell, which <html> cannot inherit from.
  // Mirror them onto the root so the document behind the shell (before it
  // paints, and in any overscroll) is the Realm's canvas, not the fallback.
  useEffect(() => {
    const root = document.documentElement;
    const names = Object.keys(realmStyle);
    for (const name of names) root.style.setProperty(name, String((realmStyle as Record<string, unknown>)[name]));
    root.dataset.tone = realmTone;
    return () => {
      for (const name of names) root.style.removeProperty(name);
    };
  }, [realmStyle, realmTone]);

  const openTab = useCallback((path: string, forRealm: string) => {
    setOpenTabs((current) => {
      const existing = current[forRealm] ?? [];
      return existing.includes(path) ? current : { ...current, [forRealm]: [...existing, path] };
    });
  }, []);

  /**
   * Typing was never written anywhere: `saveNote` was reached only by ticking a
   * checkbox, so a note could be typed into at length and lost on the next
   * navigation. The draft is flushed on a short idle, and again whenever the
   * user leaves — switching note, switching Realm, closing a tab, or leaving
   * the tab entirely. The status row reports which of the three states it is in.
   *
   * Resolves `false` when a save was needed and failed (the error is already
   * reported), so a write that builds on the saved note can stop rather than
   * go ahead on a base that no longer holds what the user typed.
   */
  /**
   * Opens a note through the session, which saves the one being left first.
   * Resolves false when the note did not open: that save failed or is in
   * conflict (already reported, and the draft kept), or a later open
   * superseded this one. Only an open that landed adds the tab.
   */
  const openNote = useCallback(
    async (path: string, options: { reveal?: boolean } = {}): Promise<boolean> => {
      if (!(await session.open(path))) return false;
      const owner = path.split("/")[0] ?? "Core";
      openTab(path, owner);
      // Opening a note shows it in the explorer by opening the folders above
      // it, and leaves every other folder as the user had it. Restoring the
      // note on a reload passes `reveal: false`: the user's own collapse of
      // its folder must survive, and the default already shows open tabs.
      if (options.reveal !== false) setFolders((current) => revealNote(current, path));
      setRecent((current) =>
        [path, ...current.filter((item) => item !== path)].slice(0, RECENT_LIMIT),
      );
      return true;
    },
    [session, openTab],
  );

  const load = useCallback(
    async (nextRealm: string, keepPath: string | null) => {
      const ticket = (loadGeneration.current += 1);
      const superseded = () => ticket !== loadGeneration.current;
      setLoading(true);
      setError(null);
      try {
        // First, do handshake to get auth token
        await api.handshake();

        const [bootstrap, statusData, gitStatusData, privateList] = await Promise.all([
          api.bootstrap(),
          api.status(),
          api.git.status(),
          readPrivatePaths(),
        ]);
        if (superseded()) return;
        setFiles(bootstrap.files);
        setPrivatePaths(privateList);
        setRealms(bootstrap.realms);
        // A tab whose note was deleted or moved outside Ascend has nothing to show.
        setOpenTabs((current) => {
          const kept = Object.entries(current)
            .map(([key, list]): [string, string[]] => [key, list.filter((path) => bootstrap.files.includes(path))])
            .filter(([, list]) => list.length > 0);
          // Unchanged keeps the same object, so the save effect does not re-run.
          const changed =
            kept.length !== Object.keys(current).length ||
            kept.some(([key, list]) => list.length !== current[key]?.length);
          return changed ? Object.fromEntries(kept) : current;
        });
        setInboxCount(bootstrap.inboxCount ?? 0);
        setStatus({ ok: statusData.ok, port: statusData.port, gitState: statusData.gitState });
        announceVersion(statusData.version);
        setGitStatus(gitStatusData);

        const realmPath = bootstrap.realms.some((item) => item.path === nextRealm)
          ? nextRealm
          : (bootstrap.realms[0]?.path ?? "Core");
        setSelectedRealm(realmPath);

        // Today's Daily Note is created on demand and is what the user lands on:
        // DESIGN.md §5 makes the plan the first thing you see.
        const [taskData, projectData, pinData, yesterdayData, dailyNote] = await Promise.all([
          poolTasks(realmPath, bootstrap.realms),
          api.projects(realmPath),
          api.pins().catch(() => ({ pins: [] })),
          api.yesterday().catch(() => ({ tasks: [] as SharedTask[] })),
          api.daily().catch(() => null),
        ]);
        // A later load (a second Realm switch) owns the page now.
        if (superseded()) return;
        const daily = realmPath === "Core" ? (dailyNote?.path ?? null) : null;
        setTasks(taskData);
        setProjects(projectData.projects);
        // A pin on an older Daily Note moves to today's. The old note stays
        // open as an ordinary tab, so nothing the user had in front of them
        // disappears.
        const rolled = dailyNote
          ? rollDailyPin(pinData.pins, dailyNote.path)
          : { pins: pinData.pins, unpinned: [] };
        setPins(rolled.pins);
        if (rolled.unpinned.length > 0) {
          for (const path of rolled.unpinned) openTab(path, "Core");
          void api.setPins(rolled.pins).catch(() => setError("Unable to save pins"));
        }
        setYesterday(yesterdayData.tasks);

        // Keep whatever is open. This also runs on the focus rescan, where
        // re-picking a file would throw the user out of the note they are in.
        // With nothing asked for, the note last open in this Realm comes back,
        // so a reload or a Realm switch returns to where the user was. An old
        // Daily Note gives way to today's: the plan comes first each day.
        const remembered = viewState.current.notes[realmPath] ?? null;
        const stale = remembered !== null && daily !== null && isDailyNotePath(remembered) && remembered !== daily;
        const wanted = keepPath ?? (stale ? null : remembered);
        const keep = wanted && bootstrap.files.includes(wanted) ? wanted : null;
        // Never land the user in `.realm.md`: it is configuration, not a note.
        const fallback =
          bootstrap.files.find(
            (file) => file.startsWith(`${realmPath}/`) && !isDotfileNote(file),
          ) ?? null;
        const target = keep ?? daily ?? fallback;
        // Opening the note already open re-reads it rather than saving over
        // it, so a reload after a write or a rescan shows what is on disk.
        // A rescan or reload keeps the folders as the user left them. Only a
        // load that brings a different note forward (a new note, a rename)
        // reveals it.
        if (target) await openNote(target, { reveal: keepPath !== null && keepPath !== session.snapshot().path });
        else await session.close();
        // Choices for folders that no longer hold a file are dropped.
        setFolders((current) => pruneFolders(current, bootstrap.files));
        setLocked((current) => pruneLocked(current, bootstrap.files));
        // A note deleted or moved outside Ascend leaves its position behind.
        viewState.current = {
          ...viewState.current,
          positions: prunePositions(viewState.current.positions, bootstrap.files),
        };
      } catch (caught) {
        if (!superseded()) reportError(caught, "Unable to load the workspace");
      } finally {
        if (!superseded()) setLoading(false);
        setReady(true);
      }
    },
    [session, openNote, openTab, setError, reportError],
  );

  useEffect(() => {
    // Land where the user left off: the Realm and note survive a reload, or
    // the browser discarding the tab, because the Service keeps them.
    // The handshake comes first: without its session cookie the read is
    // refused. A read that fails still loads the workspace, but nothing is
    // saved this session, so an empty state never overwrites the stored one.
    void api
      .handshake()
      .then(() => api.viewState())
      .then(
        (state): ViewState => {
          viewStateReady.current = true;
          return state;
        },
        (): ViewState => ({ realm: null, notes: {}, tabs: {}, collapsed: {}, folders: {}, positions: {}, locked: {} }),
      )
      .then((state) => {
        viewState.current = state;
        // The tabs come back before the load, which opens one more note and
        // drops any whose file is gone.
        setOpenTabs(state.tabs);
        setCollapsed(state.collapsed);
        setFolders(state.folders);
        setLocked(state.locked);
        return load(state.realm ?? "Core", null);
      });
    // Once, on mount; `load` is stable and re-running it here would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (selectedPath === null) {
      setBacklinks([]);
      return;
    }
    let current = true;
    void api
      .backlinks(selectedPath)
      .then((result) => {
        if (current) setBacklinks(result.backlinks ?? []);
      })
      .catch(() => {
        if (current) setBacklinks([]);
      });
    return () => {
      current = false;
    };
  }, [selectedPath]);

  // Coming back to the tab rescans the vault for edits made elsewhere. The
  // draft is not saved first: a save ahead of the rescan would be measured
  // against a file the index has not seen change. The reload re-reads the
  // open note instead, and the session merges or holds a conflict.
  useEffect(() => {
    const onFocus = () => {
      void api
        .rescan()
        .then((result) => {
          if (result.changed === 0 && result.removed === 0) return undefined;
          // The focus rescan reports counts, not paths; any change may be Core/Presets.md.
          setPresetRevision((count) => count + 1);
          return load(selectedRealm, selectedPath);
        })
        .catch((caught: unknown) => reportError(caught, "Unable to rescan the vault"));
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load, selectedRealm, selectedPath, reportError]);

  const refreshTasks = useCallback(
    async (forRealm: string) => {
      const [taskData, yesterdayData] = await Promise.all([
        poolTasks(forRealm, realms),
        api.yesterday().catch(() => ({ tasks: [] as SharedTask[] })),
      ]);
      setTasks(taskData);
      setYesterday(yesterdayData.tasks);
    },
    [realms],
  );

  const refreshFiles = useCallback(async () => {
    const bootstrap = await api.bootstrap();
    setFiles(bootstrap.files);
    setInboxCount(bootstrap.inboxCount ?? 0);
    setPrivatePaths(await readPrivatePaths());
  }, []);

  /**
   * Everything a write to the vault may have changed: the pool, the file
   * list, and the open note, which the session re-reads and reconciles with
   * any typing (issue #42). Every write that can touch a note ends here.
   */
  const refreshAfterWrite = useCallback(
    (forRealm: string) => Promise.all([refreshTasks(forRealm), refreshFiles(), session.refresh()]).then(() => undefined),
    [refreshTasks, refreshFiles, session],
  );

  const guard = async (work: () => Promise<void>, message: string) => {
    setError(null);
    try {
      await work();
    } catch (caught) {
      reportError(caught, message);
    }
  };

  /**
   * Locks or unlocks the open note (the lock button and Ctrl+Alt+L). Locking
   * saves the draft first, through the note session, so typed text is never
   * stranded in an editor that can no longer take a save from it; a draft that
   * cannot be saved leaves the note unlocked, the reason already reported.
   */
  const toggleLock = () => {
    const path = selectedPath;
    if (!path) return;
    const on = locked[path] !== true;
    void guard(async () => {
      if (on && !(await session.flush())) return;
      setLocked((current) => withLock(current, path, on));
    }, "Unable to change the note's lock");
  };

  /**
   * A task write from a widget. The draft is saved first, so the Service's
   * rewrite of the note starts from what the user typed and the re-read after
   * it has nothing to merge. A draft that cannot be saved does not stop the
   * write: it is already reported, it stays in the editor, and the re-read
   * merges around it.
   */
  const taskWrite = (work: () => Promise<unknown>, message: string) =>
    void guard(async () => {
      await session.flush();
      await work();
      await refreshAfterWrite(selectedRealm);
    }, message);

  /**
   * Carries what the app remembers by path (the explorer's folder choices and
   * each note's reading position) along with a rename or move of `source`, or
   * drops it when `to` is null because the file was deleted. Without this a
   * moved note would reopen at the top, and a deleted one would leave its
   * entry in the view state for ever.
   */
  const moveRememberedPaths = (source: string, to: string | null) => {
    setFolders((current) => remapPathKeys(current, source, to));
    setLocked((current) => remapPathKeys(current, source, to));
    viewState.current = {
      ...viewState.current,
      positions: remapPathKeys(viewState.current.positions, source, to),
    };
  };

  /** Opens a note from a list or a link; a failure is reported, never dropped. */
  const show = (path: string) =>
    void guard(async () => {
      // A tab click or a list pick is not an open-at-line: a mark left over
      // from an earlier link must not pull the editor away from where the
      // reader was in this note.
      setHighlightLine(undefined);
      await openNote(path);
    }, `Unable to open ${path}`);

  /**
   * Asks the Service to look for the git program again, so installing git
   * later is noticed when Settings opens. Failure is silent: git is optional.
   */
  const recheckGit = async () => {
    try {
      const [gitStatusData, statusData] = await Promise.all([api.git.status(true), api.status()]);
      setGitStatus(gitStatusData);
      setStatus({ ok: statusData.ok, port: statusData.port, gitState: statusData.gitState });
      announceVersion(statusData.version);
    } catch {
      // The next load or poll reports it.
    }
  };

  const handleGitInitialize = () =>
    void guard(async () => {
      await api.git.init();
      await load(selectedRealm, selectedPath);
    }, "Unable to initialize Git repository");

  const handleGitEnable = () =>
    void guard(async () => {
      await api.git.enable();
      await load(selectedRealm, selectedPath);
    }, "Unable to enable Git");

  const handleGitDecline = () =>
    void guard(async () => {
      await api.git.decline();
      await load(selectedRealm, selectedPath);
    }, "Unable to decline Git");

  const handleGitCommit = () =>
    void guard(async () => {
      await api.git.commit("");
      await load(selectedRealm, selectedPath);
    }, "Unable to commit");

  const handleGitSync = () =>
    void guard(async () => {
      await api.git.sync();
      await load(selectedRealm, selectedPath);
    }, "Unable to sync");

  // The choices were applied by the Service; only the status and notes need reloading.
  const handleGitResolved = () => void guard(() => load(selectedRealm, selectedPath), "Unable to reload");

  const handleGitResume = () =>
    void guard(async () => {
      await api.git.resume();
      await load(selectedRealm, selectedPath);
    }, "Unable to resume");

  // Record where the user is, so a reload comes back here. Each Realm keeps
  // its own last note, which a Realm switch also returns to, its tabs,
  // which stay open until the user closes them, and its collapsed widgets.
  useEffect(() => {
    if (!viewStateReady.current) return;
    const current = viewState.current;
    const notes =
      selectedPath && selectedPath.startsWith(`${selectedRealm}/`)
        ? { ...current.notes, [selectedRealm]: selectedPath }
        : current.notes;
    viewState.current = { ...current, realm: selectedRealm, notes, tabs: openTabs, collapsed, folders, locked };
    scheduleViewSave();
  }, [selectedRealm, selectedPath, openTabs, collapsed, folders, locked, scheduleViewSave]);

  // A save still waiting when the app unmounts is dropped, as it always was.
  useEffect(() => () => window.clearTimeout(viewSaveTimer.current), []);

  /**
   * The editor reports where the reader is. The position joins the view state
   * and is saved with it; a `hide` report (the tab is hidden or closing) is
   * sent at once and with keepalive, because the debounce would never fire.
   */
  const recordPosition = useCallback(
    (path: string, position: ReadingPosition, why: PositionReport) => {
      if (!viewStateReady.current) return;
      viewState.current = {
        ...viewState.current,
        positions: withPosition(viewState.current.positions, path, position),
      };
      if (why === "hide") {
        window.clearTimeout(viewSaveTimer.current);
        void api.setViewState(viewState.current, { keepalive: true }).catch(() => undefined);
      } else {
        scheduleViewSave();
      }
    },
    [scheduleViewSave],
  );

  /**
   * The open note is saved before the switch, and a save that fails or is in
   * conflict keeps the user where they are: switching would leave the draft
   * behind under a Realm that no longer shows it.
   */
  const selectRealm = (next: string) =>
    void guard(async () => {
      if (!(await session.flush())) return;
      await load(next, null);
    }, "Unable to switch Realm");

  /**
   * A checkbox ticked in the editor. The note is saved first so nothing typed
   * alongside it is lost, then the completion goes through the task route —
   * which is the only thing that cascades through subtasks and reaches the
   * other copy of a committed task (ADR-0008).
   */
  const persistToggle = (path: string, change: { content: string; line: number; done: boolean }) =>
    void guard(async () => {
      if (session.snapshot().path !== path) return;
      session.edit(change.content);
      // The line number is only good for the text that was saved; a tick
      // that could not be saved is not sent.
      if (!(await session.flush())) return;
      await api.completeLine(path, change.line, change.done);
      await load(selectedRealm, path);
    }, "Unable to save note");

  /**
   * The tags field committed. Whatever was typed is saved first, so the tag
   * write is based on the note as the user left it; then the Service rewrites
   * the `tags:` key and the note it answers with is reconciled with anything
   * typed while the request was out. The session refuses the write when the
   * draft could not be saved or `path` is no longer open.
   */
  const saveTags = (path: string, tags: string[]) =>
    void guard(async () => {
      await session.write(path, (baseVersion) => api.setNoteTags(path, tags, baseVersion));
    }, "Unable to save the tags");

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

  /**
   * Every way of starting a note opens the same dialog, which resolves the
   * name to a path; there is no second, prompt-based route (a browser dialog
   * blocks the event loop and cannot be tested). A new folder arrives here as
   * the path of its first note, because a folder exists by holding one.
   */
  const startNote = (folder: string = selectedRealm) => setCreating({ kind: "note", folder });

  const createNote = (path: string, isPrivate: boolean) =>
    void guard(async () => {
      setCreating(null);
      const title = path.split("/").pop()?.replace(/\.md$/, "") || "Untitled";
      const created = await api.createNote(selectedRealm, title, path, "", isPrivate);
      await load(selectedRealm, created.path);
    }, `Unable to create ${path}`);

  /**
   * The workspace shortcuts (see `shortcuts.ts` for the table). Read through a
   * ref so the one window listener always sees this render's state without
   * being torn down and re-added on every keystroke.
   */
  const onShortcut = useRef<(event: KeyboardEvent) => void>(() => undefined);
  onShortcut.current = (event: KeyboardEvent) => {
    // CodeMirror, the overflow menus and the dialogs mark the keys they use.
    if (event.defaultPrevented) return;
    const action = shortcutFor(event);
    if (!action) return;
    if (action.type === "save") {
      // Claimed even under a dialog, so the browser's own Save Page never opens.
      event.preventDefault();
      // A failure is reported by the session itself, with the draft kept.
      void session.flush();
      return;
    }
    // A modal owns the keyboard while it is open; Escape is its to handle.
    if (document.querySelector('[aria-modal="true"]')) return;
    switch (action.type) {
      case "search":
        event.preventDefault();
        setPanel("search");
        return;
      case "switcher":
        event.preventDefault();
        setSwitching(true);
        return;
      case "dungeon":
        // Claimed from the browser, whose own Mod+J opens its downloads.
        event.preventDefault();
        setPanel("dungeon");
        setDungeonFocus((count) => count + 1);
        return;
      case "close-panel":
        if (panel === null) return;
        event.preventDefault();
        setPanel(null);
        return;
      case "realm": {
        const target = realms.find((item, index) => realmNumber(item, index) === action.number);
        if (!target) return;
        event.preventDefault();
        if (target.path !== selectedRealm) selectRealm(target.path);
        return;
      }
    }
  };

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onShortcut.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  /**
   * Moving rewrites where a note lives, and `path` is authoritative (ADR-0021),
   * so the whole workspace reloads afterwards rather than the row being patched
   * in place. A moved note that was open follows the move; a copy does not steal
   * focus from the original.
   */
  const relocate = (mode: RelocateMode, source: string, destination: string) =>
    void guard(
      async () => {
        // As for a rename: a save landing after the move would write the old
        // path back into existence, so the draft goes out first, and a draft
        // that cannot be saved stops the move.
        if (mode === "move" && !(await session.flush())) return;
        const result =
          mode === "move"
            ? await api.move(source, destination)
            : await api.copy(source, destination);
        setRelocating(null);
        if (mode === "move") moveRememberedPaths(source, result.to);
        const following = mode === "move" && selectedPath === source ? result.to : selectedPath;
        await load(selectedRealm, following);
      },
      mode === "move" ? "Unable to move that" : "Unable to copy that",
    );

  /**
   * Renaming moves a path, so everything that remembers one follows it: the
   * open note, its tabs, the recent list and the pins. A folder rename moves
   * every path beneath it. The draft is flushed first, because a save that
   * landed after the rename would write the old path back into existence; a
   * draft that cannot be saved stops the rename and stays in the editor.
   */
  const rename = (source: string, name: string) =>
    void guard(async () => {
      if (!(await session.flush())) return;
      const result = await api.relocate.rename(source, name);
      setRenaming(null);
      const remap = (path: string) =>
        path === source || path.startsWith(`${source}/`)
          ? `${result.to}${path.slice(source.length)}`
          : path;
      setOpenTabs((current) =>
        Object.fromEntries(Object.entries(current).map(([key, list]) => [key, list.map(remap)])),
      );
      setRecent((current) => current.map(remap));
      moveRememberedPaths(source, result.to);
      if (pins.some((pin) => remap(pin) !== pin)) {
        const next = pins.map(remap);
        setPins(next);
        void api.setPins(next).catch(() => setError("Unable to save pins"));
      }
      await load(selectedRealm, selectedPath === null ? null : remap(selectedPath));
    }, "Unable to rename that");

  /**
   * Following `[[note#^id]]`.
   *
   * A block id is resolved through the Service, which answers with every match
   * rather than guessing: Obsidian scopes an id to its note, so a bare id is
   * only unambiguous when one note holds it. When several do, the first is
   * opened and the ambiguity is reported rather than hidden — picking silently
   * would send the reader somewhere they cannot tell is wrong.
   *
   * A link with no block id resolves by name against the files already loaded,
   * which is what a wikilink means and needs no round trip.
   */
  const followLink = (link: LinkTarget) =>
    void guard(async () => {
      if (link.blockId) {
        const { matches, ambiguous } = await api.resolveBlock(link.blockId);
        const match = matches[0];
        if (!match) {
          setError(`Nothing in the vault carries the block id ^${link.blockId}.`);
          return;
        }
        if (!(await openNote(match.path))) return;
        setHighlightLine(match.line);
        if (ambiguous) {
          setError(`^${link.blockId} is in ${matches.length} notes. Opened ${match.path}.`);
        }
        return;
      }
      const wanted = link.target.endsWith(".md") ? link.target : `${link.target}.md`;
      const resolved =
        files.find((file) => file === wanted) ??
        files.find((file) => file.split("/").pop() === wanted.split("/").pop());
      if (!resolved) {
        setError(`No note called ${link.target} yet.`);
        return;
      }
      setHighlightLine(undefined);
      await openNote(resolved);
    }, "Unable to follow that link");

  /**
   * Opens a Card's note with its line flashed. The line is cleared first so
   * opening the same Card twice runs the editor's highlight effect twice.
   */
  const openCard = (path: string, line: number) =>
    void guard(async () => {
      setHighlightLine(undefined);
      if (!(await openNote(path))) return;
      setHighlightLine(line);
    }, `Unable to open ${path}`);

  const createTask = (event: FormEvent) => {
    event.preventDefault();
    const typed = taskText.trim();
    if (!typed) return;
    // Words such as "tomorrow" become ISO dates and `@` tokens here, before the
    // line is written, so a file never holds a relative word. Input that clearly
    // meant a date or repeat and could not be read is refused, not saved as a title.
    const resolved = resolveTaskInput(typed, localDateString());
    if (!resolved.ok) {
      setTaskProblem(resolved.message);
      return;
    }
    setTaskProblem(undefined);
    // `Tasks.md` may be the open note.
    taskWrite(async () => {
      await api.createTask(`${selectedRealm}/Tasks.md`, resolved.text);
      setTaskText("");
    }, "Unable to add task");
  };

  /**
   * Everything the app remembers by path, moved from one Realm folder to
   * another (`to` set) or forgotten (`to` null), after a Realm rename or
   * delete. The Service already updated its own copies (pins, view state);
   * these are the tab's, which would otherwise write the old paths back.
   */
  const followRealm = (from: string, to: string | null) => {
    const inside = (path: string) => path === from || path.startsWith(`${from}/`);
    const move = (path: string) => (to !== null && inside(path) ? `${to}${path.slice(from.length)}` : path);
    const keep = (path: string) => to !== null || !inside(path);
    const rekey = <T,>(record: Record<string, T>, map: (value: T) => T): Record<string, T> =>
      Object.fromEntries(
        Object.entries(record)
          .filter(([key]) => keep(key))
          .map(([key, value]) => [move(key), map(value)]),
      );
    setOpenTabs((current) => rekey(current, (list) => list.filter(keep).map(move)));
    setRecent((current) => current.filter(keep).map(move));
    // Widget keys are not paths, so only the Realm key moves.
    setCollapsed((current) => rekey(current, (widgets) => widgets));
    setFolders((current) => rekey(current, (open) => open));
    setLocked((current) => rekey(current, (on) => on));
    const view = viewState.current;
    viewState.current = {
      ...view,
      folders: rekey(view.folders, (open) => open),
      locked: rekey(view.locked, (on) => on),
      positions: rekey(view.positions, (position) => position),
      realm: view.realm === null || !keep(view.realm) ? null : move(view.realm),
      notes: rekey(view.notes, move),
      tabs: rekey(view.tabs, (list) => list.filter(keep).map(move)),
      collapsed: rekey(view.collapsed, (widgets) => widgets),
    };
  };

  /** Settings → Realms → Rename. Errors reach the settings page, which shows them. */
  /**
   * Writes a Realm's Layout and puts the reindexed Realm the Service answers
   * with into the list. The Realm page reads its widgets from that list, so
   * it repaints without a reload and the open note stays open.
   */
  const saveLayout = async (realm: string, widgets: LayoutEntry[]) => {
    const updated = await api.setRealmWidgets(realm, widgets);
    setRealms((current) => current.map((item) => (item.path === updated.path ? updated : item)));
  };

  /**
   * Points one widget instance, by its layout key, at a new source through
   * the same save path the Layout editor uses. A Layout the Service would
   * refuse is left to the file, as the editor leaves it, since saving it
   * would drop what the page cannot show.
   */
  const saveEntrySource = async (realm: string, key: string, source: string | undefined) => {
    const { entries, problems } = readLayout(realms.find((item) => item.path === realm));
    if (problems.length > 0) {
      throw new Error(`The Layout in ${realm}/.realm.md has to be fixed by hand before the source can change`);
    }
    const next = withEntrySource(entries, key, source);
    if (!next) throw new Error("This widget is no longer in the Realm's Layout");
    await saveLayout(realm, next);
  };

  /**
   * The open note is saved before a Realm is renamed or deleted, for the
   * reason a note rename is: a save after the move would write the old path
   * back. When it cannot be saved, nothing is touched and the settings page
   * shows why.
   */
  const saveBeforeRealmChange = async () => {
    if (!(await session.flush())) {
      throw new Error("The open note could not be saved, so the Realm was left as it is. Save the note first.");
    }
  };

  const renameRealm = async (realm: string, name: string) => {
    await saveBeforeRealmChange();
    const result = await api.renameRealm(realm, name);
    followRealm(result.from, result.to);
    const move = (path: string) =>
      path === result.from || path.startsWith(`${result.from}/`) ? `${result.to}${path.slice(result.from.length)}` : path;
    await load(move(selectedRealm), selectedPath === null ? null : move(selectedPath));
    return result.to;
  };

  /** Settings → Realms → Delete: the Realm goes to the trash; standing in it returns you to Core. */
  const deleteRealm = async (realm: string) => {
    await saveBeforeRealmChange();
    await api.deleteRealm(realm);
    followRealm(realm, null);
    const gone = (path: string) => path === realm || path.startsWith(`${realm}/`);
    // The open note went to the trash with its Realm; nothing of it is left to save.
    if (selectedPath !== null && gone(selectedPath)) session.discard();
    await load(
      gone(selectedRealm) ? "Core" : selectedRealm,
      selectedPath === null || gone(selectedPath) ? null : selectedPath,
    );
  };

  /** Settings → Trash → Restore: the entry is back on disk, so the workspace reads the vault again. */
  const restoredFromTrash = async () => {
    // The reload re-reads the open note rather than saving over it.
    await load(selectedRealm, selectedPath);
  };

  /**
   * Closing the open note's tab moves to the last other tab, or to nothing.
   * The note is saved first; if that fails the tab stays, and the draft
   * with it.
   */
  const closeTab = (path: string) =>
    void guard(async () => {
      if (selectedPath === path) {
        const remaining = (openTabs[selectedRealm] ?? []).filter((item) => item !== path);
        const next = remaining.at(-1) ?? pins.at(-1);
        const left = next ? await openNote(next) : await session.close();
        if (!left) return;
      }
      setOpenTabs((current) => ({
        ...current,
        [selectedRealm]: (current[selectedRealm] ?? []).filter((item) => item !== path),
      }));
    }, "Unable to close the tab");

  const togglePin = () => {
    if (!selectedPath) return;
    const next = pins.includes(selectedPath)
      ? pins.filter((pin) => pin !== selectedPath)
      : [...pins, selectedPath].slice(-3);
    setPins(next);
    void api.setPins(next).catch(() => setError("Unable to save pins"));
  };

  const renderWidget = (config: WidgetConfig) => {
    // An instance is known by its `key`, never its `id`: one widget may
    // appear twice on a page (ADR-0035), and each copy keeps its own React
    // identity and its own saved collapse state.
    const { id, key, span, title } = config;
    const open = widgetIsOpen(collapsed, selectedRealm, key, config.open);
    const onToggle = () =>
      setCollapsed((current) => withWidgetCollapsed(current, selectedRealm, key, open));
    switch (id) {
      case "notes": {
        // Every note, Daily included, opens in the editor (#53).
        return (
          <Widget
            key={key}
            title={title ?? "Notes"}
            span={span}
            open={open}
            onToggle={onToggle}
            head={({ open: isOpen, toggle }) => (
              <NoteTabs
                tabs={openTabs[selectedRealm] ?? []}
                pins={pins}
                locked={locked}
                selectedPath={selectedPath}
                open={isOpen}
                onSelect={show}
                onClose={closeTab}
                onToggle={toggle}
                onNew={() => startNote()}
              />
            )}
          >
            <NotesWidget
              selectedPath={selectedPath}
              note={note}
              draft={draft}
              saveState={saveState}
              conflict={conflict}
              onResolve={(choice) =>
                void guard(async () => {
                  await session.resolve(choice);
                }, "Unable to settle the conflict")
              }
              pinned={selectedPath ? pins.includes(selectedPath) : false}
              locked={selectedPath ? locked[selectedPath] === true : false}
              onToggleLock={toggleLock}
              onChange={session.edit}
              onTags={(tags) => selectedPath && saveTags(selectedPath, tags)}
              onAction={(change) => selectedPath && persistToggle(selectedPath, change)}
              onFollow={followLink}
              highlightLine={highlightLine}
              readingPosition={selectedPath ? viewState.current.positions[selectedPath] : undefined}
              onReadingPosition={recordPosition}
              editorExtensions={[outline.extension]}
              onStoreImage={async (notePath, image) => {
                try {
                  // An image belongs to the Realm of the note it is pasted into.
                  const realm = notePath.split("/")[0] ?? selectedRealm;
                  // Re-encoded here, so only a small WebP crosses to the
                  // Service and into git history (ADR-0007).
                  return (await api.uploadAttachment(realm, await toWebp(image))).path;
                } catch (caught) {
                  reportError(caught, "Unable to add the image");
                  throw caught;
                }
              }}
              onPin={togglePin}
              emptyAction={() => startNote()}
            />
          </Widget>
        );
      }
      case "task-pool":
        return (
          <Widget
            key={key}
            title={title ?? "Task Pool"}
            span={span}
            open={open}
            onToggle={onToggle}
            head={({ open: isOpen, toggle }) => (
              <PoolHead
                realm={selectedRealm}
                // The Realm's own lines: in Core the other Realms' sections
                // carry their own counts.
                count={
                  tasks.filter(
                    (task) =>
                      !task.done &&
                      task.path.startsWith(`${selectedRealm}/`) &&
                      !hasEnded(task.schedule, localDateString()),
                  ).length
                }
                endedCount={
                  tasks.filter(
                    (task) =>
                      task.path.startsWith(`${selectedRealm}/`) &&
                      hasEnded(task.schedule, localDateString()),
                  ).length
                }
                showEnded={showEndedTasks}
                problem={taskProblem}
                open={isOpen}
                flat={flatPool}
                value={taskText}
                onToggleOpen={toggle}
                onToggleFlat={() => setFlatPool((value) => !value)}
                onToggleEnded={() => setShowEndedTasks((value) => !value)}
                onChange={(value) => {
                  setTaskProblem(undefined);
                  setTaskText(value);
                }}
                onSubmit={createTask}
              />
            )}
          >
            <TaskPoolWidget
              tasks={tasks}
              realm={selectedRealm}
              flat={flatPool}
              showEnded={showEndedTasks}
              onRepeat={(task, change) =>
                taskWrite(() => api.setRepeat(task, change), "Unable to change the repeat")
              }
              // A commit rewrites today's Daily, which Core keeps open; a tick
              // or a removal rewrites the note the line lives in.
              onCommit={(task) => taskWrite(() => api.commitTask(task), "Unable to commit task")}
              onToggle={(task, done) => taskWrite(() => api.updateTask(task, done), "Unable to update task")}
              onRemove={(task) => taskWrite(() => api.removeTask(task), "Unable to remove task")}
              onError={(caught) => reportError(caught, "Unable to read what was committed today")}
            />
          </Widget>
        );
      case "flashcards":
        // Each instance reads its own `source`, so two decks on one page are
        // two widgets, told apart by key (ADR-0035).
        return (
          <Widget key={key} title={title ?? "Flashcards"} span={span} open={open} onToggle={onToggle}>
            <FlashcardsWidget
              realm={selectedRealm}
              source={config.source}
              span={span}
              revision={cardsRevision}
              onReviewed={() => setCardsRevision((count) => count + 1)}
              onOpenCard={openCard}
              sourcePicker={{
                files,
                loadFolders: loadRealmFolders,
                onChange: (next) => saveEntrySource(selectedRealm, key, next),
              }}
            />
          </Widget>
        );
      case "calendar":
        // Reads only `calendar.range`. A write from here goes through the same
        // flush-and-refresh as a Task Pool write, so an open note is never
        // overwritten by the editor's older text (HANDOFF.md §8).
        return (
          <Widget key={key} title={title ?? "Calendar"} span={span} open={open} onToggle={onToggle}>
            <CalendarWidget
              realm={selectedRealm}
              defaultView={viewOf(config.view)}
              span={span}
              revision={calendarRevision}
              onChanged={() => void refreshAfterWrite(selectedRealm).catch(() => undefined)}
              client={{
                ...serviceCalendar,
                tick: async (task, done) => {
                  await session.flush();
                  await serviceCalendar.tick(task, done);
                },
                addTask: async (path, text) => {
                  await session.flush();
                  await serviceCalendar.addTask(path, text);
                },
                plan: async (request) => {
                  await session.flush();
                  await serviceCalendar.plan(request);
                },
              }}
            />
          </Widget>
        );
      case "backlinks":
        return (
          <Widget key={key} title={title ?? "Backlinks"} span={span} open={open} onToggle={onToggle}>
            <BacklinksWidget backlinks={backlinks} onSelect={show} />
          </Widget>
        );
      case "projects":
        return (
          <Widget key={key} title={title ?? "Projects"} span={span} open={open} onToggle={onToggle}>
            <ProjectsWidget
              projects={projects}
              onOpen={(project) => show(project.index_path)}
            />
          </Widget>
        );
      case "yesterday-review":
        // It leaves the page entirely when nothing is pending: an empty review
        // is worse than no review.
        if (yesterday.length === 0) return null;
        return (
          <Widget key={key} title={title ?? "Yesterday's Review"} span={span} open={open} onToggle={onToggle}>
            <YesterdayWidget
              tasks={yesterday}
              onComplete={(task) => taskWrite(() => api.updateTask(task, true), "Unable to complete task")}
              onCarry={(task) =>
                void guard(async () => {
                  await session.flush();
                  await api.carryTask(task);
                  // The reload re-reads the open note, which may be the Daily.
                  await load(selectedRealm, selectedPath);
                }, "Unable to carry task")
              }
              onDefer={(task) => taskWrite(() => api.deferTask(task), "Unable to defer task")}
              onRemove={(task) => taskWrite(() => api.removeTask(task), "Unable to remove task")}
              onCarryAll={() =>
                void guard(async () => {
                  await session.flush();
                  // Sequentially: each carry rewrites the Daily Note, and the
                  // Service has one writer (ADR-0010). In parallel they would
                  // race on the same file.
                  for (const task of yesterday) await api.carryTask(task);
                  await load(selectedRealm, selectedPath);
                }, "Unable to carry everything")
              }
            />
          </Widget>
        );
      default:
        return null;
    }
  };

  if (!ready) return <div className="app-shell app-shell-loading" aria-busy="true" />;

  return (
    <div className={`app-shell ${panel ? "with-panel" : ""}`} style={realmStyle} data-tone={realmTone}>
      <RealmTabs
        realms={realms}
        selected={selectedRealm}
        gitState={status.gitState}
        onSelect={selectRealm}
        onCreate={() => setCreatingRealm(true)}
        onGitIndicatorClick={() => setShowGitConsent(true)}
        onOpenSettings={() => {
          setRealmSettings("realms");
          void recheckGit();
        }}
        onPickTheme={(palette) =>
          void guard(async () => {
            await api.setRealmView(selectedRealm, {
              background: palette.background,
              accent: palette.accent,
            });
            // Reload in place: the Realm list carries the new colours, and
            // the open note stays open.
            await load(selectedRealm, selectedPath);
          }, "Unable to change the theme")
        }
      />

      {focusSettings && (
        <FocusSettings
          revision={presetRevision}
          gapRevision={gapRevision}
          onClose={() => setFocusSettings(null)}
          onChoose={
            focusSettings.choose
              ? (name) => {
                  focusSettings.choose?.(name);
                  setFocusSettings(null);
                }
              : undefined
          }
          onChanged={() => setPresetRevision((count) => count + 1)}
          onShowPage={
            focusSettings.choose
              ? undefined
              : (page) => {
                  setFocusSettings(null);
                  setRealmSettings(page);
                }
          }
        />
      )}

      {realmSettings && (
        <RealmSettings
          realms={realms}
          files={files}
          onRename={renameRealm}
          onDelete={deleteRealm}
          trash={api.trash}
          onRestored={restoredFromTrash}
          onImported={restoredFromTrash}
          onPrivateChanged={() => void readPrivatePaths().then(setPrivatePaths)}
          initialPage={realmSettings}
          selectedRealm={selectedRealm}
          onSaveLayout={saveLayout}
          onShowFocus={() => {
            setRealmSettings(null);
            setFocusSettings({ choose: undefined });
          }}
          onClose={() => setRealmSettings(null)}
        />
      )}

      {showGitConsent && gitStatus?.available && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Git Consent">
          <div className="overlay-card" style={{ maxWidth: 480 }}>
            <GitConsentPanel
              status={gitStatus}
              onInitialize={handleGitInitialize}
              onEnable={handleGitEnable}
              onDecline={handleGitDecline}
              onCommit={handleGitCommit}
              onResume={handleGitResume}
              conflictClient={api.git}
              onResolved={handleGitResolved}
              onClose={() => setShowGitConsent(false)}
            />
          </div>
        </div>
      )}

      {relocating && (
        <DestinationPicker
          request={relocating}
          files={files}
          realms={realms.map((item) => item.path)}
          onCancel={() => setRelocating(null)}
          onConfirm={(destination) => relocate(relocating.mode, relocating.source, destination)}
        />
      )}

      {showCapture && (
        <CaptureOverlay
          isOpen={showCapture}
          onClose={() => setShowCapture(false)}
          realms={realms}
          projects={projects}
          selectedRealm={selectedRealm}
          // The capture may land in the open note.
          onTaskCreated={() =>
            void guard(() => refreshAfterWrite(selectedRealm), "Unable to refresh after the capture")
          }
        />
      )}

      {/* Columns come from classes, not an inline style, so the narrow-window
          media queries in styles.css can still override them. */}
      <div className={`workspace${sidebarCollapsed ? " sidebar-collapsed" : ""}`}>
        {sidebarCollapsed ? (
          <SidebarEdge onExpand={() => setSidebarCollapsed(false)} />
        ) : (
          <FileExplorer
            onCollapse={() => setSidebarCollapsed(true)}
            realm={selectedRealm}
            purpose={typeof realm?.config.purpose === "string" ? realm.config.purpose : undefined}
            files={files}
            folders={folders}
            openNotes={explorerOpenNotes}
            privatePaths={privatePaths}
            onToggleFolder={(folder, open) => setFolders((current) => withFolder(current, folder, open))}
            selected={selectedPath}
            inboxCount={inboxCount}
            loading={loading}
            onSelect={show}
            onNewNote={startNote}
            onNewFolder={(folder) => setCreating({ kind: "folder", folder })}
            onRename={setRenaming}
            onRelocate={(mode, source) => setRelocating({ mode, source })}
            onDelete={(source) =>
              void guard(async () => {
                await api.deleteNote(source);
                // A deleted open note has nothing left to save; saving its
                // draft would only bring the file back.
                const gone = selectedPath !== null && (selectedPath === source || selectedPath.startsWith(`${source}/`));
                if (gone) session.discard();
                moveRememberedPaths(source, null);
                await Promise.all([load(selectedRealm, gone ? null : selectedPath), refreshFiles()]);
              }, "Unable to delete note")
            }
          />
        )}
        <main className="page">
          {error && (
            <div className="error-banner" role="alert">
              <span>
                {error.message}
                {error.hint && <span className="error-banner-hint">{error.hint}</span>}
              </span>
              <button onClick={() => setError(null)} type="button" aria-label="Dismiss">
                ×
              </button>
            </div>
          )}
          <div className="page-inner">
            {widgets.map((config) => renderWidget(config))}
          </div>
        </main>

        {/* The landmark lives here rather than in RightPanel so it names
            whichever panel is open; the wrapper is the grid column. */}
        {panel && (
          <section
            className="right-panel-region"
            role="complementary"
            aria-label={`${PANEL_NAMES[panel]} panel`}
          >
            <RightPanel
              panel={panel}
              realm={selectedRealm}
              note={note}
              outline={outline}
              onSelect={show}
              onCreateProject={async (name) => {
                const created = await api.createProject(selectedRealm, name);
                await load(selectedRealm, created.index_path);
              }}
              realms={realms.map((realm) => realm.path)}
              realmConfigs={realms}
              dungeonFocus={dungeonFocus}
              presetRevision={presetRevision}
              onOpenFocusSettings={(choose) => setFocusSettings({ choose })}
              files={files}
              onInboxChanged={(count) => {
                // Filing writes a task list and rewrites Inbox.md, either of
                // which may be the open note, so the pool and the note are
                // read again with the badge. Not through `guard`: this also
                // runs when the panel merely lists the inbox, and must not
                // clear an error the user has not read yet.
                setInboxCount(count);
                void refreshAfterWrite(selectedRealm).catch((caught: unknown) =>
                  reportError(caught, "Unable to refresh after filing"),
                );
              }}
              onClose={() => setPanel(null)}
            />
          </section>
        )}
      </div>

      <Rail
        open={panel}
        badge={{ triage: inboxCount }}
        onToggle={(id) => setPanel((current) => (current === id ? null : id))}
        onOpenCapture={() => setShowCapture(true)}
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
              onChange={(event) =>
                setRealmDraft((value) => ({ ...value, name: event.target.value }))
              }
              placeholder="Coding, Studying, Writing…"
            />
            <label htmlFor="realm-purpose">What is it for?</label>
            <input
              id="realm-purpose"
              value={realmDraft.purpose}
              onChange={(event) =>
                setRealmDraft((value) => ({ ...value, purpose: event.target.value }))
              }
              placeholder="One line. The Steward reads this first."
            />
            <div className="overlay-actions">
              <button
                className="ghost-button"
                onClick={() => {
                  setCreatingRealm(false);
                  setImportingRealm(true);
                }}
                type="button"
              >
                Copy a folder from this computer
              </button>
              <button
                className="ghost-button"
                onClick={() => setCreatingRealm(false)}
                type="button"
              >
                Cancel
              </button>
              <button className="primary-button" type="submit">
                Create Realm
              </button>
            </div>
          </form>
        </div>
      )}

      {importingRealm && (
        <ImportRealmDialog
          onCancel={() => setImportingRealm(false)}
          onImported={(realmPath) => {
            setImportingRealm(false);
            void guard(() => load(realmPath, null), "Unable to open the new Realm");
          }}
        />
      )}

      {creating && (
        <NewItemDialog
          kind={creating.kind}
          folder={creating.folder}
          files={files}
          onCreate={createNote}
          onCancel={() => setCreating(null)}
        />
      )}

      {renaming && (
        <RenameDialog
          source={renaming}
          files={files}
          onRename={(name) => rename(renaming, name)}
          onCancel={() => setRenaming(null)}
        />
      )}

      {switching && (
        <NoteSwitcher
          recent={recent}
          tabs={Object.values(openTabs).flat()}
          files={files}
          onOpen={(path) => {
            setSwitching(false);
            show(path);
          }}
          onClose={() => setSwitching(false)}
        />
      )}

      <Toasts
        toasts={toasts}
        onDismiss={(id) => setToasts((current) => current.filter((toast) => toast.id !== id))}
      />

      {/* Save state, spoken. The status row shows it; this says it. */}
      <div className="sr-only" role="status" aria-live="polite">
        {selectedPath ? SAVE_ANNOUNCEMENT[saveState] : ""}
      </div>
    </div>
  );
}
