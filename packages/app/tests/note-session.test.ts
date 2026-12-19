/**
 * The open note's owner (issue #42). A fake disk stands in for the Service:
 * it versions each file by its text and refuses a stale save with the same
 * 409 the Service sends, so these tests exercise the real reconcile rules.
 */
import { describe, expect, test } from "bun:test";
import type { Note } from "@ascend/shared";
import { ApiError, type ErrorReport } from "../src/api";
import { createNoteSession, mergeText, type NoteSessionClient } from "../src/notes/noteSession";

const DAILY = "Core/Daily/2026-12-18.md";

/** A promise and the means to settle it, for holding a request open. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fakeDisk(files: Record<string, string>) {
  const disk = new Map(Object.entries(files));
  const saves: Array<{ path: string; content: string; keepalive: boolean }> = [];
  const toNote = (path: string): Note => {
    const content = disk.get(path) ?? "";
    return { path, id: undefined, title: path, content, realm: "Core", updated_at: "", version: `v:${content}` };
  };
  /** Set to make the next save fail, as a Service that is down would. */
  let failNext: unknown = null;
  /** Set to hold every read open until the test lets it go. */
  let gate: ((path: string) => Promise<void>) | null = null;
  const client: NoteSessionClient = {
    read: async (path) => {
      if (gate) await gate(path);
      if (!disk.has(path)) throw new ApiError(404, `${path} not found`);
      return toNote(path);
    },
    save: async (path, content, baseVersion, options) => {
      if (failNext) {
        const error = failNext;
        failNext = null;
        throw error;
      }
      if (baseVersion !== undefined && toNote(path).version !== baseVersion) {
        throw new ApiError(409, "changed", { current: toNote(path) });
      }
      disk.set(path, content);
      saves.push({ path, content, keepalive: options.keepalive });
      return toNote(path);
    },
  };
  return {
    disk,
    saves,
    client,
    failSave: (error: unknown) => {
      failNext = error;
    },
    gateReads: (next: ((path: string) => Promise<void>) | null) => {
      gate = next;
    },
  };
}

function setup(files: Record<string, string>) {
  const fake = fakeDisk(files);
  const errors: ErrorReport[] = [];
  const session = createNoteSession({ client: fake.client, onError: (report) => errors.push(report) });
  return { ...fake, errors, session };
}

describe("a write that touches the open note", () => {
  test("a Task Pool commit while the Daily is open is read back, and the next keystroke keeps it", async () => {
    const { session, disk, saves } = setup({ [DAILY]: "# Today\n\n## Plan\n" });
    await session.open(DAILY);

    // The commit rewrites the Daily on the Service; the app then refreshes.
    disk.set(DAILY, "# Today\n\n## Plan\n- [ ] Ship it ^c1\n");
    await session.refresh();
    expect(session.snapshot().draft).toBe("# Today\n\n## Plan\n- [ ] Ship it ^c1\n");
    expect(session.snapshot().saveState).toBe("saved");

    session.edit("# Today, busy\n\n## Plan\n- [ ] Ship it ^c1\n");
    expect(await session.flush()).toBe(true);
    expect(disk.get(DAILY)).toBe("# Today, busy\n\n## Plan\n- [ ] Ship it ^c1\n");
    expect(saves).toHaveLength(1);
  });

  test("typing during the write is merged with it, not saved over it", async () => {
    const { session, disk } = setup({ [DAILY]: "# Today\n\nNotes\n\n## Plan\n" });
    await session.open(DAILY);
    session.edit("# Today\n\nNotes, typed meanwhile\n\n## Plan\n");

    // A write the app did not make: the Service stamping a block id (#83).
    disk.set(DAILY, "# Today\n\nNotes\n\n## Plan\n- [ ] Card ^b1\n");
    await session.refresh();

    const after = session.snapshot();
    expect(after.conflict).toBeNull();
    expect(after.draft).toBe("# Today\n\nNotes, typed meanwhile\n\n## Plan\n- [ ] Card ^b1\n");
    expect(after.saveState).toBe("unsaved");
    expect(await session.flush()).toBe(true);
    expect(disk.get(DAILY)).toBe("# Today\n\nNotes, typed meanwhile\n\n## Plan\n- [ ] Card ^b1\n");
  });

  test("a write that answers with the note saves the draft first and keeps typing done meanwhile", async () => {
    const { session, disk } = setup({ "Core/a.md": "Body\n" });
    await session.open("Core/a.md");
    session.edit("Body, typed\n");

    const path = "Core/a.md";
    const ok = await session.write(path, async (baseVersion) => {
      // The draft reached disk before the write was asked for, at this version.
      expect(disk.get(path)).toBe("Body, typed\n");
      expect(baseVersion).toBe("v:Body, typed\n");
      session.edit("Body, typed\nmore\n");
      disk.set(path, "---\ntags:\n  - a\n---\nBody, typed\n");
      return { path, id: undefined, title: path, content: disk.get(path) ?? "", realm: "Core", updated_at: "", version: `v:${disk.get(path)}` };
    });

    expect(ok).toBe(true);
    expect(session.snapshot().draft).toBe("---\ntags:\n  - a\n---\nBody, typed\nmore\n");
  });

  test("a write meant for a note no longer open does nothing", async () => {
    const { session } = setup({ "Core/a.md": "a\n", "Core/b.md": "b\n" });
    await session.open("Core/a.md");
    await session.open("Core/b.md");
    let ran = false;
    expect(
      await session.write("Core/a.md", async () => {
        ran = true;
        throw new Error("must not run");
      }),
    ).toBe(false);
    expect(ran).toBe(false);
  });

  test("re-opening the open note re-reads it without saving first", async () => {
    const { session, disk, saves } = setup({ "Core/a.md": "top\n\nbottom\n" });
    await session.open("Core/a.md");
    session.edit("top, mine\n\nbottom\n");
    disk.set("Core/a.md", "top\n\nbottom, theirs\n");

    expect(await session.open("Core/a.md")).toBe(true);
    expect(saves).toEqual([]);
    expect(session.snapshot().draft).toBe("top, mine\n\nbottom, theirs\n");
  });
});

describe("a Card's first review stamping the open note (issue #83)", () => {
  const NOTE = "Studying/Anatomy.md";

  test("a clean editor reloads with the block id", async () => {
    const { session, disk, saves } = setup({ [NOTE]: "# Anatomy\nheart ::: pump\n" });
    await session.open(NOTE);
    // The Service appends `^blockid` to the Card's line, then announces the
    // write through `index.changed`, which refreshes the open note.
    disk.set(NOTE, "# Anatomy\nheart ::: pump ^a1b2c3\n");

    await session.refresh();
    expect(session.snapshot().draft).toBe("# Anatomy\nheart ::: pump ^a1b2c3\n");
    expect(session.snapshot().dirty).toBe(false);
    expect(saves).toEqual([]);
  });

  test("typing elsewhere in the note keeps both the typing and the stamp", async () => {
    const { session, disk } = setup({ [NOTE]: "# Anatomy\nheart ::: pump\n\nNotes:\n" });
    await session.open(NOTE);
    session.edit("# Anatomy\nheart ::: pump\n\nNotes: the heart has four chambers\n");
    disk.set(NOTE, "# Anatomy\nheart ::: pump ^a1b2c3\n\nNotes:\n");

    await session.refresh();
    expect(await session.flush()).toBe(true);
    expect(disk.get(NOTE)).toBe("# Anatomy\nheart ::: pump ^a1b2c3\n\nNotes: the heart has four chambers\n");
  });
});

describe("an external edit to the open note", () => {
  test("a clean editor reloads", async () => {
    const { session, disk } = setup({ "Core/a.md": "one\n" });
    await session.open("Core/a.md");
    disk.set("Core/a.md", "one, edited in Obsidian\n");

    await session.refresh();
    expect(session.snapshot().draft).toBe("one, edited in Obsidian\n");
    expect(session.snapshot().dirty).toBe(false);
  });

  test("a dirty editor that typed in the same place enters a conflict and never saves over the file", async () => {
    const { session, disk, saves, errors } = setup({ "Core/a.md": "one\n" });
    await session.open("Core/a.md");
    session.edit("one, mine\n");
    disk.set("Core/a.md", "one, theirs\n");

    await session.refresh();
    const after = session.snapshot();
    expect(after.saveState).toBe("conflict");
    expect(after.draft).toBe("one, mine\n");
    expect(after.conflict?.content).toBe("one, theirs\n");

    // Neither a save nor a navigation goes through, and the typing stays.
    expect(await session.flush()).toBe(false);
    expect(await session.open("Core/b.md")).toBe(false);
    expect(await session.close()).toBe(false);
    expect(disk.get("Core/a.md")).toBe("one, theirs\n");
    expect(saves).toEqual([]);
    expect(session.snapshot().draft).toBe("one, mine\n");
    expect(errors.length).toBeGreaterThan(0);
  });

  test("a save that meets a newer file reconciles instead of reporting a bare 409", async () => {
    const { session, disk, errors } = setup({ "Core/a.md": "top\n\nbottom\n" });
    await session.open("Core/a.md");
    session.edit("top, mine\n\nbottom\n");
    // Changed on disk, and no refresh has seen it yet.
    disk.set("Core/a.md", "top\n\nbottom, theirs\n");

    expect(await session.flush()).toBe(true);
    expect(disk.get("Core/a.md")).toBe("top, mine\n\nbottom, theirs\n");
    expect(errors).toEqual([]);
  });

  test("a conflict settles either way the user picks", async () => {
    const { session, disk } = setup({ "Core/a.md": "one\n" });
    await session.open("Core/a.md");
    session.edit("mine\n");
    disk.set("Core/a.md", "theirs\n");
    await session.refresh();

    expect(await session.resolve("mine")).toBe(true);
    expect(disk.get("Core/a.md")).toBe("mine\n");
    expect(session.snapshot().saveState).toBe("saved");

    session.edit("mine again\n");
    disk.set("Core/a.md", "theirs again\n");
    await session.refresh();
    expect(await session.resolve("theirs")).toBe(true);
    expect(session.snapshot().draft).toBe("theirs again\n");
    expect(session.snapshot().dirty).toBe(false);
  });
});

describe("a failed save", () => {
  test("blocks opening another note and keeps the draft", async () => {
    const { session, disk, errors, failSave } = setup({ "Core/a.md": "a\n", "Core/b.md": "b\n" });
    await session.open("Core/a.md");
    session.edit("a, typed\n");
    failSave(new TypeError("Failed to fetch"));

    expect(await session.open("Core/b.md")).toBe(false);
    const after = session.snapshot();
    expect(after.path).toBe("Core/a.md");
    expect(after.draft).toBe("a, typed\n");
    expect(after.saveState).toBe("unsaved");
    expect(errors).toHaveLength(1);
    expect(disk.get("Core/a.md")).toBe("a\n");

    // Once the Service answers again, the same draft goes out.
    expect(await session.open("Core/b.md")).toBe(true);
    expect(disk.get("Core/a.md")).toBe("a, typed\n");
  });

  test("blocks closing the note", async () => {
    const { session, failSave } = setup({ "Core/a.md": "a\n" });
    await session.open("Core/a.md");
    session.edit("a, typed\n");
    failSave(new ApiError(500, "disk full"));

    expect(await session.close()).toBe(false);
    expect(session.snapshot().path).toBe("Core/a.md");
    expect(session.snapshot().draft).toBe("a, typed\n");
  });
});

describe("ordering", () => {
  test("saves never cross notes: typing in A is never written to B", async () => {
    const { session, disk } = setup({ "Core/a.md": "a\n", "Core/b.md": "b\n" });
    await session.open("Core/a.md");
    session.edit("a, typed\n");
    // The autosave and the switch race; the queue puts them in order.
    const flushing = session.flush();
    const opening = session.open("Core/b.md");
    await Promise.all([flushing, opening]);
    session.edit("b, typed\n");
    await session.flush();

    expect(disk.get("Core/a.md")).toBe("a, typed\n");
    expect(disk.get("Core/b.md")).toBe("b, typed\n");
  });

  test("of two quick opens only the later lands, whatever order the reads come back in", async () => {
    const { session, gateReads } = setup({ "Core/a.md": "a\n", "Core/b.md": "b\n", "Coding/c.md": "c\n" });
    await session.open("Core/a.md");
    const slow = deferred<void>();
    gateReads((path) => (path === "Core/b.md" ? slow.promise : Promise.resolve()));

    const first = session.open("Core/b.md");
    const second = session.open("Coding/c.md");
    slow.resolve();
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(session.snapshot().path).toBe("Coding/c.md");
  });

  test("a save sent as the page hides asks for keepalive", async () => {
    const { session, saves } = setup({ "Core/a.md": "a\n" });
    await session.open("Core/a.md");
    session.edit("a, typed\n");
    await session.flush({ keepalive: true });
    expect(saves[0]?.keepalive).toBe(true);
  });
});

describe("mergeText", () => {
  test("takes either side alone", () => {
    expect(mergeText("a", "a", "b")).toBe("b");
    expect(mergeText("a", "b", "a")).toBe("b");
    expect(mergeText("a", "b", "b")).toBe("b");
  });

  test("merges edits in different places, in either order", () => {
    expect(mergeText("one\ntwo\nthree\n", "one!\ntwo\nthree\n", "one\ntwo\nthree ^id\n")).toBe(
      "one!\ntwo\nthree ^id\n",
    );
    expect(mergeText("one\ntwo\nthree\n", "one\ntwo\nthree, mine\n", "zero\none\ntwo\nthree\n")).toBe(
      "zero\none\ntwo\nthree, mine\n",
    );
  });

  test("keeps the body typed since a tag write and takes the frontmatter it wrote", () => {
    expect(mergeText("Body\n", "Body\ntyped meanwhile\n", "---\ntags:\n  - a\n---\nBody\n")).toBe(
      "---\ntags:\n  - a\n---\nBody\ntyped meanwhile\n",
    );
    expect(mergeText("---\ntags: [a]\n---\nBody\n", "---\ntags: [a]\n---\nBody, edited\n", "Body\n")).toBe(
      "Body, edited\n",
    );
  });

  test("refuses edits that overlap or meet", () => {
    expect(mergeText("one\n", "one, mine\n", "one, theirs\n")).toBeNull();
    expect(mergeText("ab", "aXb", "aYb")).toBeNull();
  });
});
