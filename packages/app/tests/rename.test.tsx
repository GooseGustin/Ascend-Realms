import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FileExplorer } from "../src/explorer/FileExplorer";
import { RenameDialog, currentName, renameTarget } from "../src/explorer/RenameDialog";

afterEach(cleanup);

const FILES = ["Coding/Notes/alpha.md", "Coding/Notes/beta.md", "Coding/readme.md", "Coding/Ideas/x.md"];

describe("renameTarget", () => {
  test("a note keeps the name as typed, without its .md", () => {
    expect(renameTarget("Coding/readme.md", "Read Me.md", FILES)).toEqual({ name: "Read Me" });
  });

  test("refuses a sibling that already exists, ignoring case", () => {
    expect(renameTarget("Coding/Notes/alpha.md", "BETA", FILES)).toHaveProperty("error");
  });

  test("a folder collides with a folder of the same name, not with a note", () => {
    expect(renameTarget("Coding/Notes", "ideas", FILES)).toHaveProperty("error");
    expect(renameTarget("Coding/Notes", "readme", FILES)).toEqual({ name: "readme" });
  });

  test("allows a case-only rename of the item itself", () => {
    expect(renameTarget("Coding/readme.md", "Readme", FILES)).toEqual({ name: "Readme" });
  });

  test("refuses empty, unchanged, hidden and path-like names", () => {
    for (const input of ["  ", "readme", ".secret", "..", "a/b", "a\b", "what?"]) {
      expect(renameTarget("Coding/readme.md", input, FILES)).toHaveProperty("error");
    }
  });

  test("currentName strips .md from notes only", () => {
    expect(currentName("Coding/readme.md")).toBe("readme");
    expect(currentName("Coding/Notes")).toBe("Notes");
  });
});

describe("Rename from the explorer", () => {
  test("the ⋯ menu offers Rename for a note and for a folder", () => {
    const onRename = mock((_source: string) => undefined);
    render(
      <FileExplorer
        realm="Coding"
        files={FILES}
        selected={null}
        folders={{}}
        openNotes={[]}
        onToggleFolder={() => undefined}
        loading={false}
        onSelect={() => undefined}
        onNewNote={() => undefined}
        onNewFolder={() => undefined}
        onRename={onRename}
        onRelocate={() => undefined}
        onDelete={() => undefined}
        onCollapse={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "More actions for readme.md" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Rename/ }));
    expect(onRename).toHaveBeenLastCalledWith("Coding/readme.md");

    fireEvent.click(screen.getByRole("button", { name: "More actions for Notes" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Rename/ }));
    expect(onRename).toHaveBeenLastCalledWith("Coding/Notes");
  });

  test("the dialog starts on the current name and submits the new one", () => {
    const onRename = mock((_name: string) => undefined);
    render(
      <RenameDialog source="Coding/readme.md" files={FILES} onRename={onRename} onCancel={() => undefined} />,
    );
    const input = screen.getByLabelText("New name") as HTMLInputElement;
    expect(input.value).toBe("readme");
    fireEvent.change(input, { target: { value: "Overview" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(onRename).toHaveBeenCalledWith("Overview");
  });

  test("a taken name shows an error and does not submit", () => {
    const onRename = mock((_name: string) => undefined);
    render(
      <RenameDialog source="Coding/Notes/alpha.md" files={FILES} onRename={onRename} onCancel={() => undefined} />,
    );
    fireEvent.change(screen.getByLabelText("New name"), { target: { value: "beta" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(screen.getByRole("alert").textContent).toContain("already");
    expect(onRename).not.toHaveBeenCalled();
  });

  test("Escape cancels", () => {
    const onCancel = mock(() => undefined);
    render(
      <RenameDialog source="Coding/readme.md" files={FILES} onRename={() => undefined} onCancel={onCancel} />,
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
