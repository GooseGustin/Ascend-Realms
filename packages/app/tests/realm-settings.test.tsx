import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Realm } from "@ascend/shared";
import { RealmSettings } from "../src/settings/RealmSettings";

afterEach(cleanup);

const REALMS: Realm[] = [
  { path: "Core", name: "Core", config: {} },
  { path: "Studying", name: "Studying", config: { view: { background: "#000000", accent: "#ffffff" } } },
];
const FILES = ["Core/Inbox.md", "Studying/a.md", "Studying/b.md"];

function renderSettings(overrides: Partial<Parameters<typeof RealmSettings>[0]> = {}) {
  const props = {
    realms: REALMS,
    files: FILES,
    onRename: mock(async (_realm: string, _name: string) => undefined),
    onDelete: mock(async (_realm: string) => undefined),
    onShowFocus: mock(() => undefined),
    onClose: mock(() => undefined),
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
