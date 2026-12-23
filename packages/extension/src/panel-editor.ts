import {
  createAutosave,
  FilesError,
  folderOptions,
  INDENT,
  newNotePath,
  noteTitle,
  realmLeaveNotice,
  RESCUE_ID_PREFIX,
  settleBeforeRealmChange,
  type FileEntry,
  type FilesMessage,
  type FilesRequest,
  type OpenNote,
  type RescueRequest,
  type SaveStatus,
} from "./panel-files.js";

/**
 * The side panel's file picker and plain-text editor (issue #129): the DOM
 * half of `panel-files.ts`. The editor is a `<textarea>` showing Markdown
 * source, with no live preview and no CodeMirror, which keeps the editor out
 * of Web Store review. Every limit on what may be opened lives in the Service;
 * this only draws what the Service allowed.
 */

/** The handle `panel.ts` holds. */
export interface FilesUi {
  /** An answer from the worker. Ignored when it is not a files answer. */
  handle(message: { type: string }): void;
  /** The socket to the Service opened or closed. Opening loads the list. */
  setOnline(online: boolean): void;
  /** The Realm in front changed (or went away): what was open belongs to the old one. */
  realmChanged(realm: string | null): void;
}

type Waiter = (message: Extract<FilesMessage, { type: "files-result" }>) => void;

function statusText(status: SaveStatus): string {
  if (status === "saved") return "Saved";
  if (status === "saving") return "Saving...";
  if (status === "unsaved") return "Unsaved";
  if (status === "conflict") return "Not saved";
  if (status === "offline") return "Not saved yet";
  return status.error;
}

/** How long a rescue capture may go unanswered before the text counts as not rescued, in milliseconds. */
const RESCUE_TIMEOUT_MS = 10_000;

/** Wires the picker row and the editor already in `panel.html`. Missing elements make it do nothing. */
export function initFilesUi(post: (request: FilesRequest | RescueRequest) => void): FilesUi {
  const noteName = document.getElementById("note-name");
  const status = document.getElementById("save-status");
  const searchButton = document.getElementById("picker-search");
  const list = document.getElementById("file-list");
  const query = document.getElementById("file-query") as HTMLInputElement | null;
  const items = document.getElementById("file-items");
  const listNote = document.getElementById("file-note");
  const text = document.getElementById("note-text") as HTMLTextAreaElement | null;
  const message = document.getElementById("editor-msg");
  const banner = document.getElementById("conflict-banner");
  const reload = document.getElementById("conflict-reload");
  const keep = document.getElementById("conflict-keep");
  const strip = document.getElementById("offline-strip");
  const rescue = document.getElementById("rescue-strip");
  if (
    !noteName || !status || !searchButton || !list || !query || !items || !listNote || !text || !message ||
    !banner || !reload || !keep || !strip || !rescue
  ) {
    return { handle: () => undefined, setOnline: () => undefined, realmChanged: () => undefined };
  }
  return wire(post, { noteName, status, searchButton, list, query, items, listNote, text, message, banner, reload, keep, strip, rescue });
}

/** The elements the files feature draws into, all present. */
interface Dom {
  noteName: HTMLElement;
  status: HTMLElement;
  searchButton: HTMLElement;
  list: HTMLElement;
  query: HTMLInputElement;
  items: HTMLElement;
  listNote: HTMLElement;
  text: HTMLTextAreaElement;
  message: HTMLElement;
  banner: HTMLElement;
  reload: HTMLElement;
  keep: HTMLElement;
  strip: HTMLElement;
  rescue: HTMLElement;
}

function wire(post: (request: FilesRequest | RescueRequest) => void, dom: Dom): FilesUi {
  const { noteName, status, searchButton, list, query, items, listNote, text, message, banner, reload, keep, strip, rescue } = dom;

  const waiting = new Map<string, Waiter>();
  // Rescue captures wait for the worker's `result`, which is not a files answer.
  const rescuing = new Map<string, (outcome: string) => void>();
  // Realm changes run one after another, so a second cannot start while the first is still rescuing text.
  let transition: Promise<void> = Promise.resolve();
  let online = false;
  let openPath: string | undefined;
  // Today's note, or the newest, opens once per Realm; after that the user chooses.
  let openedDefault = false;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;

  function ask<T extends FilesRequest>(request: T, then: Waiter): void {
    waiting.set(request.id, then);
    post(request);
  }
  const id = (): string => crypto.randomUUID();

  const readNote = (path: string): Promise<OpenNote> =>
    new Promise<OpenNote>((resolve, reject) => {
      ask({ type: "files", id: id(), op: "read", path }, (answer) => {
        if (answer.ok && answer.op === "read") resolve(answer.note);
        else if (!answer.ok) reject(new FilesError(answer.error, answer.code));
        else reject(new FilesError("That did not work. Try again.", "error"));
      });
    });

  const autosave = createAutosave({
    save: (path, content, baseVersion) =>
      new Promise<OpenNote>((resolve, reject) => {
        ask({ type: "files", id: id(), op: "save", path, content, baseVersion }, (answer) => {
          if (answer.ok && answer.op === "save") resolve(answer.note);
          else if (!answer.ok) reject(new FilesError(answer.error, answer.code));
          else reject(new FilesError("That did not work. Try again.", "error"));
        });
      }),
    read: readNote,
    onStatus: (next) => {
      status.textContent = statusText(next);
      status.classList.toggle("problem", typeof next === "object");
      banner.hidden = next !== "conflict";
      // The strip is the one place that says the text lives only in this panel.
      strip.hidden = next !== "offline";
      strip.textContent = next === "offline" ? "Not saved yet. Closing the panel before Ascend is back loses this text." : "";
    },
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });

  function showMessage(value: string): void {
    message.textContent = value;
    message.hidden = value === "";
  }

  /** The strip that tells where unsaved text went when the Realm changed (#141). */
  function showRescue(value: string): void {
    rescue.textContent = value;
    rescue.hidden = value === "";
  }

  /** Sends one rescue capture through the worker's outbox and resolves with its outcome. */
  const sendRescue = (capture: string): Promise<string> =>
    new Promise<string>((resolve) => {
      const rescueId = `${RESCUE_ID_PREFIX}${id()}`;
      const timer = setTimeout(() => {
        rescuing.delete(rescueId);
        resolve("refused");
      }, RESCUE_TIMEOUT_MS);
      rescuing.set(rescueId, (outcome) => {
        clearTimeout(timer);
        resolve(outcome);
      });
      post({ type: "capture", id: rescueId, text: capture });
    });

  function drawList(notes: FileEntry[], empty: string): void {
    items.replaceChildren();
    for (const note of notes) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "file-item";
      const folder = note.path.includes("/") ? note.path.slice(0, note.path.lastIndexOf("/")) : "";
      const title = document.createElement("span");
      title.textContent = note.daily ? `${note.title} (Today)` : note.title;
      const where = document.createElement("span");
      where.className = "file-where";
      where.textContent = folder;
      button.append(title, where);
      button.addEventListener("click", () => {
        setListOpen(false);
        open(note.path);
      });
      const row = document.createElement("li");
      row.append(button);
      items.append(row);
    }
    listNote.textContent = notes.length === 0 ? empty : "";
  }

  function loadList(): void {
    const needle = query.value.trim();
    if (needle.length >= 2) {
      ask({ type: "files", id: id(), op: "search", query: needle }, (answer) => {
        if (answer.ok && answer.op === "search") drawList(answer.notes, "Nothing matches.");
        else if (!answer.ok) listNote.textContent = answer.error;
      });
      return;
    }
    ask({ type: "files", id: id(), op: "list" }, (answer) => {
      if (!answer.ok) {
        listNote.textContent = answer.error;
        if (!openedDefault) showMessage(answer.error);
        return;
      }
      if (answer.op !== "list") return;
      drawList(answer.notes, "No notes in this Realm yet.");
      if (!openedDefault) {
        openedDefault = true;
        const first = answer.notes.find((note) => note.daily) ?? answer.notes[0];
        if (first && !openPath) open(first.path);
        else if (!first) showMessage("No notes in this Realm yet.");
      }
    });
  }

  function open(path: string): void {
    // Save what was typed before the next note replaces it. If it cannot be
    // saved (refused, offline or failed), stay put: switching would drop it.
    void autosave.flush().then(() => {
      if (autosave.hasUnsaved()) {
        showMessage(
          autosave.inConflict()
            ? "Choose Reload or Keep mine before opening another note."
            : "This note is not saved yet. Wait for it to save before opening another.",
        );
        return;
      }
      ask({ type: "files", id: id(), op: "read", path }, (answer) => {
        if (!answer.ok) {
          showMessage(answer.error);
          return;
        }
        if (answer.op !== "read") return;
        showNote(answer.note);
      });
    });
  }

  /** Puts a note the Service just returned into the editor and starts autosave on its version. */
  function showNote(note: OpenNote): void {
    showMessage("");
    showRescue("");
    openPath = note.path;
    text.value = note.content;
    text.hidden = false;
    noteName.textContent = noteTitle(note.path);
    autosave.open(note);
  }

  function setListOpen(next: boolean): void {
    list.hidden = !next;
    searchButton.setAttribute("aria-expanded", String(next));
    if (next) {
      setFormOpen(false);
      loadList();
      query.focus();
    }
  }

  searchButton.addEventListener("click", () => setListOpen(list.hidden === true));
  noteName.addEventListener("click", () => setListOpen(list.hidden === true));
  query.addEventListener("input", () => {
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    searchTimer = setTimeout(loadList, 250);
  });
  query.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setListOpen(false);
  });
  text.addEventListener("input", () => autosave.edit(text.value));
  text.addEventListener("keydown", (event) => {
    // Tab indents, so a list or code block can be written without leaving the field.
    // Shift+Tab is left alone: it is the keyboard's way out of the editor.
    if (event.key !== "Tab" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    text.setRangeText(INDENT, text.selectionStart, text.selectionEnd, "end");
    autosave.edit(text.value);
  });
  reload.addEventListener("click", () => {
    autosave.reload().then(
      (note) => {
        if (note) text.value = note.content;
        showMessage("");
      },
      (caught: unknown) => showMessage(caught instanceof Error ? caught.message : "That did not work. Try again."),
    );
  });
  keep.addEventListener("click", () => {
    // The text stays in the box either way; a failed re-read leaves the banner up.
    autosave.keepMine().then(
      () => showMessage(""),
      (caught: unknown) => showMessage(caught instanceof Error ? caught.message : "That did not work. Try again."),
    );
  });
  // Typed text is not lost to a closing panel or a tab switch while the timer waits.
  window.addEventListener("pagehide", () => void autosave.flush());

  // "+ New note" (#132): a small inline form, never a browser dialog. Without
  // its elements the feature is simply absent.
  const newButton = document.getElementById("picker-new");
  const form = document.getElementById("new-form") as HTMLFormElement | null;
  const folderSelect = document.getElementById("new-folder") as HTMLSelectElement | null;
  const nameInput = document.getElementById("new-name") as HTMLInputElement | null;
  const cancelButton = document.getElementById("new-cancel");
  const createButton = document.getElementById("new-create") as HTMLButtonElement | null;
  const formMessage = document.getElementById("new-msg");
  let realmPath: string | null = null;

  function setFormOpen(next: boolean): void {
    if (!form || !folderSelect || !nameInput || !newButton) return;
    form.hidden = !next;
    newButton.setAttribute("aria-expanded", String(next));
    if (!next) return;
    if (formMessage) formMessage.hidden = true;
    nameInput.value = "";
    // The folders are the Realm's tree as the Service lists it, empty folders
    // included; the root is always offered, even before the answer arrives.
    const fill = (listed: string[]): void => {
      const chosen = folderSelect.value;
      folderSelect.replaceChildren();
      for (const folder of folderOptions(realmPath, listed)) {
        const option = document.createElement("option");
        option.value = folder;
        option.textContent = folder === "" ? "Realm root" : folder;
        folderSelect.append(option);
      }
      folderSelect.value = chosen;
    };
    fill([]);
    ask({ type: "files", id: id(), op: "folders" }, (answer) => {
      if (answer.ok && answer.op === "folders") fill(answer.folders);
    });
    nameInput.focus();
  }

  function createNote(): void {
    if (!folderSelect || !nameInput || !formMessage || !createButton) return;
    const path = newNotePath(realmPath, folderSelect.value, nameInput.value);
    if (path === undefined) {
      formMessage.textContent = "Type a name for the note. Choose the folder above, not in the name.";
      formMessage.hidden = false;
      return;
    }
    // Save what was typed first; a note that cannot be saved must not be replaced by the new one.
    void autosave.flush().then(() => {
      if (autosave.hasUnsaved()) {
        formMessage.textContent = autosave.inConflict()
          ? "Choose Reload or Keep mine before making a new note."
          : "This note is not saved yet. Wait for it to save first.";
        formMessage.hidden = false;
        return;
      }
      createButton.disabled = true;
      ask({ type: "files", id: id(), op: "create", path }, (answer) => {
        createButton.disabled = false;
        if (!answer.ok) {
          formMessage.textContent = answer.error;
          formMessage.hidden = false;
          return;
        }
        if (answer.op !== "create") return;
        // The reply carries the note and its version, so autosave starts from the right base.
        setFormOpen(false);
        setListOpen(false);
        showNote(answer.note);
        text.focus();
      });
    });
  }

  newButton?.addEventListener("click", () => {
    if (!online) {
      showMessage("Ascend is not reachable.");
      return;
    }
    setListOpen(false);
    setFormOpen(form?.hidden === true);
  });
  cancelButton?.addEventListener("click", () => setFormOpen(false));
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    createNote();
  });
  nameInput?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") setFormOpen(false);
  });

  function reset(): void {
    setFormOpen(false);
    autosave.close();
    openPath = undefined;
    openedDefault = false;
    text.value = "";
    text.hidden = true;
    noteName.textContent = "No note open";
    status.textContent = "";
    items.replaceChildren();
    listNote.textContent = "";
    showMessage("");
  }
  reset();

  return {
    handle(incoming) {
      if (incoming.type === "files-changed") {
        // Quiet: the autosave refuses to hand back anything that would replace unsaved text.
        autosave.refresh().then(
          (note) => {
            if (note) text.value = note.content;
          },
          () => undefined,
        );
        return;
      }
      if (incoming.type === "result") {
        const answer = incoming as { id?: unknown; ok?: unknown; outcome?: unknown };
        const done = typeof answer.id === "string" ? rescuing.get(answer.id) : undefined;
        if (typeof answer.id === "string") rescuing.delete(answer.id);
        done?.(answer.ok === true && typeof answer.outcome === "string" ? answer.outcome : "refused");
        return;
      }
      if (incoming.type !== "files-result") return;
      const answer = incoming as Extract<FilesMessage, { type: "files-result" }>;
      const then = waiting.get(answer.id);
      waiting.delete(answer.id);
      then?.(answer);
    },
    setOnline(next) {
      online = next;
      // The textarea stays editable offline: typed text is held and flushed on return.
      void autosave.setOnline(next);
      if (next) {
        loadList();
        if (openPath) showMessage("");
      } else if (!openPath) {
        showMessage("Ascend is not reachable.");
      }
    },
    realmChanged(realm) {
      realmPath = realm;
      // The editor is read-only while the text is settled, so nothing typed
      // now can slip in after the rescue copy was taken.
      text.readOnly = true;
      transition = transition.then(async () => {
        const leave = await settleBeforeRealmChange(autosave, sendRescue);
        text.readOnly = false;
        // `kept`: even the Inbox refused, so the editor is left holding the text.
        if (leave.kind === "kept") {
          showRescue(realmLeaveNotice(leave));
          return;
        }
        reset();
        showRescue(realmLeaveNotice(leave));
        if (online) loadList();
      });
    },
  };
}
