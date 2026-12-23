import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CommitFrequency, GitStatus, PrivateAddResult } from "@ascend/shared";
import { GitSettings, type GitSettingsClient } from "../src/settings/GitSettings";

afterEach(cleanup);

const STATUS: GitStatus = {
  available: true,
  repo: true,
  nestedIn: undefined,
  dirty: 0,
} as GitStatus;

function fakeClient(options: { available?: boolean; paths?: string[]; add?: Partial<PrivateAddResult> } = {}) {
  let paths = options.paths ?? ["Journal"];
  let frequency: CommitFrequency = "15m";
  return {
    status: mock(async () => ({ ...STATUS, available: options.available ?? true })),
    settings: mock(async () => ({ commitFrequency: frequency })),
    setSettings: mock(async (next: CommitFrequency) => {
      frequency = next;
      return { commitFrequency: next };
    }),
    privatePaths: mock(async () => ({ paths: [...paths] })),
    addPrivate: mock(async (path: string) => {
      paths = [...paths, path];
      return { path, added: true, tracked: false, untracked: false, message: undefined, ...options.add };
    }),
    removePrivate: mock(async (path: string) => {
      paths = paths.filter((entry) => entry !== path);
      return { removed: true };
    }),
  } satisfies GitSettingsClient;
}

function show(client: GitSettingsClient) {
  render(<GitSettings client={client} files={["Studying/a.md", "Studying/b.md"]} realms={["Studying"]} />);
}

describe("GitSettings", () => {
  test("with git available it shows the explanation, the frequency and the list", async () => {
    show(fakeClient());
    expect(await screen.findByText("Journal")).toBeTruthy();
    expect(screen.getByText(/not committed and not pushed/)).toBeTruthy();
    expect(screen.getByText(/earlier copies/)).toBeTruthy();
    expect((screen.getByLabelText("Commit frequency") as HTMLSelectElement).value).toBe("15m");
  });

  test("changing the frequency saves it", async () => {
    const client = fakeClient();
    show(client);
    await screen.findByText("Journal");
    fireEvent.change(screen.getByLabelText("Commit frequency"), { target: { value: "manual" } });
    await waitFor(() => expect(client.setSettings).toHaveBeenCalledWith("manual"));
  });

  test("with git missing only the plain line and the link show", async () => {
    const client = fakeClient({ available: false });
    show(client);
    expect(await screen.findByText(/Git is not installed, so history and backup are off/)).toBeTruthy();
    expect(screen.getByText(/Ascend works fully without it\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "How to install" })).toBeTruthy();
    expect(screen.queryByLabelText("Commit frequency")).toBeNull();
    expect(screen.queryByText("Private paths")).toBeNull();
    expect(client.settings).not.toHaveBeenCalled();
    expect(client.privatePaths).not.toHaveBeenCalled();
  });

  test("Add asks first, with the history warning, and does nothing on Cancel", async () => {
    const client = fakeClient();
    show(client);
    await screen.findByText("Journal");
    fireEvent.click(screen.getByRole("button", { name: /Add/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Studying\/a\.md/ }));
    const dialog = await screen.findByRole("alertdialog", { name: "Make Studying/a.md Private?" });
    expect(within(dialog).getByText(/earlier copies/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(client.addPrivate).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("a Realm can be picked and added", async () => {
    const client = fakeClient();
    show(client);
    await screen.findByText("Journal");
    fireEvent.click(screen.getByRole("button", { name: /Add/ }));
    fireEvent.click(await screen.findByRole("option", { name: /^Studying\s*Studying$/ }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make Private" }));
    await waitFor(() => expect(client.addPrivate).toHaveBeenCalledWith("Studying"));
    expect(await screen.findByText("Studying")).toBeTruthy();
  });

  test("adding an already tracked path reports what git did", async () => {
    const client = fakeClient({ add: { tracked: true, untracked: true } });
    show(client);
    await screen.findByText("Journal");
    fireEvent.click(screen.getByRole("button", { name: /Add/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Studying\/b\.md/ }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make Private" }));
    const done = await screen.findByRole("alertdialog", { name: "Studying/b.md is now Private" });
    expect(within(done).getByText(/has stopped/)).toBeTruthy();
    expect(within(done).getByText(/keep earlier copies/)).toBeTruthy();
  });

  test("a tracked path git could not stop tracking says why", async () => {
    const client = fakeClient({ add: { tracked: true, untracked: false, message: "index is locked" } });
    show(client);
    await screen.findByText("Journal");
    fireEvent.click(screen.getByRole("button", { name: /Add/ }));
    fireEvent.click(await screen.findByRole("option", { name: /Studying\/b\.md/ }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Make Private" }));
    expect(await screen.findByText(/could not stop: index is locked/)).toBeTruthy();
  });

  test("Remove warns that the next auto-save commits the file, and only acts on confirm", async () => {
    const client = fakeClient();
    show(client);
    fireEvent.click(await screen.findByRole("button", { name: "Remove Journal from Private" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/next auto-save will commit it/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(client.removePrivate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove Journal from Private" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(client.removePrivate).toHaveBeenCalledWith("Journal"));
    expect(await screen.findByText("Nothing is Private.")).toBeTruthy();
  });
});
