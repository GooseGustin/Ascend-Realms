import { describe, expect, test } from "bun:test";
import { createPanelBridge } from "../src/panel-bridge";
import {
  AUTOSAVE_DELAY_MS,
  createAutosave,
  FILES_COMMANDS,
  filesPayload,
  folderOptions,
  newNotePath,
  parseFilesRequest,
  runFiles,
  type OpenNote,
  type SaveStatus,
} from "../src/panel-files";

// Issue #129. The panel names an operation, never a command or a Realm; the
// worker builds the payload. The Service enforces the Realm and Private limits
// (service/tests/panel-notes.test.ts).

describe("parseFilesRequest", () => {
  test("accepts the four operations", () => {
    expect(parseFilesRequest({ type: "files", id: "1", op: "list" })).toEqual({ type: "files", id: "1", op: "list" });
    expect(parseFilesRequest({ type: "files", id: "1", op: "search", query: "x" })).toMatchObject({ op: "search" });
    expect(parseFilesRequest({ type: "files", id: "1", op: "read", path: "A/b.md" })).toMatchObject({ op: "read" });
    expect(
      parseFilesRequest({ type: "files", id: "1", op: "save", path: "A/b.md", content: "", baseVersion: "v" }),
    ).toMatchObject({ op: "save", content: "" });
  });

  test("drops anything malformed, including a save with no base version", () => {
    expect(parseFilesRequest({ type: "files", id: "1", op: "delete", path: "a.md" })).toBeUndefined();
    expect(parseFilesRequest({ type: "files", op: "list" })).toBeUndefined();
    expect(parseFilesRequest({ type: "files", id: "1", op: "read" })).toBeUndefined();
    expect(parseFilesRequest({ type: "files", id: "1", op: "save", path: "a.md", content: "x" })).toBeUndefined();
    expect(parseFilesRequest("files")).toBeUndefined();
  });
});

describe("filesPayload", () => {
  test("carries only what the Service reads, and never a Realm", () => {
    const request = parseFilesRequest({
      type: "files",
      id: "1",
      op: "save",
      path: "Coding/a.md",
      content: "x",
      baseVersion: "v",
      realm: "Writing",
      command: "task.remove",
    });
    expect(request).toBeDefined();
    expect(filesPayload(request!)).toEqual({ path: "Coding/a.md", content: "x", baseVersion: "v" });
  });

  test("the worker may call only the five panel note commands and the folder list", () => {
    expect(Object.values(FILES_COMMANDS).sort()).toEqual([
      "panel.folder.list",
      "panel.note.create",
      "panel.note.list",
      "panel.note.read",
      "panel.note.save",
      "panel.note.search",
    ]);
  });
});

describe("runFiles", () => {
  test("shapes a list and a read", async () => {
    const list = await runFiles(async () => ({ notes: [{ path: "A/b.md", title: "B", updated_at: "t", daily: true }] }), {
      type: "files",
      id: "1",
      op: "list",
    });
    expect(list).toMatchObject({ ok: true, notes: [{ path: "A/b.md", daily: true }] });
    const read = await runFiles(async () => ({ path: "A/b.md", content: "hi", version: "v1" }), {
      type: "files",
      id: "2",
      op: "read",
      path: "A/b.md",
    });
    expect(read).toMatchObject({ ok: true, note: { content: "hi", version: "v1" } });
  });

  test("turns a refusal into plain text and keeps its code", async () => {
    const answer = await runFiles(
      async () => {
        throw new Error("forbidden");
      },
      { type: "files", id: "1", op: "read", path: "Writing/x.md" },
    );
    expect(answer).toMatchObject({ ok: false, code: "forbidden", error: "The panel cannot open that note." });
  });
});

describe("the bridge", () => {
  test("relays a files request as its panel command and answers on the same port", async () => {
    const calls: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const bridge = createPanelBridge({
      request: async (type, payload) => {
        calls.push({ type, payload });
        return { notes: [] };
      },
      capture: async () => "saved",
      loadQueue: async () => [],
      openApp: async () => undefined,
    });
    const sent: unknown[] = [];
    const port = { postMessage: (message: unknown) => void sent.push(message) };
    bridge.receive(port as never, { type: "files", id: "9", op: "search", query: "zebra", realm: "Writing" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual([{ type: "panel.note.search", payload: { query: "zebra" } }]);
    expect(sent).toEqual([{ type: "files-result", id: "9", ok: true, op: "search", notes: [] }]);
  });

  test("does not forward a command the panel names itself", async () => {
    const calls: string[] = [];
    const bridge = createPanelBridge({
      request: async (type) => {
        calls.push(type);
        return {};
      },
      capture: async () => "saved",
      loadQueue: async () => [],
      openApp: async () => undefined,
    });
    bridge.receive({ postMessage: () => undefined } as never, { type: "files", id: "1", op: "note.read", path: "a.md" });
    bridge.receive({ postMessage: () => undefined } as never, { type: "note.read", id: "1", path: "a.md" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual([]);
  });
});

describe("createAutosave", () => {
  function setup(saveImpl?: (path: string, content: string, base: string) => Promise<OpenNote>) {
    const saves: Array<{ path: string; content: string; base: string }> = [];
    const statuses: SaveStatus[] = [];
    const timers = new Map<number, { callback: () => void; ms: number }>();
    let next = 0;
    let version = 0;
    const autosave = createAutosave({
      save: async (path, content, base) => {
        saves.push({ path, content, base });
        if (saveImpl) return saveImpl(path, content, base);
        version += 1;
        return { path, content, version: `v${version}` };
      },
      read: async (path) => ({ path, content: "disk", version: "vr" }),
      onStatus: (status) => void statuses.push(status),
      setTimer: (callback, ms) => {
        next += 1;
        timers.set(next, { callback, ms });
        return next;
      },
      clearTimer: (handle) => void timers.delete(handle as number),
    });
    const fire = () => {
      for (const [handle, timer] of [...timers]) {
        timers.delete(handle);
        timer.callback();
      }
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    return { autosave, saves, statuses, timers, fire, settle };
  }

  const note: OpenNote = { path: "Coding/a.md", content: "hello", version: "v0" };

  test("saves about 800 ms after typing stops, quoting the version it read", async () => {
    const { autosave, saves, timers, fire, settle } = setup();
    autosave.open(note);
    autosave.edit("hello w");
    autosave.edit("hello world");
    // Typing again restarts the wait: one timer, not two.
    expect(timers.size).toBe(1);
    expect([...timers.values()][0]?.ms).toBe(AUTOSAVE_DELAY_MS);
    fire();
    await settle();
    expect(saves).toEqual([{ path: "Coding/a.md", content: "hello world", base: "v0" }]);
  });

  test("the next save quotes the version the last one returned", async () => {
    const { autosave, saves, fire, settle } = setup();
    autosave.open(note);
    autosave.edit("one");
    fire();
    await settle();
    autosave.edit("two");
    fire();
    await settle();
    expect(saves.map((save) => save.base)).toEqual(["v0", "v1"]);
  });

  test("text typed while a save is out is saved after it, not lost", async () => {
    let release: (value: OpenNote) => void = () => undefined;
    let calls = 0;
    const { autosave, saves, fire, settle } = setup(() => {
      calls += 1;
      return calls === 1
        ? new Promise<OpenNote>((resolve) => (release = resolve))
        : Promise.resolve({ ...note, version: "v2" });
    });
    autosave.open(note);
    autosave.edit("first");
    fire();
    await settle();
    autosave.edit("first and more");
    release({ ...note, version: "v1" });
    await settle();
    await settle();
    expect(saves.map((save) => [save.content, save.base])).toEqual([
      ["first", "v0"],
      ["first and more", "v1"],
    ]);
  });

  test("a refused save shows its error and keeps the text; it does not retry on its own", async () => {
    const { autosave, saves, statuses, timers, fire, settle } = setup(async () => {
      throw new Error("This note changed elsewhere, so it was not saved.");
    });
    autosave.open(note);
    autosave.edit("mine");
    fire();
    await settle();
    expect(statuses.at(-1)).toEqual({ error: "This note changed elsewhere, so it was not saved." });
    expect(timers.size).toBe(0);
    expect(saves).toHaveLength(1);
  });

  test("a note switched away from is never saved over the new one", async () => {
    const { autosave, saves, timers } = setup();
    autosave.open(note);
    autosave.edit("typed");
    autosave.open({ path: "Coding/b.md", content: "b", version: "w0" });
    expect(timers.size).toBe(0);
    expect(saves).toEqual([]);
  });

  test("flush saves pending text at once", async () => {
    const { autosave, saves } = setup();
    autosave.open(note);
    autosave.edit("typed");
    await autosave.flush();
    expect(saves).toEqual([{ path: "Coding/a.md", content: "typed", base: "v0" }]);
  });

  test("an edit back to the saved text schedules nothing", () => {
    const { autosave, timers } = setup();
    autosave.open(note);
    autosave.edit("hello!");
    autosave.edit("hello");
    expect(timers.size).toBe(0);
  });
});

// Issue #132: "+ New note". The panel sends only a path; the Service decides.
describe("new note", () => {
  test("parses a create request and carries only the path", () => {
    const request = parseFilesRequest({ type: "files", id: "1", op: "create", path: "Coding/a", realm: "Writing", content: "x" });
    expect(request).toEqual({ type: "files", id: "1", op: "create", path: "Coding/a" });
    expect(filesPayload(request!)).toEqual({ path: "Coding/a" });
    expect(parseFilesRequest({ type: "files", id: "1", op: "create" })).toBeUndefined();
    expect(parseFilesRequest({ type: "files", id: "1", op: "create", path: "" })).toBeUndefined();
  });

  test("relays through panel.note.create and answers with the note and its version", async () => {
    const calls: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const answer = await runFiles(
      async (type, payload) => {
        calls.push({ type, payload });
        return { path: "Coding/a.md", content: "# a\n", version: "v1" };
      },
      { type: "files", id: "1", op: "create", path: "Coding/a" },
    );
    expect(calls).toEqual([{ type: "panel.note.create", payload: { path: "Coding/a" } }]);
    expect(answer).toEqual({
      type: "files-result",
      id: "1",
      ok: true,
      op: "create",
      note: { path: "Coding/a.md", content: "# a\n", version: "v1" },
    });
  });

  test("says in words that a name is taken or unusable, and keeps the code", async () => {
    const taken = await runFiles(
      async () => {
        throw new Error("note_exists");
      },
      { type: "files", id: "1", op: "create", path: "Coding/a" },
    );
    expect(taken).toMatchObject({ ok: false, code: "note_exists", error: "A note with that name already exists." });
    const bad = await runFiles(
      async () => {
        throw new Error("invalid_payload");
      },
      { type: "files", id: "2", op: "create", path: "Coding/?" },
    );
    expect(bad).toMatchObject({ ok: false, error: "That name cannot be used. Avoid dots at the start and < > \" | ? *." });
  });

  test("the created note opens with its version, so autosave works on it", async () => {
    const saves: Array<[string, string, string]> = [];
    const timers = new Map<number, () => void>();
    let next = 0;
    const autosave = createAutosave({
      save: async (path, content, baseVersion) => {
        saves.push([path, content, baseVersion]);
        return { path, content, version: "v2" };
      },
      read: async (path) => ({ path, content: "", version: "v2" }),
      onStatus: () => undefined,
      setTimer: (callback) => {
        next += 1;
        timers.set(next, callback);
        return next;
      },
      clearTimer: (handle) => void timers.delete(handle as number),
    });
    autosave.open({ path: "Coding/a.md", content: "# a\n", version: "v1" });
    autosave.edit("# a\n\nhello");
    await autosave.flush();
    expect(saves).toEqual([["Coding/a.md", "# a\n\nhello", "v1"]]);
  });

  test("builds the path from the Realm, a folder and a name", () => {
    expect(newNotePath("Coding", "", "Idea")).toBe("Coding/Idea");
    expect(newNotePath("Coding", "deep/er", " Idea.md ")).toBe("Coding/deep/er/Idea.md");
    expect(newNotePath("Coding", "/deep/", "x")).toBe("Coding/deep/x");
    expect(newNotePath("Coding", "", "   ")).toBeUndefined();
    expect(newNotePath("Coding", "", "a/b")).toBeUndefined();
    expect(newNotePath("Coding", "", "a\\b")).toBeUndefined();
    expect(newNotePath(null, "", "x")).toBeUndefined();
  });

  test("offers the Service's folders Realm-relative, root first, and drops strangers", () => {
    const listed = ["Coding/z", "Coding/deep/er", "Coding/deep", "Writing/x", "CodingX/y"];
    expect(folderOptions("Coding", listed)).toEqual(["", "deep", "deep/er", "z"]);
    expect(folderOptions("Coding", [])).toEqual([""]);
    expect(folderOptions(null, listed)).toEqual([""]);
  });

  test("parses a folders request and carries no Realm or path", () => {
    const request = parseFilesRequest({ type: "files", id: "1", op: "folders", realm: "Writing", path: "Writing" });
    expect(request).toEqual({ type: "files", id: "1", op: "folders" });
    expect(filesPayload(request!)).toEqual({});
    expect(parseFilesRequest({ type: "files", op: "folders" })).toBeUndefined();
  });

  test("relays through panel.folder.list and answers with the folder paths", async () => {
    const calls: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const answer = await runFiles(
      async (type, payload) => {
        calls.push({ type, payload });
        return { realm: "Coding", folders: ["Coding/empty", 7, "Coding/deep"] };
      },
      { type: "files", id: "1", op: "folders" },
    );
    expect(calls).toEqual([{ type: "panel.folder.list", payload: {} }]);
    expect(answer).toEqual({
      type: "files-result",
      id: "1",
      ok: true,
      op: "folders",
      folders: ["Coding/empty", "Coding/deep"],
    });
  });

  test("a folders refusal or a malformed answer comes back as a failure", async () => {
    const refusal = await runFiles(
      async () => {
        throw new Error("no_realm");
      },
      { type: "files", id: "1", op: "folders" },
    );
    expect(refusal).toMatchObject({ ok: false, op: "folders", code: "no_realm" });
    const odd = await runFiles(async () => ({}), { type: "files", id: "2", op: "folders" });
    expect(odd).toMatchObject({ ok: false, code: "bad_answer" });
  });
});
