/**
 * The per-note read-only lock: the editor guard, the controls that go inert,
 * the status line and tab, and the view state it is kept in.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { undo } from "@codemirror/commands";
import type { Note, Realm } from "@ascend/shared";
import { App } from "../src/App";
import type { ViewState } from "../src/api";
import { InsertBar } from "../src/InsertBar";
import { NoteEditor } from "../src/NoteEditor";
import { NoteStatus, NoteTabs } from "../src/notes/NoteTabs";
import { MAX_LOCKED, pruneLocked, withLock } from "../src/notes/noteLock";
import { remapPathKeys } from "../src/explorer/folderState";
import { openCardPopover } from "../src/cardButton";
import { insertFootnote, toggleHighlight } from "../src/annotations";
import { markLinksAsImages, markPastedImageLinks, toggleLinkImage } from "../src/linkImages";
import { toggleTaskLine } from "../src/decorations";
import { SHORTCUTS } from "../src/shortcuts";

const SLOW = { timeout: 5000 };

afterEach(cleanup);

function editorView(): EditorView {
  const dom = document.querySelector<HTMLElement>(".cm-editor");
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error("no editor");
  return view;
}

/** A user edit as typing makes it: a change tagged `input.type`. */
function type(view: EditorView, text: string): void {
  view.dispatch({ changes: { from: 0, insert: text }, userEvent: "input.type" });
}

describe("the editor guard", () => {
  test("a locked editor refuses typed, pasted and programmatic edits, and keeps selection", () => {
    render(<NoteEditor content="hello world" onChange={() => undefined} locked />);
    const view = editorView();
    expect(view.state.readOnly).toBe(true);
    type(view, "X");
    view.dispatch({ changes: { from: 0, insert: "Y" }, userEvent: "input.paste" });
    view.dispatch({ changes: { from: 0, to: 5 }, userEvent: "delete.cut" });
    expect(view.state.doc.toString()).toBe("hello world");
    view.dispatch({ selection: { anchor: 0, head: 5 } });
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("hello");
  });

  test("locking and unlocking reconfigures the same editor, keeping its history", () => {
    const { rerender } = render(<NoteEditor content="hello" onChange={() => undefined} locked={false} />);
    const view = editorView();
    type(view, "A");
    expect(view.state.doc.toString()).toBe("Ahello");
    rerender(<NoteEditor content="hello" onChange={() => undefined} locked />);
    expect(editorView()).toBe(view);
    type(view, "B");
    expect(view.state.doc.toString()).toBe("Ahello");
    expect(undo(view)).toBe(false);
    expect(view.dom.classList.contains("cm-locked")).toBe(true);
    rerender(<NoteEditor content="hello" onChange={() => undefined} locked={false} />);
    type(view, "C");
    expect(view.state.doc.toString()).toBe("CAhello");
    expect(view.dom.classList.contains("cm-locked")).toBe(false);
  });

  test("typing does not reach onChange, but a reload from outside still lands", () => {
    const changes: string[] = [];
    const { rerender } = render(<NoteEditor content="one" onChange={(value) => changes.push(value)} locked />);
    type(editorView(), "X");
    expect(changes).toEqual([]);
    // A Flashcards review stamps a block id through the Service; the note
    // session reloads the editor with it.
    rerender(<NoteEditor content="one ^abc123" onChange={(value) => changes.push(value)} locked />);
    expect(editorView().state.doc.toString()).toBe("one ^abc123");
    expect(changes).toEqual([]);
  });

  test("Mod-Alt-l asks to toggle the lock, locked or not", () => {
    let asked = 0;
    render(<NoteEditor content="x" onChange={() => undefined} locked onToggleLock={() => (asked += 1)} />);
    const content = editorView().contentDOM;
    fireEvent.keyDown(content, { key: "l", code: "KeyL", ctrlKey: true, altKey: true });
    expect(asked).toBe(1);
    expect(SHORTCUTS.some((row) => row.keys === "Mod+Alt+L")).toBe(true);
  });
});

describe("what writes to the note is inert in a locked editor", () => {
  function locked(doc: string, anchor = 0, head = anchor): EditorView {
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor, head },
        extensions: [markdown({ base: markdownLanguage }), EditorState.readOnly.of(true), markPastedImageLinks],
      }),
      parent: document.body,
    });
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    return view;
  }

  test("a checkbox does not toggle or report", () => {
    const view = locked("- [ ] task");
    let reported = 0;
    toggleTaskLine(view, 1, () => (reported += 1));
    expect(view.state.doc.toString()).toBe("- [ ] task");
    expect(reported).toBe(0);
    view.destroy();
  });

  test("the Card popover does not open", () => {
    const view = locked("a Card here", 2, 6);
    expect(openCardPopover(view)).toBe(false);
    view.destroy();
  });

  test("a pasted image link is left to the editor, which refuses it", () => {
    const view = locked("");
    const event = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    event.clipboardData = { files: [], getData: () => "[a](https://x.test/a.png)" };
    view.contentDOM.dispatchEvent(event);
    expect(view.state.doc.toString()).toBe("");
    view.destroy();
  });

  test("the commands change nothing in a locked NoteEditor", () => {
    const doc = "[a](https://x.test/a.png) and [b](https://x.test/page)";
    render(<NoteEditor content={doc} onChange={() => undefined} locked />);
    const view = editorView();
    view.dispatch({ selection: { anchor: 1, head: 8 } });
    // These dispatch straight to the view; the editor's guard filter is what
    // stops them there, which the read-only state alone would not.
    markLinksAsImages(view);
    toggleLinkImage(view);
    toggleHighlight(view);
    insertFootnote(view);
    expect(view.state.doc.toString()).toBe(doc);
  });
});

describe("the controls", () => {
  test("every insert control is disabled with the locked tooltip", () => {
    render(<InsertBar viewRef={{ current: null }} inTable canUpload onLink locked />);
    const buttons = screen.getAllByRole("button") as HTMLButtonElement[];
    expect(buttons.length).toBeGreaterThanOrEqual(6);
    for (const button of buttons) {
      expect(button.disabled).toBe(true);
      expect(button.title).toBe("This note is locked");
    }
  });

  test("the lock button is pressed when locked, and the status line says Locked", () => {
    const toggled: number[] = [];
    const { rerender } = render(
      <NoteStatus path="A/x.md" content="hi" saveState="saved" onPin={() => undefined} pinned={false} onToggleLock={() => toggled.push(1)} />,
    );
    const unlocked = screen.getByRole("button", { name: "Lock this note (read-only)" });
    expect(unlocked.getAttribute("aria-pressed")).toBe("false");
    expect(unlocked.title.startsWith("Lock this note (read-only)")).toBe(true);
    expect(document.querySelector(".note-save")?.textContent).toBe("Saved");
    fireEvent.click(unlocked);
    expect(toggled).toHaveLength(1);
    rerender(
      <NoteStatus path="A/x.md" content="hi" saveState="saved" onPin={() => undefined} pinned={false} locked onToggleLock={() => undefined} />,
    );
    const pressed = screen.getByRole("button", { name: "Unlock this note" });
    expect(pressed.getAttribute("aria-pressed")).toBe("true");
    expect(pressed.title).toBe("Unlock this note");
    expect(document.querySelector(".note-save")?.textContent).toBe("Locked");
  });

  test("a locked note with unsaved text still says so, not Locked", () => {
    render(<NoteStatus path="A/x.md" content="hi" saveState="unsaved" onPin={() => undefined} pinned={false} locked />);
    expect(document.querySelector(".note-save")?.textContent).toBe("Unsaved");
  });

  test("a locked note's tab carries a small lock, and others do not", () => {
    render(
      <NoteTabs
        tabs={["A/x.md", "A/y.md"]}
        pins={[]}
        locked={{ "A/x.md": true }}
        selectedPath="A/x.md"
        open
        onSelect={() => undefined}
        onClose={() => undefined}
        onToggle={() => undefined}
        onNew={() => undefined}
      />,
    );
    const tabs = Array.from(document.querySelectorAll(".note-tab-main"));
    expect(tabs[0]?.querySelector('[aria-label="Locked"]')).not.toBeNull();
    expect(tabs[1]?.querySelector('[aria-label="Locked"]')).toBeNull();
  });
});

describe("the locked map", () => {
  test("locks and unlocks one path, independently of the others", () => {
    const one = withLock({}, "A/x.md", true);
    const two = withLock(one, "A/y.md", true);
    expect(two).toEqual({ "A/x.md": true, "A/y.md": true });
    expect(withLock(two, "A/x.md", false)).toEqual({ "A/y.md": true });
  });

  test("keeps only the newest beyond the cap", () => {
    let locked: Record<string, true> = {};
    for (let i = 0; i < MAX_LOCKED + 3; i += 1) locked = withLock(locked, `R/${i}.md`, true);
    expect(Object.keys(locked)).toHaveLength(MAX_LOCKED);
    expect(locked["R/0.md"]).toBeUndefined();
    expect(locked[`R/${MAX_LOCKED + 2}.md`]).toBe(true);
  });

  test("drops locks for notes that are gone, and follows a rename or move", () => {
    expect(pruneLocked({ "A/x.md": true, "A/gone.md": true }, ["A/x.md"])).toEqual({ "A/x.md": true });
    expect(remapPathKeys({ "A/x.md": true as const, "B/z.md": true as const }, "A/x.md", "A/new/x.md")).toEqual({
      "A/new/x.md": true,
      "B/z.md": true,
    });
    expect(remapPathKeys({ "A/x.md": true as const }, "A/x.md", null)).toEqual({});
  });
});

// ---------------------------------------------------------------- the app

const REALMS: Realm[] = [
  { path: "Core", name: "Core", config: {} },
  { path: "Coding", name: "Coding", config: {} },
];
let disk: Map<string, string>;
let stored: ViewState;
let puts: ViewState[];
/** Order of the Service calls that matter: note saves and view-state writes. */
let calls: string[];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function noteAt(path: string): Note {
  const content = disk.get(path) ?? "";
  return { path, id: undefined, title: path, content, realm: path.split("/")[0] ?? "Core", updated_at: "", version: `v:${content}` };
}

async function route(url: URL, init: RequestInit | undefined): Promise<Response> {
  const method = init?.method ?? "GET";
  const path = url.pathname;
  if (path === "/api/handshake") return json({ ok: true, port: 1, vault: "v", environment: "development" });
  if (path === "/api/view-state") {
    if (method === "PUT") {
      stored = JSON.parse(String(init?.body)) as ViewState;
      puts.push(stored);
      calls.push(`view:${Object.keys(stored.locked).sort().join(",")}`);
    }
    return json(stored);
  }
  if (path === "/api/bootstrap") return json({ ok: true, vault: "v", realms: REALMS, files: [...disk.keys()], inboxCount: 0 });
  if (path === "/api/status") return json({ ok: true, port: 1, gitState: "unavailable" });
  if (path === "/api/tasks") return json({ tasks: [] });
  if (path === "/api/projects") return json({ projects: [] });
  if (path === "/api/pins") return json({ pins: [] });
  if (path === "/api/yesterday") return json({ date: "", tasks: [] });
  if (path === "/api/daily") return json(noteAt("Core/Daily/today.md"));
  if (path === "/api/daily/committed") return json({ date: "", blockIds: [] });
  if (path === "/api/backlinks") return json({ backlinks: [] });
  if (path.startsWith("/api/notes/")) {
    const target = decodeURIComponent(path.slice("/api/notes/".length));
    if (method === "PUT") {
      const body = JSON.parse(String(init?.body)) as { content: string };
      disk.set(target, body.content);
      calls.push(`save:${target}`);
    }
    return json(noteAt(target));
  }
  return json({});
}

class QuietSocket {
  onopen = null;
  onmessage = null;
  onclose = null;
  onerror = null;
  send() {}
  close() {}
}

const realFetch = globalThis.fetch;
const realSocket = globalThis.WebSocket;

describe("the lock in the app", () => {
  beforeEach(() => {
    disk = new Map([
      ["Core/Daily/today.md", "# Today\n"],
      ["Coding/a.md", "# A\n"],
      ["Coding/b.md", "# B\n"],
    ]);
    stored = {
      realm: "Coding",
      notes: { Coding: "Coding/a.md" },
      tabs: { Coding: ["Coding/a.md", "Coding/b.md"] },
      collapsed: {},
      folders: {},
      positions: {},
      locked: {},
    };
    puts = [];
    calls = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
      route(new URL(String(input), "http://127.0.0.1"), init)) as typeof fetch;
    globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = realFetch;
    globalThis.WebSocket = realSocket;
  });

  const path = () => document.querySelector(".note-path")?.textContent;

  test("the button locks the open note only, and the lock is saved in the view state", async () => {
    render(<App />);
    await waitFor(() => expect(path()).toBe("Coding/a.md"), SLOW);
    fireEvent.click(screen.getByRole("button", { name: "Lock this note (read-only)" }));
    await waitFor(() => expect(editorView().state.readOnly).toBe(true), SLOW);
    expect(document.querySelector(".note-save")?.textContent).toBe("Locked");
    await waitFor(() => expect(puts.at(-1)?.locked).toEqual({ "Coding/a.md": true }), SLOW);

    // Per file: the other note is open for editing.
    fireEvent.click(screen.getByRole("tab", { name: /^b/ }));
    await waitFor(() => expect(path()).toBe("Coding/b.md"), SLOW);
    expect(editorView().state.readOnly).toBe(false);
    expect(screen.getByRole("button", { name: "Lock this note (read-only)" }).getAttribute("aria-pressed")).toBe("false");
    const tabs = Array.from(document.querySelectorAll(".note-tab-main"));
    expect(tabs[0]?.querySelector('[aria-label="Locked"]')).not.toBeNull();
    expect(tabs[1]?.querySelector('[aria-label="Locked"]')).toBeNull();
  }, 30_000);

  test("a lock comes back from the view state, and the button unlocks it", async () => {
    stored.locked = { "Coding/a.md": true };
    render(<App />);
    await waitFor(() => expect(path()).toBe("Coding/a.md"), SLOW);
    await waitFor(() => expect(editorView().state.readOnly).toBe(true), SLOW);
    fireEvent.click(screen.getByRole("button", { name: "Unlock this note" }));
    await waitFor(() => expect(editorView().state.readOnly).toBe(false), SLOW);
    await waitFor(() => expect(puts.at(-1)?.locked).toEqual({}), SLOW);
  }, 30_000);

  test("a lock for a note that is no longer in the vault is dropped", async () => {
    stored.locked = { "Coding/a.md": true, "Coding/deleted.md": true };
    render(<App />);
    await waitFor(() => expect(path()).toBe("Coding/a.md"), SLOW);
    fireEvent.click(screen.getByRole("tab", { name: /^b/ }));
    await waitFor(() => expect(puts.length).toBeGreaterThan(0), SLOW);
    expect(Object.keys(puts.at(-1)?.locked ?? {})).toEqual(["Coding/a.md"]);
  }, 30_000);

  test("locking with unsaved typing saves it first", async () => {
    render(<App />);
    await waitFor(() => expect(path()).toBe("Coding/a.md"), SLOW);
    await waitFor(() => expect(() => editorView()).not.toThrow(), SLOW);
    act(() => {
      type(editorView(), "typed ");
    });
    await waitFor(() => expect(document.querySelector(".note-save")?.textContent).toBe("Unsaved"), SLOW);
    fireEvent.click(screen.getByRole("button", { name: "Lock this note (read-only)" }));
    await waitFor(() => expect(editorView().state.readOnly).toBe(true), SLOW);
    expect(disk.get("Coding/a.md")).toBe("typed # A\n");
    await waitFor(() => expect(calls).toContain("view:Coding/a.md"), SLOW);
    expect(calls.indexOf("save:Coding/a.md")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("save:Coding/a.md")).toBeLessThan(calls.indexOf("view:Coding/a.md"));
  }, 30_000);

  test("a locked note in the app refuses an edit made straight to its view", async () => {
    stored.locked = { "Coding/a.md": true };
    render(<App />);
    await waitFor(() => expect(editorView().state.readOnly).toBe(true), SLOW);
    const view = editorView();
    view.dispatch({ changes: { from: view.state.doc.length, insert: "x" }, userEvent: "input.type" });
    expect(view.state.doc.toString()).toBe("# A\n");
    expect(document.querySelector(".note-save")?.textContent).toBe("Locked");
  }, 30_000);
});
