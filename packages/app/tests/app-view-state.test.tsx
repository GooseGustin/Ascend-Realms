/**
 * The app over a fake Service, for what it remembers between visits: the
 * explorer's folder choices and each note's reading position travel in the
 * view state and come back from it.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import type { Note, Realm } from "@ascend/shared";
import { App } from "../src/App";
import type { ViewState } from "../src/api";

const SLOW = { timeout: 5000 };
const REALMS: Realm[] = [
  { path: "Core", name: "Core", config: {} },
  { path: "Coding", name: "Coding", config: {} },
];

let disk: Map<string, string>;
/** What the Service holds as the view state; the app reads it on load and writes it back. */
let stored: ViewState;
/** Every view state the app PUT, in order. */
let puts: ViewState[];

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
  if (path.startsWith("/api/notes/")) return json(noteAt(decodeURIComponent(path.slice("/api/notes/".length))));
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

beforeEach(() => {
  disk = new Map([
    ["Core/Daily/today.md", "# Today\n"],
    ["Coding/Notes/a.md", "# A\n"],
    ["Coding/Other/b.md", "# B\n"],
    ["Coding/Shut/c.md", "# C\n"],
    ["Coding/top.md", "# Top\n"],
  ]);
  stored = {
    realm: "Coding",
    notes: { Coding: "Coding/Notes/a.md" },
    tabs: { Coding: ["Coding/Notes/a.md"] },
    collapsed: {},
    folders: {},
    positions: {},
    locked: {},
  };
  puts = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
    route(new URL(String(input), "http://127.0.0.1"), init)) as typeof fetch;
  globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realSocket;
});

const folder = (name: string) => screen.getByRole("treeitem", { name });

function editorView(): EditorView {
  const dom = document.querySelector<HTMLElement>(".cm-editor");
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error("no editor");
  return view;
}

describe("the reading position", () => {
  test("comes back from the view state when the note opens", async () => {
    disk.set("Coding/Notes/a.md", "alpha beta gamma\n");
    stored.positions = { "Coding/Notes/a.md": { scrollTop: 0, anchor: 6, head: 10 } };
    render(<App />);
    await waitFor(() => expect(editorView().state.selection.main.anchor).toBe(6), SLOW);
    expect(editorView().state.selection.main.head).toBe(10);
  }, 30_000);

  test("is saved when the reader switches note, and restored when they come back", async () => {
    disk.set("Coding/Notes/a.md", "alpha beta gamma\n");
    stored.tabs = { Coding: ["Coding/Notes/a.md", "Coding/top.md"] };
    render(<App />);
    await waitFor(() => expect(document.querySelector(".note-path")?.textContent).toBe("Coding/Notes/a.md"), SLOW);
    editorView().dispatch({ selection: { anchor: 11, head: 16 } });

    fireEvent.click(screen.getByRole("tab", { name: /top/ }));
    await waitFor(() => expect(document.querySelector(".note-path")?.textContent).toBe("Coding/top.md"), SLOW);
    await waitFor(() => expect(puts.at(-1)?.positions["Coding/Notes/a.md"]).toMatchObject({ anchor: 11, head: 16 }), SLOW);

    fireEvent.click(screen.getByRole("tab", { name: /^a/ }));
    await waitFor(() => expect(document.querySelector(".note-path")?.textContent).toBe("Coding/Notes/a.md"), SLOW);
    await waitFor(() => expect(editorView().state.selection.main.anchor).toBe(11), SLOW);
  }, 30_000);

  test("is sent at once when the page is hidden", async () => {
    disk.set("Coding/Notes/a.md", "alpha beta gamma\n");
    render(<App />);
    await waitFor(() => expect(document.querySelector(".note-path")?.textContent).toBe("Coding/Notes/a.md"), SLOW);
    editorView().dispatch({ selection: { anchor: 3 } });
    window.dispatchEvent(new Event("pagehide"));
    await waitFor(() => expect(puts.at(-1)?.positions["Coding/Notes/a.md"]?.anchor).toBe(3), SLOW);
  }, 30_000);

  test("is dropped for a note that is no longer in the vault", async () => {
    stored.positions = {
      "Coding/Notes/a.md": { scrollTop: 0, anchor: 1, head: 1 },
      "Coding/deleted.md": { scrollTop: 5, anchor: 1, head: 1 },
    };
    render(<App />);
    await waitFor(() => expect(document.querySelector(".note-path")?.textContent).toBe("Coding/Notes/a.md"), SLOW);
    fireEvent.click(folder("Other"));
    await waitFor(() => expect(puts.length).toBeGreaterThan(0), SLOW);
    expect(Object.keys(puts.at(-1)?.positions ?? {})).not.toContain("Coding/deleted.md");
  }, 30_000);
});

describe("the explorer's folders", () => {
  test("start collapsed, except the folders of the open tab", async () => {
    render(<App />);
    await waitFor(() => expect(folder("Notes").getAttribute("aria-expanded")).toBe("true"), SLOW);
    expect(folder("Other").getAttribute("aria-expanded")).toBe("false");
    expect(folder("Shut").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("treeitem", { name: "a" })).toBeDefined();
  }, 30_000);

  test("keep the user's saved choices over the default, both ways", async () => {
    stored.folders = { "Coding/Notes": false, "Coding/Other": true };
    render(<App />);
    await waitFor(() => expect(folder("Other").getAttribute("aria-expanded")).toBe("true"), SLOW);
    expect(folder("Notes").getAttribute("aria-expanded")).toBe("false");
    expect(folder("Shut").getAttribute("aria-expanded")).toBe("false");
  }, 30_000);

  test("opening a note from the explorer reveals it and leaves hand-opened folders alone", async () => {
    stored.folders = { "Coding/Other": true };
    render(<App />);
    await waitFor(() => expect(folder("Other").getAttribute("aria-expanded")).toBe("true"), SLOW);

    // Open Shut by hand, then open its note: its tab's folder stays open, nothing else closes.
    fireEvent.click(folder("Shut"));
    fireEvent.click(await screen.findByRole("treeitem", { name: "c" }));
    await waitFor(() => expect(document.querySelector(".note-path")?.textContent).toBe("Coding/Shut/c.md"), SLOW);
    expect(folder("Shut").getAttribute("aria-expanded")).toBe("true");
    expect(folder("Other").getAttribute("aria-expanded")).toBe("true");
    expect(folder("Notes").getAttribute("aria-expanded")).toBe("true");
  }, 30_000);

  test("a toggle is saved in the view state", async () => {
    render(<App />);
    await waitFor(() => expect(folder("Other").getAttribute("aria-expanded")).toBe("false"), SLOW);
    fireEvent.click(folder("Other"));
    await waitFor(() => expect(puts.at(-1)?.folders["Coding/Other"]).toBe(true), SLOW);
  }, 30_000);
});
