import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { copyEntry, moveEntry, renameEntry } from "../src/relocate.js";

/**
 * Moving and copying touch the user's own notes, so the cases that matter here
 * are the ones where getting it wrong loses work: escaping the vault, moving a
 * folder into itself, overwriting a note that is already there, and duplicating
 * the identity two notes must not share.
 */

let vault: string;

async function write(relative: string, contents: string): Promise<void> {
  const target = path.join(vault, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

const exists = (relative: string) =>
  stat(path.join(vault, relative)).then(
    () => true,
    () => false,
  );

const read = (relative: string) => readFile(path.join(vault, relative), "utf8");

beforeEach(async () => {
  vault = await mkdtemp(path.join(tmpdir(), "ascend-relocate-"));
  await write(
    "Coding/Tasks.md",
    "---\nid: aaa\ncreated: 2026-01-01T00:00:00.000Z\n---\n\n- [ ] One\n",
  );
  await write(
    "Coding/Projects/alpha/index.md",
    "---\nid: bbb\ncreated: 2026-01-01T00:00:00.000Z\n---\n\n# Alpha\n",
  );
  await write(
    "Coding/Projects/alpha/notes.md",
    "---\nid: ccc\ncreated: 2026-01-01T00:00:00.000Z\n---\n\nNotes\n",
  );
  await mkdir(path.join(vault, "Writing"), { recursive: true });
});

afterEach(async () => {
  await rm(vault, { recursive: true, force: true });
});

describe("moving", () => {
  it("moves a note into another folder", async () => {
    const result = await moveEntry(vault, "Coding/Tasks.md", "Writing");

    expect(result.to).toBe("Writing/Tasks.md");
    expect(await exists("Coding/Tasks.md")).toBe(false);
    expect(await read("Writing/Tasks.md")).toContain("- [ ] One");
  });

  it("moves a whole folder", async () => {
    await moveEntry(vault, "Coding/Projects/alpha", "Writing");

    expect(await exists("Coding/Projects/alpha")).toBe(false);
    expect(await read("Writing/alpha/notes.md")).toContain("Notes");
  });

  it("never overwrites a note already at the destination", async () => {
    await write("Writing/Tasks.md", "Do not lose me");

    const result = await moveEntry(vault, "Coding/Tasks.md", "Writing");

    expect(result.to).toBe("Writing/Tasks 2.md");
    expect(await read("Writing/Tasks.md")).toBe("Do not lose me");
  });

  it("refuses to move a folder inside itself", async () => {
    await expect(moveEntry(vault, "Coding/Projects", "Coding/Projects/alpha")).rejects.toThrow(
      /inside itself/,
    );
    expect(await exists("Coding/Projects/alpha/index.md")).toBe(true);
  });

  it("refuses to leave the vault", async () => {
    await expect(moveEntry(vault, "Coding/Tasks.md", "../elsewhere")).rejects.toThrow(
      /outside the vault/,
    );
  });

  it("refuses to move a Realm or its configuration", async () => {
    await expect(moveEntry(vault, "Coding", "Writing")).rejects.toThrow(/Realm/);
    await write("Coding/.realm.md", "---\nrealm: Coding\n---\n");
    await expect(moveEntry(vault, "Coding/.realm.md", "Writing")).rejects.toThrow(/not allowed/);
  });

  it("reports a source that is gone rather than creating one", async () => {
    await expect(moveEntry(vault, "Coding/Missing.md", "Writing")).rejects.toThrow(
      /no longer exists/,
    );
  });
});

describe("copying", () => {
  it("leaves the original where it was", async () => {
    const result = await copyEntry(vault, "Coding/Tasks.md", "Writing");

    expect(result.to).toBe("Writing/Tasks.md");
    expect(await exists("Coding/Tasks.md")).toBe(true);
    expect(await read("Writing/Tasks.md")).toContain("- [ ] One");
  });

  it("gives the copy its own identity", async () => {
    await copyEntry(vault, "Coding/Tasks.md", "Writing");

    const original = await read("Coding/Tasks.md");
    const copy = await read("Writing/Tasks.md");
    expect(original).toContain("id: aaa");
    // Two notes answering to one id is the ambiguity the id exists to prevent.
    expect(copy).not.toContain("id: aaa");
    expect(copy).toMatch(/^id: [0-9a-f-]{36}$/m);
    expect(copy).toContain("- [ ] One");
  });

  it("re-identifies every note in a copied folder", async () => {
    await copyEntry(vault, "Coding/Projects/alpha", "Writing");

    const index = await read("Writing/alpha/index.md");
    const notes = await read("Writing/alpha/notes.md");
    expect(index).not.toContain("id: bbb");
    expect(notes).not.toContain("id: ccc");
    expect(await read("Coding/Projects/alpha/index.md")).toContain("id: bbb");
  });

  it("copies alongside rather than over an existing name", async () => {
    await write("Writing/Tasks.md", "Do not lose me");

    const result = await copyEntry(vault, "Coding/Tasks.md", "Writing");

    expect(result.to).toBe("Writing/Tasks 2.md");
    expect(await read("Writing/Tasks.md")).toBe("Do not lose me");
  });
});

/**
 * ADR-0030: a rename or move rewrites the wiki links that pointed at what
 * moved. These once rewrote nothing, because old targets were resolved
 * against the vault as it stood after the move, where the old path is gone.
 */
describe("rewriting inbound links", () => {
  it("renaming a note rewrites bare and path links, keeping each one's form", async () => {
    await write("Coding/B.md", "b\n");
    await write("Coding/A.md", "[[B]] and [[Coding/B#Plan|the plan]] and ![[B]]\n");

    const result = await renameEntry(vault, "Coding/B.md", "C");

    expect(await read("Coding/A.md")).toBe(
      "[[C]] and [[Coding/C#Plan|the plan]] and ![[C]]\n",
    );
    expect(result.rewritten).toEqual([{ path: "Coding/A.md", count: 3 }]);
  });

  it("renaming a folder rewrites path links to every note beneath it", async () => {
    await write("Coding/Notes/alpha.md", "a\n");
    await write("Coding/Notes/deep/beta.md", "b\n");
    await write("Core/Index.md", "[[Coding/Notes/alpha]] [[Coding/Notes/deep/beta]] [[alpha]]\n");

    await renameEntry(vault, "Coding/Notes", "Ideas");

    expect(await exists("Coding/Ideas/deep/beta.md")).toBe(true);
    // The bare link still resolves to the same note, so it is left alone.
    expect(await read("Core/Index.md")).toBe(
      "[[Coding/Ideas/alpha]] [[Coding/Ideas/deep/beta]] [[alpha]]\n",
    );
  });

  it("moving a note rewrites links, and leaves links to other notes alone", async () => {
    await write("Coding/B.md", "b\n");
    await write("Coding/Other.md", "o\n");
    await mkdir(path.join(vault, "Writing"), { recursive: true });
    await write("Coding/A.md", "[[Coding/B]] [[Other]]\r\n");

    await moveEntry(vault, "Coding/B.md", "Writing");

    // Line endings survive the rewrite.
    expect(await read("Coding/A.md")).toBe("[[Writing/B]] [[Other]]\r\n");
  });

  it("refuses a name that is already taken in the same folder", async () => {
    await write("Coding/B.md", "b\n");
    await write("Coding/C.md", "c\n");
    await expect(renameEntry(vault, "Coding/B.md", "C")).rejects.toThrow("already exists");
    expect(await read("Coding/C.md")).toBe("c\n");
  });
});

describe("following widget sources (ADR-0035)", () => {
  const layout = (source: string, eol = "\n") =>
    [
      "---",
      "realm: Studying",
      "widgets:",
      "  - id: flashcards",
      "    span: half",
      "  - id: flashcards",
      "    key: anatomy",
      `    source: ${source} # the course`,
      "---",
      "",
      "# Studying",
      "",
    ].join(eol);

  beforeEach(async () => {
    await write("Studying/Anatomy/Arm.md", "# Arm\n");
    await write("Studying/Lecture.md", "# Lecture\n");
  });

  it("renaming a folder rewrites the source that named it, and nothing else", async () => {
    await write("Studying/.realm.md", layout("Studying/Anatomy/", "\r\n"));

    const result = await renameEntry(vault, "Studying/Anatomy", "Anatomy I");

    expect(await read("Studying/.realm.md")).toBe(layout("Studying/Anatomy I/", "\r\n"));
    expect(result.rewritten).toContainEqual({ path: "Studying/.realm.md", count: 1 });
  });

  it("follows a folder written without its slash, a note, and a move", async () => {
    await write("Studying/.realm.md", layout("Studying/Anatomy"));
    await renameEntry(vault, "Studying/Anatomy", "Limbs");
    expect(await read("Studying/.realm.md")).toBe(layout("Studying/Limbs"));

    await write("Studying/.realm.md", layout("Studying/Lecture.md"));
    await mkdir(path.join(vault, "Studying", "Term 1"), { recursive: true });
    await moveEntry(vault, "Studying/Lecture.md", "Studying/Term 1");
    expect(await read("Studying/.realm.md")).toBe(layout("Studying/Term 1/Lecture.md"));
  });

  it("leaves a source alone when what moved only shares its prefix", async () => {
    await write("Studying/Anatomy II/Leg.md", "# Leg\n");
    await write("Studying/.realm.md", layout("Studying/Anatomy II/"));
    await renameEntry(vault, "Studying/Anatomy", "Limbs");
    expect(await read("Studying/.realm.md")).toBe(layout("Studying/Anatomy II/"));
  });

  it("a failed write reverts the whole rename: links, sources and the folder itself", async () => {
    await write("Studying/Index.md", "[[Studying/Anatomy/Arm]]\n");
    await write("Studying/.realm.md", layout("Studying/Anatomy/"));
    const vaultModule = await import("../src/vault.js");
    const original = vaultModule.writeFileAtomic;
    let writes = 0;
    const spy = spyOn(vaultModule, "writeFileAtomic").mockImplementation(async (file, content) => {
      // The first rewrite lands and the second fails, as a full disk or a
      // locked file would, so there is already something to undo.
      writes += 1;
      if (writes === 2) throw new Error("disk full");
      return original(file, content);
    });
    try {
      await expect(renameEntry(vault, "Studying/Anatomy", "Limbs")).rejects.toThrow("disk full");
    } finally {
      spy.mockRestore();
    }

    expect(await exists("Studying/Anatomy/Arm.md")).toBe(true);
    expect(await exists("Studying/Limbs")).toBe(false);
    expect(await read("Studying/Index.md")).toBe("[[Studying/Anatomy/Arm]]\n");
    expect(await read("Studying/.realm.md")).toBe(layout("Studying/Anatomy/"));
  });

  it("does not move the entry back over something recreated at its old path, and says so", async () => {
    await write("Studying/Index.md", "[[Studying/Anatomy/Arm]]\n");
    await write("Studying/.realm.md", layout("Studying/Anatomy/"));
    const vaultModule = await import("../src/vault.js");
    const spy = spyOn(vaultModule, "writeFileAtomic").mockImplementation(async () => {
      // While the rewrite runs, something else creates the old folder again.
      await write("Studying/Anatomy/New.md", "# New\n");
      throw new Error("disk full");
    });
    let caught: unknown;
    try {
      await renameEntry(vault, "Studying/Anatomy", "Limbs").catch((error: unknown) => {
        caught = error;
      });
    } finally {
      spy.mockRestore();
    }

    expect((caught as Error).message).toMatch(/disk full/);
    expect((caught as Error).message).toMatch(/Studying\/Limbs/);
    expect(await read("Studying/Anatomy/New.md")).toBe("# New\n");
    expect(await exists("Studying/Limbs/Arm.md")).toBe(true);
  });

  it("leaves a source alone when what it named moves out of the Realm", async () => {
    await write("Studying/.realm.md", layout("Studying/Anatomy/"));
    await moveEntry(vault, "Studying/Anatomy", "Writing");
    expect(await exists("Writing/Anatomy/Arm.md")).toBe(true);
    expect(await read("Studying/.realm.md")).toBe(layout("Studying/Anatomy/"));
  });

  it("follows a source past a comment at column zero inside the widgets block", async () => {
    const config = [
      "---",
      "widgets:",
      "  - id: notes",
      "# the course deck",
      "  - id: flashcards",
      "    source: Studying/Anatomy/",
      "realm: Studying",
      "---",
      "",
    ];
    await write("Studying/.realm.md", config.join("\n"));
    await renameEntry(vault, "Studying/Anatomy", "Limbs");
    expect(await read("Studying/.realm.md")).toBe(
      config.join("\n").replace("source: Studying/Anatomy/", "source: Studying/Limbs/"),
    );
  });

  it("rewrites only the entry's own source, not one nested in another option", async () => {
    const config = [
      "---",
      "widgets:",
      "  - id: chart",
      "    query:",
      "      source: Studying/Anatomy/",
      "  - id: flashcards",
      "    source: Studying/Anatomy/",
      "---",
      "",
    ];
    await write("Studying/.realm.md", config.join("\n"));
    await renameEntry(vault, "Studying/Anatomy", "Limbs");
    expect(await read("Studying/.realm.md")).toBe(
      [...config.slice(0, 6), "    source: Studying/Limbs/", ...config.slice(7)].join("\n"),
    );
  });
});
