import { describe, expect, test } from "bun:test";
import { createPanelBridge } from "../src/panel-bridge";
import { createAutosave, FilesError, type OpenNote, type SaveStatus } from "../src/panel-files";

// Issue #130: conflict banner, live refresh and the offline buffer. The Service
// side (`note_conflict` on a stale baseVersion) is in service/tests/panel-notes.test.ts.

/** A fake vault file: one text and one version, saved with the same check the Service makes. */
function setup() {
  const disk = { content: "hello", version: "v0" };
  const saves: Array<{ content: string; base: string }> = [];
  const statuses: SaveStatus[] = [];
  const timers = new Map<number, () => void>();
  let next = 0;
  let version = 0;
  const autosave = createAutosave({
    save: async (path, content, base) => {
      saves.push({ content, base });
      if (base !== disk.version) throw new FilesError("changed", "note_conflict");
      version += 1;
      disk.content = content;
      disk.version = `s${version}`;
      return { path, content, version: disk.version };
    },
    read: async (path) => ({ path, content: disk.content, version: disk.version }),
    onStatus: (status) => void statuses.push(status),
    setTimer: (callback) => {
      next += 1;
      timers.set(next, callback);
      return next;
    },
    clearTimer: (handle) => void timers.delete(handle as number),
  });
  const fire = () => {
    for (const [handle, callback] of [...timers]) {
      timers.delete(handle);
      callback();
    }
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const note: OpenNote = { path: "Coding/a.md", content: "hello", version: "v0" };
  return { autosave, disk, saves, statuses, timers, fire, settle, note };
}

describe("conflict", () => {
  test("a refused save stops autosave, shows conflict and keeps the typed text", async () => {
    const { autosave, disk, saves, statuses, timers, fire, settle, note } = setup();
    autosave.open(note);
    disk.content = "from app";
    disk.version = "v9";
    autosave.edit("mine");
    fire();
    await settle();
    expect(statuses.at(-1)).toBe("conflict");
    expect(autosave.inConflict()).toBe(true);
    expect(autosave.hasUnsaved()).toBe(true);
    // More typing is held: no timer, no second save.
    autosave.edit("mine more");
    expect(timers.size).toBe(0);
    expect(statuses.at(-1)).toBe("conflict");
    expect(saves).toHaveLength(1);
    expect(disk.content).toBe("from app");
  });

  test("Reload takes the file's text and version, and saving resumes against that version", async () => {
    const { autosave, disk, saves, statuses, fire, settle, note } = setup();
    autosave.open(note);
    disk.content = "from app";
    disk.version = "v9";
    autosave.edit("mine");
    fire();
    await settle();
    const fresh = await autosave.reload();
    expect(fresh).toEqual({ path: "Coding/a.md", content: "from app", version: "v9" });
    expect(autosave.hasUnsaved()).toBe(false);
    expect(statuses.at(-1)).toBe("saved");
    autosave.edit("from app + more");
    fire();
    await settle();
    expect(saves.at(-1)).toEqual({ content: "from app + more", base: "v9" });
  });

  test("Keep mine re-reads the version and saves the typed text over the file with it", async () => {
    const { autosave, disk, saves, statuses, fire, settle, note } = setup();
    autosave.open(note);
    disk.content = "from app";
    disk.version = "v9";
    autosave.edit("mine");
    fire();
    await settle();
    await autosave.keepMine();
    expect(saves.at(-1)).toEqual({ content: "mine", base: "v9" });
    expect(disk.content).toBe("mine");
    expect(autosave.inConflict()).toBe(false);
    expect(statuses.at(-1)).toBe("saved");
  });

  test("Keep mine still goes through the version check: a file changed again is a conflict again", async () => {
    const { autosave, disk, statuses, fire, settle, note } = setup();
    autosave.open(note);
    disk.version = "v9";
    autosave.edit("mine");
    fire();
    await settle();
    // The file moves again between the re-read and the save.
    const read = disk.version;
    const racing = autosave.keepMine();
    disk.version = "v10";
    await racing;
    expect(read).toBe("v9");
    expect(statuses.at(-1)).toBe("conflict");
    expect(disk.content).not.toBe("mine");
    expect(autosave.hasUnsaved()).toBe(true);
  });

  test("a refused or pending save keeps the note from being replaced", async () => {
    const { autosave, disk, fire, settle, note } = setup();
    autosave.open(note);
    disk.version = "v9";
    autosave.edit("mine");
    fire();
    await settle();
    // The panel asks this before it opens another note.
    await autosave.flush();
    expect(autosave.hasUnsaved()).toBe(true);
  });

  test("a failed save that is not a conflict also keeps the text", async () => {
    const { autosave, statuses, note } = setup();
    const broken = createAutosave({
      save: async () => {
        throw new FilesError("That did not work.", "error");
      },
      read: async (path) => ({ path, content: "x", version: "v" }),
      onStatus: (status) => void statuses.push(status),
      setTimer: () => 1,
      clearTimer: () => undefined,
    });
    broken.open(note);
    broken.edit("typed");
    await broken.flush();
    expect(broken.hasUnsaved()).toBe(true);
    expect(autosave.hasUnsaved()).toBe(false);
  });
});

describe("live refresh", () => {
  test("a clean note takes the new text and version quietly", async () => {
    const { autosave, disk, statuses, settle, note } = setup();
    autosave.open(note);
    disk.content = "from app";
    disk.version = "v1";
    const before = statuses.length;
    const fresh = await autosave.refresh();
    await settle();
    expect(fresh).toEqual({ path: "Coding/a.md", content: "from app", version: "v1" });
    expect(statuses).toHaveLength(before);
  });

  test("nothing changed means nothing to show", async () => {
    const { autosave, note } = setup();
    autosave.open(note);
    expect(await autosave.refresh()).toBeUndefined();
  });

  test("a dirty edit is never clobbered", async () => {
    const { autosave, disk, saves, note } = setup();
    autosave.open(note);
    autosave.edit("typed");
    disk.content = "from app";
    disk.version = "v1";
    expect(await autosave.refresh()).toBeUndefined();
    expect(autosave.hasUnsaved()).toBe(true);
    expect(saves).toHaveLength(0);
  });

  test("typing during the read drops the read", async () => {
    const { autosave, disk, note } = setup();
    autosave.open(note);
    disk.content = "from app";
    disk.version = "v1";
    const pending = autosave.refresh();
    autosave.edit("typed meanwhile");
    expect(await pending).toBeUndefined();
    expect(autosave.hasUnsaved()).toBe(true);
  });

  test("a refresh after the refresh saves against the new version", async () => {
    const { autosave, disk, saves, fire, settle, note } = setup();
    autosave.open(note);
    disk.content = "from app";
    disk.version = "v1";
    await autosave.refresh();
    autosave.edit("from app!");
    fire();
    await settle();
    expect(saves.at(-1)).toEqual({ content: "from app!", base: "v1" });
  });

  test("no refresh while offline or in conflict", async () => {
    const { autosave, disk, fire, settle, note } = setup();
    autosave.open(note);
    disk.content = "from app";
    disk.version = "v1";
    await autosave.setOnline(false);
    expect(await autosave.refresh()).toBeUndefined();
    await autosave.setOnline(true);
    autosave.edit("mine");
    fire();
    await settle();
    expect(autosave.inConflict()).toBe(true);
    expect(await autosave.refresh()).toBeUndefined();
  });
});

describe("offline buffer", () => {
  test("typing offline is held, shows offline, schedules nothing, and flushes on return", async () => {
    const { autosave, disk, saves, statuses, timers, note } = setup();
    autosave.open(note);
    await autosave.setOnline(false);
    autosave.edit("typed offline");
    expect(statuses.at(-1)).toBe("offline");
    expect(timers.size).toBe(0);
    expect(saves).toHaveLength(0);
    expect(autosave.hasUnsaved()).toBe(true);
    await autosave.setOnline(true);
    expect(saves).toEqual([{ content: "typed offline", base: "v0" }]);
    expect(disk.content).toBe("typed offline");
    expect(autosave.hasUnsaved()).toBe(false);
    expect(statuses.at(-1)).toBe("saved");
  });

  test("a flush that finds the file changed shows the conflict banner state", async () => {
    const { autosave, disk, statuses, note } = setup();
    autosave.open(note);
    await autosave.setOnline(false);
    autosave.edit("typed offline");
    disk.content = "from app";
    disk.version = "v9";
    await autosave.setOnline(true);
    expect(statuses.at(-1)).toBe("conflict");
    expect(disk.content).toBe("from app");
    expect(autosave.inConflict()).toBe(true);
  });

  test("a save that dies with the socket is held, then flushed", async () => {
    const statuses: SaveStatus[] = [];
    let dead = true;
    const saves: string[] = [];
    const autosave = createAutosave({
      save: async (path, content) => {
        saves.push(content);
        if (dead) throw new FilesError("Ascend is not reachable.", "closed");
        return { path, content, version: "v1" };
      },
      read: async (path) => ({ path, content: "", version: "v0" }),
      onStatus: (status) => void statuses.push(status),
      setTimer: () => 1,
      clearTimer: () => undefined,
    });
    autosave.open({ path: "a.md", content: "", version: "v0" });
    autosave.edit("typed");
    await autosave.flush();
    expect(statuses.at(-1)).toBe("offline");
    dead = false;
    await autosave.setOnline(false);
    await autosave.setOnline(true);
    expect(saves).toEqual(["typed", "typed"]);
    expect(autosave.hasUnsaved()).toBe(false);
  });

  test("going offline with nothing typed shows nothing", async () => {
    const { autosave, statuses, note } = setup();
    autosave.open(note);
    await autosave.setOnline(false);
    expect(statuses.at(-1)).toBe("saved");
    await autosave.setOnline(true);
    expect(autosave.hasUnsaved()).toBe(false);
  });
});

describe("bridge", () => {
  test("index.changed tells every panel the open note may have changed", () => {
    const sent: unknown[] = [];
    const bridge = createPanelBridge({
      request: async () => ({}),
      capture: async () => "saved",
      loadQueue: async () => [],
      openApp: async () => undefined,
    });
    bridge.attach({ postMessage: (message) => void sent.push(message) });
    bridge.receiveEvent("index.changed", {});
    expect(sent).toContainEqual({ type: "files-changed" });
  });
});
