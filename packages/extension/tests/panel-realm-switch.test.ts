import { describe, expect, test } from "bun:test";
import {
  createAutosave,
  FilesError,
  noteTitle,
  realmLeaveNotice,
  rescueChunks,
  RESCUE_ID_PREFIX,
  settleBeforeRealmChange,
  type OpenNote,
} from "../src/panel-files";
import { captureText } from "../src/panel-model";

// Issue #141: a Realm change must not drop unsaved text. The Service refuses
// writes outside the active Realm (panel-notes.ts), so a save after the change
// can fail; the text then goes to the Inbox through the capture path.

const note: OpenNote = { path: "Coding/a.md", content: "hello", version: "v0" };

/** An autosave whose save answers as the test says: ok, or a refusal code. */
function setup(save: "ok" | string) {
  const saves: Array<{ path: string; content: string; base: string }> = [];
  const autosave = createAutosave({
    save: async (path, content, base) => {
      saves.push({ path, content, base });
      if (save !== "ok") throw new FilesError("no", save);
      return { path, content, version: "v1" };
    },
    read: async (path) => ({ path, content: "x", version: "v9" }),
    onStatus: () => undefined,
    setTimer: () => 1,
    clearTimer: () => undefined,
  });
  autosave.open(note);
  return { autosave, saves };
}

const inbox = (outcome = "saved") => {
  const sent: string[] = [];
  return {
    sent,
    capture: async (text: string) => {
      sent.push(text);
      return outcome;
    },
  };
};

describe("settleBeforeRealmChange", () => {
  test("nothing unsaved: nothing is sent and the change goes on as before", async () => {
    const { autosave, saves } = setup("ok");
    const box = inbox();
    expect(await settleBeforeRealmChange(autosave, box.capture)).toEqual({ kind: "clean" });
    expect(saves).toHaveLength(0);
    expect(box.sent).toHaveLength(0);
  });

  test("a pending autosave is flushed first, against the note's own base version", async () => {
    const { autosave, saves } = setup("ok");
    autosave.edit("hello world");
    const box = inbox();
    expect(await settleBeforeRealmChange(autosave, box.capture)).toEqual({ kind: "flushed", path: "Coding/a.md" });
    expect(saves).toEqual([{ path: "Coding/a.md", content: "hello world", base: "v0" }]);
    expect(box.sent).toHaveLength(0);
    expect(autosave.hasUnsaved()).toBe(false);
  });

  test("a refused flush (forbidden after the Realm moved) sends the text to the Inbox with the note path", async () => {
    const { autosave } = setup("forbidden");
    autosave.edit("typed words");
    const box = inbox();
    const result = await settleBeforeRealmChange(autosave, box.capture);
    expect(result).toEqual({ kind: "rescued", path: "Coding/a.md" });
    expect(box.sent).toHaveLength(1);
    expect(box.sent[0]).toContain("Coding/a.md");
    expect(box.sent[0]).toContain("typed words");
    expect(captureText(box.sent[0])).toBe(box.sent[0]);
  });

  test("a conflict is rescued too, and the save is never forced", async () => {
    const { autosave, saves } = setup("note_conflict");
    autosave.edit("mine");
    const box = inbox();
    expect((await settleBeforeRealmChange(autosave, box.capture)).kind).toBe("rescued");
    expect(saves).toHaveLength(1);
    expect(box.sent[0]).toContain("mine");
  });

  test("text held offline is rescued; a queued capture counts as safe", async () => {
    const { autosave, saves } = setup("ok");
    await autosave.setOnline(false);
    autosave.edit("offline words");
    const box = inbox("queued");
    expect((await settleBeforeRealmChange(autosave, box.capture)).kind).toBe("rescued");
    expect(saves).toHaveLength(0);
    expect(box.sent[0]).toContain("offline words");
  });

  test("if the Inbox refuses too, the text is kept and nothing is called rescued", async () => {
    const { autosave } = setup("forbidden");
    autosave.edit("precious");
    const box = inbox("full");
    expect(await settleBeforeRealmChange(autosave, box.capture)).toEqual({ kind: "kept", path: "Coding/a.md" });
    expect(autosave.unsavedText()).toEqual({ path: "Coding/a.md", text: "precious" });
  });

  test("a capture that throws counts as refused", async () => {
    const { autosave } = setup("forbidden");
    autosave.edit("precious");
    const result = await settleBeforeRealmChange(autosave, async () => {
      throw new Error("port closed");
    });
    expect(result.kind).toBe("kept");
  });
});

describe("rescueChunks", () => {
  test("short text is one capture that names the note", () => {
    expect(rescueChunks("Coding/a.md", "idea")).toEqual(["Unsaved text from Coding/a.md\nidea"]);
  });

  test("long text is split so every part passes the panel's capture limit and nothing is lost", () => {
    const body = Array.from({ length: 400 }, (_, i) => `line number ${i}`).join("\n");
    const chunks = rescueChunks("Coding/a.md", body);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(captureText(chunk)).toBe(chunk);
    const rebuilt = chunks.map((chunk) => chunk.split("\n").slice(1).join("\n")).join("\n");
    expect(rebuilt.replace(/\s+/g, "")).toBe(body.replace(/\s+/g, ""));
    expect(chunks[0]).toContain("part 1 of");
  });

  test("a line longer than a part is cut, not dropped", () => {
    const chunks = rescueChunks("Coding/a.md", "x".repeat(5000));
    const bodies = chunks.map((chunk) => chunk.split("\n").slice(1).join(""));
    expect(bodies.join("")).toBe("x".repeat(5000));
  });

  test("blank text has nothing to rescue", () => {
    expect(rescueChunks("Coding/a.md", "  \n ")).toEqual([]);
  });
});

describe("notice", () => {
  test("plain words, no codes", () => {
    expect(noteTitle("Coding/a.md")).toBe("a");
    expect(realmLeaveNotice({ kind: "rescued", path: "Coding/a.md" })).toBe("Saved your unsaved text from a to the Inbox.");
    expect(realmLeaveNotice({ kind: "kept", path: "Coding/a.md" })).toContain("stays");
    expect(realmLeaveNotice({ kind: "clean" })).toBe("");
    expect(realmLeaveNotice({ kind: "flushed", path: "Coding/a.md" })).toBe("");
  });

  test("rescue ids are distinguishable from Quick-capture ids", () => {
    expect(RESCUE_ID_PREFIX.length).toBeGreaterThan(0);
  });
});
