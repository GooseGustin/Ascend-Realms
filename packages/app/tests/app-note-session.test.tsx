/**
 * The whole app over a fake Service (issue #42): a write that rewrites the
 * open note is read back into the editor, and of two quick Realm switches
 * only the later one paints, however late the first one's answers arrive.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { dailyNotePath, localDateString, type Note, type Realm, type Task } from "@ascend/shared";
import { App } from "../src/App";

const DAILY = dailyNotePath(localDateString());
/** The whole app mounts with CodeMirror; a busy machine needs more than the default second. */
const SLOW = { timeout: 5000 };
const REALMS: Realm[] = [
  { path: "Core", name: "Core", config: {} },
  { path: "Coding", name: "Coding", config: {} },
  { path: "Writing", name: "Writing", config: {} },
];

function task(path: string, line: number, text: string): Task {
  return {
    id: `${path}:${line}`,
    path,
    line,
    text,
    done: false,
    created_at: "",
    updated_at: "",
    parentId: undefined,
    blockId: undefined,
    carried: undefined,
    indent: 0,
  };
}

/** The vault as the fake Service holds it. */
let disk: Map<string, string>;
/** Set by a test to hold one request open until it lets it go. */
let hold: ((url: string) => Promise<void> | undefined) | null;

function noteAt(path: string): Note {
  const content = disk.get(path) ?? "";
  return { path, id: undefined, title: path, content, realm: path.split("/")[0] ?? "Core", updated_at: "", version: `v:${content}` };
}

function tasksIn(realm: string): Task[] {
  return [...disk.entries()]
    .filter(([path]) => path.startsWith(`${realm}/`))
    .flatMap(([path, content]) =>
      content.split("\n").flatMap((line, index) => {
        const match = /^- \[ \] (.*)$/.exec(line);
        return match?.[1] ? [task(path, index + 1, match[1])] : [];
      }),
    );
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function route(url: URL, init: RequestInit | undefined): Promise<Response> {
  const method = init?.method ?? "GET";
  const path = url.pathname;
  if (path === "/api/handshake") return json({ ok: true, port: 1, vault: "v", environment: "development" });
  if (path === "/api/view-state") return json({ realm: "Core", notes: {}, tabs: {}, collapsed: {}, folders: {}, positions: {}, locked: {} });
  if (path === "/api/bootstrap") return json({ ok: true, vault: "v", realms: REALMS, files: [...disk.keys()], inboxCount: 0 });
  if (path === "/api/status") return json({ ok: true, port: 1, gitState: "unavailable" });
  if (path === "/api/tasks" && method === "GET") return json({ tasks: tasksIn(url.searchParams.get("realm") ?? "") });
  if (path === "/api/projects") return json({ projects: [] });
  if (path === "/api/pins") return json({ pins: [] });
  if (path === "/api/yesterday") return json({ date: "", tasks: [] });
  if (path === "/api/daily") {
    if (!disk.has(DAILY)) disk.set(DAILY, "# Today\n\n## Plan\n");
    return json(noteAt(DAILY));
  }
  if (path === "/api/daily/committed") return json({ date: "", blockIds: [] });
  if (path === "/api/daily/commit") {
    const body = JSON.parse(String(init?.body)) as { path: string; line: number };
    const text = (disk.get(body.path) ?? "").split("\n")[body.line - 1]?.replace("- [ ] ", "") ?? "";
    disk.set(DAILY, `${disk.get(DAILY) ?? ""}- [ ] ${text} ^c1\n`);
    return json({ path: DAILY });
  }
  if (path === "/api/backlinks") return json({ backlinks: [] });
  if (path.startsWith("/api/notes/")) {
    const notePath = decodeURIComponent(path.slice("/api/notes/".length));
    if (method === "PUT") {
      const body = JSON.parse(String(init?.body)) as { content: string; baseVersion?: string };
      if (body.baseVersion !== undefined && body.baseVersion !== noteAt(notePath).version) {
        return json({ ok: false, code: "note_conflict", message: "changed", details: { current: noteAt(notePath) } }, 409);
      }
      disk.set(notePath, body.content);
    }
    return json(noteAt(notePath));
  }
  return json({});
}

/** Stands in for the Service's socket; nothing is pushed in these tests. */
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
    ["Core/Tasks.md", "# Tasks\n\n- [ ] Ship the session\n"],
    ["Coding/Tasks.md", "# Tasks\n\n- [ ] Coding only\n"],
    ["Writing/Tasks.md", "# Tasks\n\n- [ ] Writing only\n"],
  ]);
  hold = null;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), "http://127.0.0.1");
    await hold?.(url.toString());
    return route(url, init);
  }) as typeof fetch;
  globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  globalThis.WebSocket = realSocket;
});

function editorText(): string {
  const dom = document.querySelector<HTMLElement>(".cm-editor");
  const view = dom ? EditorView.findFromDOM(dom) : null;
  return view?.state.doc.toString() ?? "";
}

describe("the app and the open note", () => {
  test("committing a task while today's Daily is open shows the committed line in the editor", async () => {
    render(<App />);
    await waitFor(() => expect(editorText()).toContain("## Plan"), SLOW);

    // Core's own lines come first; the other Realms' sections follow.
    const [commit] = await screen.findAllByTitle("Commit to today's Daily Note", undefined, SLOW);
    fireEvent.click(commit as HTMLElement);

    await waitFor(() => expect(editorText()).toContain("- [ ] Ship the session ^c1"), SLOW);
    // The next keystroke builds on the committed line, never on the old text.
    expect(disk.get(DAILY)).toContain("Ship the session ^c1");
  }, 30_000);

  test("of two quick Realm switches only the later one paints", async () => {
    render(<App />);
    await waitFor(() => expect(editorText()).toContain("## Plan"), SLOW);

    // The switch to Coding is slow to hear back; the one to Writing is not.
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => (release = resolve));
    hold = (url) => (url.includes("/api/tasks?realm=Coding") ? slow : undefined);

    const tab = (name: string) =>
      screen.getAllByRole("tab").find((item) => item.textContent?.startsWith(name)) as HTMLElement;
    fireEvent.click(tab("Coding"));
    fireEvent.click(tab("Writing"));
    await waitFor(() => expect(screen.getAllByText("Writing only").length).toBeGreaterThan(0), SLOW);

    await act(async () => {
      release();
      await slow;
    });
    // Give the stale load every chance to land before looking.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    expect(tab("Writing").getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText("Coding only")).toBeNull();
    expect(document.querySelector(".note-path")?.textContent).toBe("Writing/Tasks.md");
  }, 30_000);
});
