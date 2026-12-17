import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Realm, TrashEntry } from "@ascend/shared";
import { RealmSettings } from "../src/settings/RealmSettings";
import type { TrashClient } from "../src/settings/TrashSettings";

afterEach(cleanup);

const REALMS: Realm[] = [
  { path: "Core", name: "Core", config: {} },
  { path: "Studying", name: "Studying", config: { view: { background: "#000000", accent: "#ffffff" } } },
];
const FILES = ["Core/Inbox.md", "Studying/a.md", "Studying/b.md"];
const WRITING: TrashEntry = {
  id: "2026-12-15T12-01-54-397Z-Writing-8f3c92dd",
  originalPath: "Writing",
  deletedAt: "2026-12-15T12:01:54.397Z",
  kind: "folder",
  noteId: undefined,
  contentPath: "content",
};

function trashClient(entries: TrashEntry[], restore: TrashClient["restore"] = async () => ({ ok: true, message: "" })) {
  let held = [...entries];
  return {
    list: mock(async () => held),
    restore: mock(async (id: string) => {
      const result = await restore(id);
      if (result.ok) held = held.filter((entry) => entry.id !== id);
      return result;
    }),
    empty: mock(async () => {
      const purged = held.length;
      held = [];
      return { purged, failed: 0 };
    }),
  };
}

function renderSettings(overrides: Partial<Parameters<typeof RealmSettings>[0]> = {}) {
  const props = {
    realms: REALMS,
    files: FILES,
    onRename: mock(async (_realm: string, _name: string) => undefined),
    onDelete: mock(async (_realm: string) => undefined),
    onSaveLayout: mock(async () => undefined),
    loadFolders: mock(async () => [] as string[]),
    onShowFocus: mock(() => undefined),
    onClose: mock(() => undefined),
    trash: trashClient([]),
    onRestored: mock(async () => undefined),
    ...overrides,
  };
  render(<RealmSettings {...props} />);
  return props;
}

describe("RealmSettings", () => {
  test("Core offers neither rename nor delete", () => {
    renderSettings();
    expect(screen.queryByRole("button", { name: "Rename Core" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete Core" })).toBeNull();
    expect(screen.getByRole("button", { name: "Rename Studying" })).toBeTruthy();
  });

  test("renames with the typed name", async () => {
    const props = renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Rename Studying" }));
    fireEvent.change(screen.getByLabelText("New name for Studying"), { target: { value: "Reading" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(props.onRename).toHaveBeenCalledWith("Studying", "Reading"));
  });

  test("delete asks first, saying how many notes go with it", async () => {
    const props = renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "Delete Studying" }));
    expect(props.onDelete).not.toHaveBeenCalled();
    expect(screen.getByText(/its 2 notes to the/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete Realm" }));
    await waitFor(() => expect(props.onDelete).toHaveBeenCalledWith("Studying"));
  });

  test("a refused rename shows the Service's reason", async () => {
    renderSettings({ onRename: mock(async () => Promise.reject(new Error("Something called \"Writing\" is already in the vault."))) });
    fireEvent.click(screen.getByRole("button", { name: "Rename Studying" }));
    fireEvent.change(screen.getByLabelText("New name for Studying"), { target: { value: "Writing" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect((await screen.findByRole("alert")).textContent).toContain("already in the vault");
  });
});

describe("Settings → Trash", () => {
  test("lists what was deleted and restores it, then reloads the workspace", async () => {
    const trash = trashClient([WRITING]);
    const props = renderSettings({ trash });
    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restore Writing" }));
    await waitFor(() => expect(trash.restore).toHaveBeenCalledWith(WRITING.id));
    await waitFor(() => expect(props.onRestored).toHaveBeenCalled());
    expect(await screen.findByText("The trash is empty.")).toBeTruthy();
  });

  test("a refused restore shows the reason and keeps the entry", async () => {
    const trash = trashClient([WRITING], async () => ({ ok: false, message: "Something already exists at Writing" }));
    const props = renderSettings({ trash, initialPage: "trash" });
    fireEvent.click(await screen.findByRole("button", { name: "Restore Writing" }));
    expect((await screen.findByRole("alert")).textContent).toContain("already exists");
    expect(props.onRestored).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Restore Writing" })).toBeTruthy();
  });

  test("Empty trash asks first", async () => {
    const trash = trashClient([WRITING]);
    renderSettings({ trash, initialPage: "trash" });
    fireEvent.click(await screen.findByRole("button", { name: "Empty trash" }));
    expect(trash.empty).not.toHaveBeenCalled();
    expect(screen.getByText(/Move all 1 item to the Recycle Bin/)).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Empty trash" });
    fireEvent.click(buttons[buttons.length - 1] as HTMLElement);
    await waitFor(() => expect(trash.empty).toHaveBeenCalled());
    expect(await screen.findByText("The trash is empty.")).toBeTruthy();
  });
});
