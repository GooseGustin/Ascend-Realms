import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { FileExplorer, SidebarEdge } from "../src/explorer/FileExplorer";
import { withFolder, type FolderChoices } from "../src/explorer/folderState";
import { NewItemDialog, newItemPath } from "../src/explorer/NewItemDialog";

afterEach(cleanup);

const FILES = ["Coding/Notes/alpha.md", "Coding/Notes/beta.md", "Coding/readme.md"];

/**
 * The explorer as App.tsx holds it: the folder choices live in state above it,
 * so a toggle repaints. `onToggle` lets a test see each choice made.
 */
function Harness({
  selected,
  openNotes,
  initial,
  onToggle,
  ...handlers
}: {
  selected: string | null;
  openNotes: readonly (string | null)[];
  initial: FolderChoices;
  onToggle: (folder: string, open: boolean) => void;
  onSelect: (path: string) => void;
  onNewNote: (folder: string) => void;
  onNewFolder: (folder: string) => void;
  onRelocate: () => void;
  onDelete: (source: string) => void;
  onCollapse: () => void;
  onRename: (source: string) => void;
}) {
  const [folders, setFolders] = useState(initial);
  return (
    <FileExplorer
      realm="Coding"
      files={FILES}
      selected={selected}
      loading={false}
      folders={folders}
      openNotes={openNotes}
      onToggleFolder={(folder, open) => {
        onToggle(folder, open);
        setFolders((current) => withFolder(current, folder, open));
      }}
      {...handlers}
    />
  );
}

/** The explorer with every callback a mock, so a test can see what it asked for. */
function renderExplorer(
  selected: string | null = null,
  options: { openNotes?: readonly (string | null)[]; folders?: FolderChoices } = {},
) {
  const handlers = {
    onToggle: mock((_folder: string, _open: boolean) => undefined),
    onSelect: mock((_path: string) => undefined),
    onNewNote: mock((_folder: string) => undefined),
    onNewFolder: mock((_folder: string) => undefined),
    onRelocate: mock(() => undefined),
    onDelete: mock((_source: string) => undefined),
    onCollapse: mock(() => undefined),
    onRename: mock((_source: string) => undefined),
  };
  render(
    <Harness
      selected={selected}
      openNotes={options.openNotes ?? [selected]}
      initial={options.folders ?? {}}
      {...handlers}
    />,
  );
  return handlers;
}

describe("newItemPath", () => {
  test("slugs a note name into the folder", () => {
    expect(newItemPath("note", "Coding", "Meeting Notes", "", [])).toEqual({
      path: "Coding/meeting-notes.md",
    });
  });

  test("refuses a note that already exists rather than overwriting it", () => {
    expect(newItemPath("note", "Coding", "readme", "", FILES)).toEqual({
      error: "Coding/readme.md already exists. Pick another name.",
    });
  });

  test("refuses a name with nothing usable in it", () => {
    expect(newItemPath("note", "Coding", "  ??? ", "", [])).toHaveProperty("error");
  });

  test("a folder is created as the path of its first note", () => {
    expect(newItemPath("folder", "Coding", "Research", "Reading list", FILES)).toEqual({
      path: "Coding/research/reading-list.md",
    });
  });

  test("a folder needs its first note named", () => {
    expect(newItemPath("folder", "Coding", "Research", "", FILES)).toHaveProperty("error");
  });

  test("refuses a folder that already holds notes", () => {
    expect(newItemPath("folder", "Coding", "Notes", "x", FILES)).toHaveProperty("error");
  });
});

describe("FileExplorer", () => {
  test("a truncated name floats in full on hover, and a whole one does not", () => {
    renderExplorer();
    const row = screen.getByRole("treeitem", { name: /readme/ });
    const name = row.querySelector("span.truncate");
    if (!(name instanceof HTMLElement)) throw new Error("no name span");
    fireEvent.mouseEnter(row);
    expect(document.querySelector(".tree-full-name")).toBeNull();

    // happy-dom lays nothing out, so the cut-short width is stated here.
    Object.defineProperty(name, "scrollWidth", { configurable: true, value: 200 });
    Object.defineProperty(name, "clientWidth", { configurable: true, value: 80 });
    fireEvent.mouseEnter(row);
    expect(document.querySelector(".tree-full-name")?.textContent).toBe("readme");
    fireEvent.mouseLeave(row);
    expect(document.querySelector(".tree-full-name")).toBeNull();
  });

  test("is a tree of treeitems, folders carrying aria-expanded", () => {
    renderExplorer("Coding/Notes/alpha.md");
    expect(screen.getByRole("tree", { name: "Coding notes" })).toBeDefined();
    const folder = screen.getByRole("treeitem", { name: "Notes" });
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    expect(folder.getAttribute("aria-level")).toBe("1");
    expect(screen.getByRole("treeitem", { name: "alpha" }).getAttribute("aria-level")).toBe("2");
  });

  test("New note on a folder row asks for a note in that folder", () => {
    const handlers = renderExplorer();
    fireEvent.click(screen.getByRole("button", { name: "New note in Notes" }));
    expect(handlers.onNewNote).toHaveBeenCalledWith("Coding/Notes");
  });

  test("New folder on a folder row asks for a folder in that folder", () => {
    const handlers = renderExplorer();
    fireEvent.click(screen.getByRole("button", { name: "New folder in Notes" }));
    expect(handlers.onNewFolder).toHaveBeenCalledWith("Coding/Notes");
  });

  test("the footer creates at the Realm's root", () => {
    const handlers = renderExplorer();
    fireEvent.click(screen.getByRole("button", { name: "New note" }));
    fireEvent.click(screen.getByRole("button", { name: "New folder in Coding" }));
    expect(handlers.onNewNote).toHaveBeenCalledWith("Coding");
    expect(handlers.onNewFolder).toHaveBeenCalledWith("Coding");
  });

  test("only the open note's row is a tab stop", () => {
    renderExplorer("Coding/Notes/beta.md");
    const tabbable = screen.getAllByRole("treeitem").filter((item) => item.tabIndex === 0);
    expect(tabbable.map((item) => item.textContent)).toEqual(["beta"]);
  });

  test("every folder starts collapsed when no note is open inside it and nothing was toggled", () => {
    renderExplorer(null, { openNotes: [] });
    expect(screen.getByRole("treeitem", { name: "Notes" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("treeitem", { name: "alpha" })).toBeNull();
  });

  test("the folders of an open tab start open, so its file is visible", () => {
    renderExplorer(null, { openNotes: ["Coding/Notes/beta.md"] });
    expect(screen.getByRole("treeitem", { name: "Notes" }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("treeitem", { name: "beta" })).toBeDefined();
  });

  test("a folder the user collapsed stays collapsed although a tab is inside it", () => {
    renderExplorer("Coding/Notes/beta.md", { folders: { "Coding/Notes": false } });
    expect(screen.getByRole("treeitem", { name: "Notes" }).getAttribute("aria-expanded")).toBe("false");
  });

  test("a folder the user expanded stays open with no tab inside it", () => {
    renderExplorer(null, { openNotes: [], folders: { "Coding/Notes": true } });
    expect(screen.getByRole("treeitem", { name: "Notes" }).getAttribute("aria-expanded")).toBe("true");
  });

  test("clicking a folder reports the user's choice", () => {
    const handlers = renderExplorer(null, { openNotes: [] });
    fireEvent.click(screen.getByRole("treeitem", { name: "Notes" }));
    expect(handlers.onToggle).toHaveBeenCalledWith("Coding/Notes", true);
    expect(screen.getByRole("treeitem", { name: "Notes" }).getAttribute("aria-expanded")).toBe("true");
  });

  test("ArrowDown moves focus to the next row, ArrowLeft folds the folder", () => {
    renderExplorer("Coding/Notes/alpha.md");
    const folder = screen.getByRole("treeitem", { name: "Notes" });
    folder.focus();
    fireEvent.keyDown(folder, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("alpha");

    fireEvent.keyDown(folder, { key: "ArrowLeft" });
    expect(folder.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("treeitem", { name: "alpha" })).toBeNull();
  });
});

describe("NewItemDialog", () => {
  test("creates the note at the typed name", () => {
    const onCreate = mock((_path: string, _private: boolean) => undefined);
    render(
      <NewItemDialog kind="note" folder="Coding/Notes" files={FILES} onCreate={onCreate} onCancel={() => undefined} />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Gamma Ray" } });
    fireEvent.click(screen.getByRole("button", { name: "Create note" }));
    expect(onCreate).toHaveBeenCalledWith("Coding/Notes/gamma-ray.md", false);
  });

  test("says why a taken name is refused, and creates nothing", () => {
    const onCreate = mock((_path: string, _private: boolean) => undefined);
    render(
      <NewItemDialog kind="note" folder="Coding/Notes" files={FILES} onCreate={onCreate} onCancel={() => undefined} />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "Create note" }));
    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("already exists");
  });

  test("a new folder is created with its first note", () => {
    const onCreate = mock((_path: string, _private: boolean) => undefined);
    render(
      <NewItemDialog kind="folder" folder="Coding" files={FILES} onCreate={onCreate} onCancel={() => undefined} />,
    );
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "Research" } });
    fireEvent.change(screen.getByLabelText("First note"), { target: { value: "Overview" } });
    fireEvent.click(screen.getByRole("button", { name: "Create folder" }));
    expect(onCreate).toHaveBeenCalledWith("Coding/research/overview.md", false);
  });

  test("the Private box is on the note dialog and sends the choice", () => {
    const onCreate = mock((_path: string, _private: boolean) => undefined);
    render(
      <NewItemDialog kind="note" folder="Coding/Notes" files={FILES} onCreate={onCreate} onCancel={() => undefined} />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Gamma" } });
    fireEvent.click(screen.getByLabelText("Private"));
    fireEvent.click(screen.getByRole("button", { name: "Create note" }));
    expect(onCreate).toHaveBeenCalledWith("Coding/Notes/gamma.md", true);
  });

  test("on the folder dialog the Private box is about the first note, not the folder", () => {
    const onCreate = mock((_path: string, _private: boolean) => undefined);
    render(
      <NewItemDialog kind="folder" folder="Coding" files={FILES} onCreate={onCreate} onCancel={() => undefined} />,
    );
    expect(screen.getByText(/first note only/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "Research" } });
    fireEvent.change(screen.getByLabelText("First note"), { target: { value: "Overview" } });
    fireEvent.click(screen.getByLabelText("Private"));
    fireEvent.click(screen.getByRole("button", { name: "Create folder" }));
    // The path is the note's; the folder itself is never what is marked.
    expect(onCreate).toHaveBeenCalledWith("Coding/research/overview.md", true);
  });

  test("Escape cancels", () => {
    const onCancel = mock(() => undefined);
    render(
      <NewItemDialog kind="note" folder="Coding" files={FILES} onCreate={() => undefined} onCancel={onCancel} />,
    );
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalled();
  });
});

describe("collapsing the sidebar", () => {
  test("the header names the Realm and its button collapses the sidebar", () => {
    const handlers = renderExplorer();
    expect(screen.getByRole("heading", { name: "Coding Realm" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(handlers.onCollapse).toHaveBeenCalledTimes(1);
  });

  test("resting on the left edge expands it, after a short delay", async () => {
    const onExpand = mock(() => undefined);
    render(<SidebarEdge onExpand={onExpand} />);
    fireEvent.mouseEnter(screen.getByRole("button", { name: "Expand sidebar" }));
    expect(onExpand).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  test("a pointer passing straight over the edge does not expand it", async () => {
    const onExpand = mock(() => undefined);
    render(<SidebarEdge onExpand={onExpand} />);
    const edge = screen.getByRole("button", { name: "Expand sidebar" });
    fireEvent.mouseEnter(edge);
    fireEvent.mouseLeave(edge);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(onExpand).not.toHaveBeenCalled();
  });

  test("the edge is a button, so a keyboard user can expand it too", () => {
    const onExpand = mock(() => undefined);
    render(<SidebarEdge onExpand={onExpand} />);
    fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    expect(onExpand).toHaveBeenCalledTimes(1);
  });
});

describe("private lock icons", () => {
  function renderWith(privatePaths: string[]) {
    render(
      <FileExplorer
        realm="Coding"
        files={FILES}
        selected={null}
        loading={false}
        folders={{ "Coding/Notes": true }}
        openNotes={[]}
        privatePaths={privatePaths}
        onToggleFolder={() => undefined}
        onSelect={() => undefined}
        onNewNote={() => undefined}
        onNewFolder={() => undefined}
        onRelocate={() => undefined}
        onDelete={() => undefined}
        onCollapse={() => undefined}
        onRename={() => undefined}
      />,
    );
  }

  test("an exact path shows a lock and its neighbours do not", () => {
    renderWith(["Coding/Notes/alpha.md"]);
    expect(screen.getAllByRole("img", { name: /is private/ })).toHaveLength(1);
    expect(screen.getByRole("img", { name: "alpha is private" })).toBeTruthy();
  });

  test("a private folder locks itself and everything under it", () => {
    renderWith(["Coding/Notes"]);
    expect(screen.getByRole("img", { name: "Notes/ is private" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "alpha is private" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "beta is private" })).toBeTruthy();
    expect(screen.queryByRole("img", { name: "readme is private" })).toBeNull();
  });

  test("a private Realm locks its header and every row", () => {
    renderWith(["Coding"]);
    expect(screen.getByRole("img", { name: "Coding Realm is private" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "readme is private" })).toBeTruthy();
  });

  test("no private paths, no locks", () => {
    renderWith([]);
    expect(screen.queryAllByRole("img", { name: /is private/ })).toHaveLength(0);
  });
});
