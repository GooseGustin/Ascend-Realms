import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AlwaysBlockedList, Preset } from "@ascend/shared";
import { ApiError } from "../src/api";
import type { AlwaysBlockedClient } from "../src/focus/AlwaysBlocked";
import { FocusSettings, freshPresetName, type PresetClient } from "../src/focus/FocusSettings";

afterEach(cleanup);

const DEEP: Preset = {
  name: "Deep",
  allowlist: ["docs.rs"],
  blocklist: ["facebook.com", "reddit.com", "youtube.com"],
  hard: ["facebook.com"],
  soft: ["reddit.com"],
  phrase: "I am choosing distraction over my goal",
  suggestedMinutes: 50,
};
const SKIM: Preset = {
  name: "Skim",
  allowlist: [],
  blocklist: [],
  hard: [],
  soft: [],
  phrase: undefined,
  suggestedMinutes: 15,
};

/**
 * Core/Presets.md behind the client seam: a list the fake rewrites the way the
 * Service does, so every assertion is about what would land in the file.
 */
function fakeClient(initial: Preset[] = [DEEP, SKIM]) {
  let presets = initial.map((preset) => ({ ...preset }));
  const answer = () => ({ presets: presets.map((preset) => ({ ...preset })) });
  const client = {
    list: mock(async () => answer()),
    create: mock(async (preset: Preset) => {
      presets = [...presets, preset];
      return answer();
    }),
    update: mock(async (name: string, preset: Preset) => {
      if (presets.some((item) => item.name !== name && item.name === preset.name)) {
        throw new ApiError(409, `A Preset called "${preset.name}" already exists`);
      }
      presets = presets.map((item) => (item.name === name ? preset : item));
      return answer();
    }),
    remove: mock(async (name: string) => {
      presets = presets.filter((item) => item.name !== name);
      return answer();
    }),
    /** Stands in for a hand edit in Obsidian, seen by the next read. */
    handEdit: (next: Preset[]) => {
      presets = next;
    },
  } satisfies PresetClient & { handEdit: (next: Preset[]) => void };
  return client;
}

/** The Always-Blocked List behind its seam, so the page never reaches for a Service. */
const blocklist = (sites: string[]): AlwaysBlockedList => ({
  sites,
  categories: [],
  pending: [],
  passphrase: { set: true, holder: "self" },
});
const alwaysBlockedClient: AlwaysBlockedClient = {
  list: async () => blocklist(["bad.com"]),
  add: async (target) => blocklist(["bad.com", "site" in target ? target.site : "bad.com"]),
  remove: async () => blocklist(["bad.com"]),
  cancel: async () => blocklist(["bad.com"]),
  setPassphrase: async () => blocklist(["bad.com"]),
  recoverPassphrase: async () => blocklist(["bad.com"]),
};

function lastUpdate(client: ReturnType<typeof fakeClient>): [string, Preset] {
  const calls = client.update.mock.calls;
  return calls[calls.length - 1] as [string, Preset];
}

function presetList() {
  return within(screen.getByRole("navigation", { name: "Presets" }));
}

describe("FocusSettings — listing", () => {
  test("lists every Preset and opens the first", async () => {
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={() => undefined} client={fakeClient()} />);
    expect(await presetList().findByRole("button", { name: /Deep/ })).toBeTruthy();
    expect(presetList().getByRole("button", { name: /Skim/ })).toBeTruthy();
    const editor = screen.getByRole("group", { name: "Edit Deep" });
    expect((within(editor).getByLabelText("Name") as HTMLInputElement).value).toBe("Deep");
    expect((within(editor).getByLabelText("Suggested minutes") as HTMLInputElement).value).toBe("50");
    // youtube.com is on the blocklist but classified as neither, so it is Hard.
    const youtube = screen.getByRole("group", { name: "How youtube.com is blocked" });
    expect(within(youtube).getByRole("button", { name: "Hard" }).getAttribute("aria-pressed")).toBe("true");
    const reddit = screen.getByRole("group", { name: "How reddit.com is blocked" });
    expect(within(reddit).getByRole("button", { name: "Soft" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("shows the Always-Blocked List beside the Presets", async () => {
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={() => undefined} client={fakeClient()} />);
    await presetList().findByRole("button", { name: /Deep/ });
    const always = within(screen.getByRole("region", { name: /Always-Blocked List/ }));
    expect(await always.findByText("bad.com")).toBeTruthy();
    expect(always.getByLabelText("Always block a site")).toBeTruthy();
  });

  test("reads the file again when the revision moves, so a hand edit shows up", async () => {
    const client = fakeClient();
    const view = render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} revision={0} onClose={() => undefined} client={client} />);
    await presetList().findByRole("button", { name: /Deep/ });
    client.handEdit([DEEP, SKIM, { ...SKIM, name: "Obsidian" }]);
    view.rerender(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} revision={1} onClose={() => undefined} client={client} />);
    expect(await presetList().findByRole("button", { name: /Obsidian/ })).toBeTruthy();
  });
});

describe("FocusSettings — editing", () => {
  test("switching a site from Hard to Soft writes at once", async () => {
    const client = fakeClient();
    const onChanged = mock(() => undefined);
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={() => undefined} onChanged={onChanged} client={client} />);
    const youtube = await screen.findByRole("group", { name: "How youtube.com is blocked" });
    fireEvent.click(within(youtube).getByRole("button", { name: "Soft" }));
    await waitFor(() => expect(client.update).toHaveBeenCalledTimes(1));
    const [name, preset] = lastUpdate(client);
    expect(name).toBe("Deep");
    expect(preset.blocklist).toEqual(["facebook.com", "reddit.com", "youtube.com"]);
    expect(preset.hard).toEqual(["facebook.com"]);
    expect(preset.soft).toEqual(["reddit.com", "youtube.com"]);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  test("adding a blocked site normalises it and blocks it Hard", async () => {
    const client = fakeClient();
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={() => undefined} client={client} />);
    const input = await screen.findByLabelText("Block a site");
    fireEvent.change(input, { target: { value: "https://News.YCombinator.com/news" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(client.update).toHaveBeenCalledTimes(1));
    const [, preset] = lastUpdate(client);
    expect(preset.hard).toContain("news.ycombinator.com");
    expect(await screen.findByRole("group", { name: "How news.ycombinator.com is blocked" })).toBeTruthy();
  });

  test("a site that is not a hostname is refused before anything is written", async () => {
    const client = fakeClient();
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={() => undefined} client={client} />);
    const input = await screen.findByLabelText("Allow a site");
    fireEvent.change(input, { target: { value: "not a site" } });
    fireEvent.click(within(screen.getByRole("region", { name: "Allowed sites" })).getByRole("button", { name: "Add" }));
    expect((await screen.findByRole("alert")).textContent).toContain("is not a site");
    expect(client.update).not.toHaveBeenCalled();
  });

  test("removing an allowed site writes at once", async () => {
    const client = fakeClient();
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={() => undefined} client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Stop allowing docs.rs" }));
    await waitFor(() => expect(client.update).toHaveBeenCalledTimes(1));
    expect(lastUpdate(client)[1].allowlist).toEqual([]);
  });

  test("text fields save when left, and a rename keeps the Preset open", async () => {
    const client = fakeClient();
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={() => undefined} client={client} />);
    const editor = await screen.findByRole("group", { name: "Edit Deep" });
    const name = within(editor).getByLabelText("Name");
    fireEvent.change(name, { target: { value: "Deep Work" } });
    expect(client.update).not.toHaveBeenCalled();
    fireEvent.blur(name);
    await waitFor(() => expect(client.update).toHaveBeenCalledTimes(1));
    expect(lastUpdate(client)).toEqual(["Deep", { ...DEEP, name: "Deep Work" }]);
    const renamed = await screen.findByRole("group", { name: "Edit Deep Work" });

    const minutes = within(renamed).getByLabelText("Suggested minutes");
    fireEvent.change(minutes, { target: { value: "90" } });
    fireEvent.keyDown(minutes, { key: "Enter" });
    await waitFor(() => expect(client.update).toHaveBeenCalledTimes(2));
    expect(lastUpdate(client)[1].suggestedMinutes).toBe(90);
  });

  test("a name another Preset holds is refused inline", async () => {
    const client = fakeClient();
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={() => undefined} client={client} />);
    const editor = await screen.findByRole("group", { name: "Edit Deep" });
    const name = within(editor).getByLabelText("Name");
    fireEvent.change(name, { target: { value: "skim" } });
    fireEvent.blur(name);
    expect((await screen.findByRole("alert")).textContent).toContain("already exists");
    expect(client.update).not.toHaveBeenCalled();
  });

  test("New Preset creates one at once under a free name and opens it", async () => {
    const client = fakeClient();
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={() => undefined} client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "New Preset" }));
    await waitFor(() => expect(client.create).toHaveBeenCalledTimes(1));
    expect(client.create.mock.calls[0]![0].name).toBe("New Preset");
    expect(await screen.findByRole("group", { name: "Edit New Preset" })).toBeTruthy();
    expect(freshPresetName([DEEP, { ...SKIM, name: "New Preset" }])).toBe("New Preset 2");
  });

  test("deleting asks inline, never through a browser dialog", async () => {
    const confirmSpy = spyOn(window, "confirm");
    const client = fakeClient();
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={() => undefined} client={client} />);
    await screen.findByRole("group", { name: "Edit Deep" });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(client.remove).not.toHaveBeenCalled();
    const ask = screen.getByRole("form", { name: "Delete Deep" });
    fireEvent.click(within(ask).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(client.remove).toHaveBeenCalledWith("Deep"));
    expect(await screen.findByRole("group", { name: "Edit Skim" })).toBeTruthy();
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  test("a failed write says why", async () => {
    const client = fakeClient();
    client.update.mockImplementationOnce(async () => {
      throw new ApiError(400, "A phrase cannot hold both ' and \", or ' and a backslash");
    });
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={() => undefined} client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Stop allowing docs.rs" }));
    expect((await screen.findByRole("alert")).textContent).toContain("A phrase cannot hold");
  });
});

describe("FocusSettings — from the launcher", () => {
  test("offers to use the open Preset in the launcher", async () => {
    const onChoose = mock((_name: string) => undefined);
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={() => undefined} onChoose={onChoose} client={fakeClient()} />);
    fireEvent.click(await presetList().findByRole("button", { name: /Skim/ }));
    fireEvent.click(screen.getByRole("button", { name: "Use in the launcher" }));
    expect(onChoose).toHaveBeenCalledWith("Skim");
  });

  test("Escape closes the page", async () => {
    const onClose = mock(() => undefined);
    render(<FocusSettings alwaysBlockedClient={alwaysBlockedClient} onClose={onClose} client={fakeClient()} />);
    await presetList().findByRole("button", { name: /Deep/ });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Focus settings" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
