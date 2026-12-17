import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AlwaysBlockedList, AlwaysBlockedTarget, PassphraseHolder } from "@ascend/shared";
import { ApiError } from "../src/api";
import { AlwaysBlocked, type AlwaysBlockedClient, formatWait } from "../src/focus/AlwaysBlocked";

afterEach(cleanup);

const NOW = new Date(2026, 10, 28, 14, 32, 0).getTime();
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const PASSPHRASE = "correct horse battery";

/**
 * The Service behind the client seam: the enforced list, its Pending
 * Removals and the Lock Passphrase, which each command changes the way the
 * Service would, so every assertion is about what the user would see and
 * what the Service was asked.
 */
function fakeClient(
  sites: string[] = ["reddit.com"],
  {
    set = true,
    pending = [],
    categories = [],
  }: { set?: boolean; pending?: AlwaysBlockedList["pending"]; categories?: string[] } = {},
) {
  let list: AlwaysBlockedList = {
    sites: [...sites],
    categories: [...categories],
    pending: [...pending],
    passphrase: set ? { set: true, holder: "self" } : { set: false },
  };
  const snapshot = () => structuredClone(list);
  const split = (target: AlwaysBlockedTarget) =>
    "site" in target ? { kind: "site" as const, entry: target.site } : { kind: "category" as const, entry: target.category };
  const others = (kind: string, entry: string) =>
    list.pending.filter((item) => !(item.kind === kind && item.entry === entry));
  const client = {
    list: mock(async () => snapshot()),
    add: mock(async (target: AlwaysBlockedTarget) => {
      const { kind, entry } = split(target);
      if (entry === "refused.com") throw new ApiError(400, '"refused.com" is not a site');
      list = {
        ...list,
        ...(kind === "site"
          ? { sites: [...new Set([...list.sites, entry])].sort() }
          : { categories: [...new Set([...list.categories, entry])].sort() }),
        pending: others(kind, entry),
      };
      return snapshot();
    }),
    remove: mock(async (target: AlwaysBlockedTarget, passphrase: string) => {
      if (passphrase !== PASSPHRASE) throw new ApiError(403, "That is not the Lock Passphrase");
      const { kind, entry } = split(target);
      list = {
        ...list,
        pending: [...others(kind, entry), { kind, entry, requestedAt: NOW, effectiveAt: NOW + DAY }],
      };
      return snapshot();
    }),
    cancel: mock(async (target: AlwaysBlockedTarget) => {
      const { kind, entry } = split(target);
      list = { ...list, pending: others(kind, entry) };
      return snapshot();
    }),
    setPassphrase: mock(async (_passphrase: string, holder: PassphraseHolder) => {
      list = { ...list, passphrase: { set: true, holder } };
      return snapshot();
    }),
    recoverPassphrase: mock(async () => {
      list = { ...list, passphrase: { ...list.passphrase, recoveryEndsAt: NOW + 7 * DAY } };
      return snapshot();
    }),
    /** Stands in for a hand edit or a removal landing, seen by the next read. */
    replace: (next: AlwaysBlockedList) => {
      list = next;
    },
  } satisfies AlwaysBlockedClient & { replace: (next: AlwaysBlockedList) => void };
  return client;
}

function view(client: AlwaysBlockedClient, revision = 0) {
  return <AlwaysBlocked revision={revision} client={client} now={() => NOW} />;
}

function section() {
  return within(screen.getByRole("region", { name: /Always-Blocked List/ }));
}

async function typeSite(value: string) {
  const input = (await screen.findByLabelText("Always block a site")) as HTMLInputElement;
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
}

function type(form: HTMLElement, label: string, value: string) {
  fireEvent.change(within(form).getByLabelText(label), { target: { value } });
}

describe("formatWait", () => {
  test("counts days once the wait is a day or more", () => {
    expect(formatWait(7 * DAY)).toBe("7 d");
    expect(formatWait(6 * DAY + 23 * HOUR + 59 * 60_000)).toBe("6 d 23 h");
    expect(formatWait(DAY - 60_000)).toBe("23 h 59 min");
    expect(formatWait(30_000)).toBe("under a minute");
  });
});

describe("the Always-Blocked section", () => {
  test("lists the sites the Service enforces", async () => {
    render(view(fakeClient(["reddit.com", "x.com"])));
    const list = await screen.findByRole("list", { name: "Always-blocked sites" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list).getByText("reddit.com")).toBeTruthy();
    expect(within(list).getByText("x.com")).toBeTruthy();
  });

  test("says when nothing is always blocked", async () => {
    render(view(fakeClient([], { set: false })));
    expect(await screen.findByText("Nothing is always blocked yet.")).toBeTruthy();
  });

  test("refuses what is not a site, and a site already listed, without asking the Service", async () => {
    const client = fakeClient();
    render(view(client));
    await typeSite("not a site");
    expect((await screen.findByRole("alert")).textContent).toContain("is not a site");
    await typeSite("reddit.com");
    expect((await screen.findByRole("alert")).textContent).toContain("already listed");
    expect(client.add).not.toHaveBeenCalled();
  });
});

describe("adding a site", () => {
  test("with the passphrase set, asks for an inline confirmation, then lists it", async () => {
    const client = fakeClient();
    render(view(client));
    await typeSite("https://www.YouTube.com/watch?v=1");
    expect(client.add).not.toHaveBeenCalled();
    const confirm = screen.getByRole("form", { name: "Always block www.youtube.com" });
    expect(confirm.textContent).toContain("24-hour wait");
    fireEvent.click(within(confirm).getByRole("button", { name: "Block it" }));
    await waitFor(() => expect(client.add).toHaveBeenCalledWith({ site: "www.youtube.com" }));
    expect(await section().findByText("www.youtube.com")).toBeTruthy();
    expect(screen.queryByRole("form")).toBeNull();
  });

  test("cancelling the confirmation adds nothing", async () => {
    const client = fakeClient();
    render(view(client));
    await typeSite("youtube.com");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(client.add).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Always block a site")).toBeTruthy();
  });

  test("shows the Service's refusal", async () => {
    render(view(fakeClient()));
    await typeSite("refused.com");
    fireEvent.click(screen.getByRole("button", { name: "Block it" }));
    expect((await screen.findByRole("alert")).textContent).toContain("is not a site");
  });

  test("the first addition sets the Lock Passphrase first, held by you", async () => {
    const client = fakeClient([], { set: false });
    render(view(client));
    await typeSite("reddit.com");
    const form = screen.getByRole("form", { name: "Always block reddit.com" });
    expect(within(form).getByRole("radio", { name: "Held by you" })).toBeTruthy();
    type(form, "Lock Passphrase", PASSPHRASE);
    type(form, "Lock Passphrase again", PASSPHRASE);
    fireEvent.click(within(form).getByRole("button", { name: "Set passphrase and block it" }));
    await waitFor(() => expect(client.add).toHaveBeenCalledWith({ site: "reddit.com" }));
    expect(client.setPassphrase).toHaveBeenCalledWith(PASSPHRASE, "self");
    expect(client.setPassphrase.mock.invocationCallOrder[0]!).toBeLessThan(client.add.mock.invocationCallOrder[0]!);
    expect((await screen.findByLabelText("Lock Passphrase status")).textContent).toContain("held by you");
  });

  test("the passphrase can be held by a trusted person", async () => {
    const client = fakeClient([], { set: false });
    render(view(client));
    await typeSite("reddit.com");
    const form = screen.getByRole("form", { name: "Always block reddit.com" });
    fireEvent.click(within(form).getByRole("radio", { name: "Held by a trusted person" }));
    expect(form.textContent).toContain("Hand the keyboard to the person you trust");
    // Neither field shows what is typed.
    expect((within(form).getByLabelText("Lock Passphrase") as HTMLInputElement).type).toBe("password");
    type(form, "Lock Passphrase", PASSPHRASE);
    type(form, "Lock Passphrase again", PASSPHRASE);
    fireEvent.click(within(form).getByRole("button", { name: "Set passphrase and block it" }));
    await waitFor(() => expect(client.setPassphrase).toHaveBeenCalledWith(PASSPHRASE, "trusted"));
    expect((await screen.findByLabelText("Lock Passphrase status")).textContent).toContain("held by a trusted person");
  });

  test("a short or mistyped passphrase is caught before the Service is asked", async () => {
    const client = fakeClient([], { set: false });
    render(view(client));
    await typeSite("reddit.com");
    const form = screen.getByRole("form", { name: "Always block reddit.com" });
    type(form, "Lock Passphrase", "short");
    type(form, "Lock Passphrase again", "short");
    fireEvent.click(within(form).getByRole("button", { name: "Set passphrase and block it" }));
    expect((await within(form).findByRole("alert")).textContent).toContain("at least 8");
    type(form, "Lock Passphrase", PASSPHRASE);
    type(form, "Lock Passphrase again", `${PASSPHRASE}!`);
    fireEvent.click(within(form).getByRole("button", { name: "Set passphrase and block it" }));
    expect((await within(form).findByRole("alert")).textContent).toContain("differ");
    expect(client.setPassphrase).not.toHaveBeenCalled();
    expect(client.add).not.toHaveBeenCalled();
  });
});

describe("removing a site", () => {
  test("needs the passphrase, then shows a Pending Removal with a countdown", async () => {
    const client = fakeClient(["reddit.com", "x.com"]);
    render(view(client));
    fireEvent.click(await section().findByRole("button", { name: "Remove reddit.com" }));
    const form = screen.getByRole("form", { name: "Remove reddit.com" });
    expect(form.textContent).toContain("24 hours");
    type(form, "Lock Passphrase", PASSPHRASE);
    fireEvent.click(within(form).getByRole("button", { name: "Remove in 24 hours" }));
    await waitFor(() => expect(client.remove).toHaveBeenCalledWith({ site: "reddit.com" }, PASSPHRASE));
    expect(await section().findByText("Pending Removal · unblocked in 24 h")).toBeTruthy();
    // Still listed: it stays blocked until the removal lands.
    expect(section().getByText("reddit.com")).toBeTruthy();
    expect(section().getByRole("button", { name: "Cancel removal of reddit.com" })).toBeTruthy();
  });

  test("a wrong passphrase is shown, and nothing is pending", async () => {
    const client = fakeClient();
    render(view(client));
    fireEvent.click(await section().findByRole("button", { name: "Remove reddit.com" }));
    const form = screen.getByRole("form", { name: "Remove reddit.com" });
    type(form, "Lock Passphrase", "guess");
    fireEvent.click(within(form).getByRole("button", { name: "Remove in 24 hours" }));
    expect((await screen.findByRole("alert")).textContent).toContain("not the Lock Passphrase");
    expect(section().queryByText(/Pending Removal/)).toBeNull();
  });

  test("with no passphrase set, offers to set one instead of removing", async () => {
    render(view(fakeClient(["reddit.com"], { set: false })));
    await section().findByText("reddit.com");
    expect(section().queryByRole("button", { name: "Remove reddit.com" })).toBeNull();
    expect(section().getByLabelText("Lock Passphrase status").textContent).toContain("nothing can be removed");
    fireEvent.click(section().getByRole("button", { name: "Set the Lock Passphrase" }));
    expect(screen.getByRole("form", { name: "Set the Lock Passphrase" })).toBeTruthy();
  });

  test("a hand-deleted line shows as awaiting the passphrase, and the passphrase starts its 24 hours", async () => {
    const client = fakeClient(["reddit.com"]);
    const rendered = render(view(client, 0));
    await section().findByText("reddit.com");
    expect(section().queryByText(/awaiting/)).toBeNull();
    client.replace({
      sites: ["reddit.com"],
      categories: [],
      pending: [{ kind: "site", entry: "reddit.com", requestedAt: NOW }],
      passphrase: { set: true, holder: "self" },
    });
    rendered.rerender(view(client, 1));
    expect(
      await section().findByText("Removed from Core/Blocklist.md, still blocked · awaiting the Lock Passphrase"),
    ).toBeTruthy();
    fireEvent.click(section().getByRole("button", { name: "Remove reddit.com" }));
    const form = screen.getByRole("form", { name: "Remove reddit.com" });
    type(form, "Lock Passphrase", PASSPHRASE);
    fireEvent.click(within(form).getByRole("button", { name: "Remove in 24 hours" }));
    expect(await section().findByText("Pending Removal · unblocked in 24 h")).toBeTruthy();
  });
});

describe("cancelling a Pending Removal", () => {
  test("drops it, with no passphrase asked", async () => {
    const client = fakeClient(["reddit.com"], {
      pending: [{ kind: "site", entry: "reddit.com", requestedAt: NOW - HOUR, effectiveAt: NOW + 23 * HOUR }],
    });
    render(view(client));
    expect(await section().findByText("Pending Removal · unblocked in 23 h")).toBeTruthy();
    fireEvent.click(section().getByRole("button", { name: "Cancel removal of reddit.com" }));
    await waitFor(() => expect(client.cancel).toHaveBeenCalledWith({ site: "reddit.com" }));
    await waitFor(() => expect(section().queryByText(/Pending Removal/)).toBeNull());
    expect(section().getByRole("button", { name: "Remove reddit.com" })).toBeTruthy();
  });

  test("works on a hand-deleted line too", async () => {
    const client = fakeClient(["reddit.com"], { pending: [{ kind: "site", entry: "reddit.com", requestedAt: NOW }] });
    render(view(client));
    fireEvent.click(await section().findByRole("button", { name: "Cancel removal of reddit.com" }));
    await waitFor(() => expect(client.cancel).toHaveBeenCalledWith({ site: "reddit.com" }));
    await waitFor(() => expect(section().queryByText(/awaiting/)).toBeNull());
  });
});

describe("recovering a forgotten passphrase", () => {
  test("starts a 7-day wait after an inline confirmation, and shows it", async () => {
    const client = fakeClient();
    render(view(client));
    fireEvent.click(await section().findByRole("button", { name: "Forgot the passphrase?" }));
    const form = screen.getByRole("form", { name: "Recover the Lock Passphrase" });
    expect(form.textContent).toContain("7-day wait");
    expect(client.recoverPassphrase).not.toHaveBeenCalled();
    fireEvent.click(within(form).getByRole("button", { name: "Start the 7-day wait" }));
    await waitFor(() => expect(client.recoverPassphrase).toHaveBeenCalled());
    expect((await screen.findByLabelText("Lock Passphrase status")).textContent).toContain("it clears in 7 d");
    expect(section().queryByRole("button", { name: "Forgot the passphrase?" })).toBeNull();
  });

  test("never uses a browser dialog", async () => {
    const calls: string[] = [];
    const original = { alert: window.alert, confirm: window.confirm, prompt: window.prompt };
    window.alert = () => void calls.push("alert");
    window.confirm = () => (calls.push("confirm"), true);
    window.prompt = () => (calls.push("prompt"), "");
    try {
      render(view(fakeClient()));
      fireEvent.click(await section().findByRole("button", { name: "Forgot the passphrase?" }));
      fireEvent.click(screen.getByRole("button", { name: "Start the 7-day wait" }));
      fireEvent.click(await section().findByRole("button", { name: "Remove reddit.com" }));
      expect(calls).toEqual([]);
    } finally {
      Object.assign(window, original);
    }
  });
});

describe("categories (issue #17)", () => {
  test("lists every bundled category beside the sites, with whether it is on", async () => {
    render(view(fakeClient(["reddit.com"])));
    const list = await screen.findByRole("list", { name: "Always-blocked categories" });
    expect(within(list).getByText("Category: adult")).toBeTruthy();
    expect(within(list).getByRole("button", { name: "Always block the adult category" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Always-blocked sites" })).toBeTruthy();
  });

  test("switching one on asks inline first, then applies it at once", async () => {
    const client = fakeClient([]);
    render(view(client));
    fireEvent.click(await section().findByRole("button", { name: "Always block the adult category" }));
    expect(client.add).not.toHaveBeenCalled();
    const confirm = screen.getByRole("form", { name: "Always block the adult category" });
    expect(confirm.textContent).toContain("every site in the adult category");
    fireEvent.click(within(confirm).getByRole("button", { name: "Block it" }));
    await waitFor(() => expect(client.add).toHaveBeenCalledWith({ category: "adult" }));
    const list = screen.getByRole("list", { name: "Always-blocked categories" });
    expect(await within(list).findByText("Blocked")).toBeTruthy();
    expect(within(list).getByRole("button", { name: "Remove the adult category" })).toBeTruthy();
  });

  test("the first one asks for the Lock Passphrase before blocking anything", async () => {
    const client = fakeClient([], { set: false });
    render(view(client));
    fireEvent.click(await section().findByRole("button", { name: "Always block the adult category" }));
    const form = screen.getByRole("form", { name: "Always block the adult category" });
    type(form, "Lock Passphrase", PASSPHRASE);
    type(form, "Lock Passphrase again", PASSPHRASE);
    fireEvent.click(within(form).getByRole("button", { name: "Set passphrase and block it" }));
    await waitFor(() => expect(client.add).toHaveBeenCalledWith({ category: "adult" }));
    expect(client.setPassphrase.mock.invocationCallOrder[0]!).toBeLessThan(client.add.mock.invocationCallOrder[0]!);
  });

  test("switching one off takes the passphrase and becomes a Pending Removal, which can be cancelled", async () => {
    const client = fakeClient([], { categories: ["adult"] });
    render(view(client));
    fireEvent.click(await section().findByRole("button", { name: "Remove the adult category" }));
    const form = screen.getByRole("form", { name: "Remove the adult category" });
    type(form, "Lock Passphrase", PASSPHRASE);
    fireEvent.click(within(form).getByRole("button", { name: "Remove in 24 hours" }));
    await waitFor(() => expect(client.remove).toHaveBeenCalledWith({ category: "adult" }, PASSPHRASE));
    expect(await section().findByText("Pending Removal · unblocked in 24 h")).toBeTruthy();
    // Still blocked until it lands.
    expect(section().getByText("Blocked")).toBeTruthy();

    fireEvent.click(section().getByRole("button", { name: "Cancel removal of the adult category" }));
    await waitFor(() => expect(client.cancel).toHaveBeenCalledWith({ category: "adult" }));
    expect(await section().findByRole("button", { name: "Remove the adult category" })).toBeTruthy();
  });

  test("a site's Pending Removal is not mistaken for a category's", async () => {
    render(
      view(
        fakeClient(["adult"], {
          categories: ["adult"],
          pending: [{ kind: "site", entry: "adult", requestedAt: NOW, effectiveAt: NOW + DAY }],
        }),
      ),
    );
    const categories = await screen.findByRole("list", { name: "Always-blocked categories" });
    expect(within(categories).queryByText(/Pending Removal/)).toBeNull();
    const sites = screen.getByRole("list", { name: "Always-blocked sites" });
    expect(within(sites).getByText(/Pending Removal/)).toBeTruthy();
  });
});
