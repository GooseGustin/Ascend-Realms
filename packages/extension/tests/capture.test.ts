import { describe, expect, test } from "bun:test";
import { CAPTURE_COMMAND, OUTBOX_LIMIT, type Capture } from "@ascend/shared";
import { CAPTURE_MENU, captureFromClick } from "../src/capture";
import { createOutbox, MESSAGES, parseQueue, type OutboxDeps, type QueuedCapture } from "../src/outbox";

// Issue #112: the right-click menu and the outbox. The outbox is tested against
// a fake Service that either answers or is away, which is the seam it has.

const TAB = { title: "A page", url: "https://page.test/a" };

describe("the menu", () => {
  test("offers one item for a selection, one for a link and one for an image", () => {
    expect(CAPTURE_MENU.map((item) => [item.id, item.contexts[0]])).toEqual([
      ["ascend-capture-text", "selection"],
      ["ascend-capture-link", "link"],
      ["ascend-capture-image", "image"],
    ]);
  });

  test("a selection is text with the page title and URL", () => {
    expect(captureFromClick({ menuItemId: "ascend-capture-text", selectionText: " hello " }, TAB)).toEqual({
      kind: "text",
      text: "hello",
      pageTitle: "A page",
      pageUrl: "https://page.test/a",
    });
  });

  test("a link carries its address, and the selection as its text when there is one", () => {
    const click = { menuItemId: "ascend-capture-link", linkUrl: "https://x.test/p" };
    expect(captureFromClick(click, TAB)).toEqual({ kind: "link", url: "https://x.test/p", ...pageOf(TAB) });
    expect(captureFromClick({ ...click, selectionText: "the post" }, TAB)).toMatchObject({ label: "the post" });
  });

  test("an image carries its address", () => {
    expect(
      captureFromClick({ menuItemId: "ascend-capture-image", srcUrl: "https://x.test/p.png" }, TAB),
    ).toEqual({ kind: "image", url: "https://x.test/p.png", ...pageOf(TAB) });
  });

  test("an image inside a link saves the link only", () => {
    const capture = captureFromClick(
      { menuItemId: "ascend-capture-image", srcUrl: "https://x.test/p.png", linkUrl: "https://x.test/post" },
      TAB,
    );
    expect(capture).toEqual({ kind: "link", url: "https://x.test/post", ...pageOf(TAB) });
  });

  test("a click with nothing to save, or on another item, saves nothing", () => {
    expect(captureFromClick({ menuItemId: "ascend-capture-text" }, TAB)).toBeUndefined();
    expect(captureFromClick({ menuItemId: "ascend-capture-link" }, TAB)).toBeUndefined();
    expect(captureFromClick({ menuItemId: "ascend-capture-image" }, TAB)).toBeUndefined();
    expect(captureFromClick({ menuItemId: "other", selectionText: "x" }, TAB)).toBeUndefined();
  });
});

function pageOf(tab: typeof TAB) {
  return { pageTitle: tab.title, pageUrl: tab.url };
}

interface Harness {
  deps: OutboxDeps;
  stored: () => QueuedCapture[];
  sent: Array<{ type: string; id: string; payload: Record<string, unknown> }>;
  notices: string[];
  /** Whether the fake Service is reachable; `refuse` makes it answer with an error. */
  service: { up: boolean; refuse: string | undefined };
}

function harness(): Harness {
  let queue: QueuedCapture[] = [];
  let next = 0;
  const sent: Harness["sent"] = [];
  const notices: string[] = [];
  const service: Harness["service"] = { up: false, refuse: undefined };
  const deps: OutboxDeps = {
    // A copy each way, as chrome.storage hands out copies.
    load: async () => structuredClone(queue),
    save: async (value) => {
      queue = structuredClone(value);
    },
    request: async (type, payload, id) => {
      if (!service.up) throw new Error("not_connected");
      if (service.refuse) throw new Error(service.refuse);
      sent.push({ type, id, payload });
      return { ok: true };
    },
    notify: (message) => notices.push(message),
    newId: () => `id-${(next += 1)}`,
    now: () => 1_000,
  };
  return { deps, stored: () => queue, sent, notices, service };
}

const text = (value: string): Capture => ({ kind: "text", text: value });

describe("the outbox", () => {
  test("a capture goes straight to the Service when it is reachable", async () => {
    const h = harness();
    h.service.up = true;
    expect(await createOutbox(h.deps).capture({ kind: "image", url: "https://x.test/p.png" })).toBe("saved");
    expect(h.sent).toEqual([
      { type: CAPTURE_COMMAND, id: "id-1", payload: { kind: "image", url: "https://x.test/p.png" } },
    ]);
    expect(h.notices).toEqual([MESSAGES.saved]);
    expect(h.stored()).toEqual([]);
  });

  test("with the Service away, a capture is queued and the user is told", async () => {
    const h = harness();
    expect(await createOutbox(h.deps).capture(text("later"))).toBe("queued");
    expect(h.notices).toEqual(["Ascend is not running, queued"]);
    expect(h.stored()).toEqual([{ id: "id-1", capture: text("later"), queuedAt: 1_000 }]);
  });

  test("a reconnect sends the queue in order, empties it and says so", async () => {
    const h = harness();
    const outbox = createOutbox(h.deps);
    await outbox.capture(text("first"));
    await outbox.capture(text("second"));
    h.notices.length = 0;
    h.service.up = true;
    expect(await outbox.flush()).toBe(2);
    expect(h.sent.map((entry) => entry.payload.text)).toEqual(["first", "second"]);
    expect(h.stored()).toEqual([]);
    expect(h.notices).toEqual(["Saved to Inbox (2 queued captures)"]);
  });

  test("a capture made once the Service is back waits behind the queue, not ahead of it", async () => {
    const h = harness();
    const outbox = createOutbox(h.deps);
    await outbox.capture(text("old"));
    h.service.up = true;
    expect(await outbox.capture(text("new"))).toBe("saved");
    expect(h.sent.map((entry) => entry.payload.text)).toEqual(["old", "new"]);
  });

  test("the queued capture's id is the command id, so a resend is deduplicated by the Service", async () => {
    const h = harness();
    const outbox = createOutbox(h.deps);
    await outbox.capture(text("x"));
    h.service.up = true;
    await outbox.flush();
    expect(h.sent[0]?.id).toBe("id-1");
  });

  test("flushing an empty queue does nothing and says nothing", async () => {
    const h = harness();
    h.service.up = true;
    expect(await createOutbox(h.deps).flush()).toBe(0);
    expect(h.notices).toEqual([]);
  });

  test("a flush while the Service is still away keeps everything queued", async () => {
    const h = harness();
    const outbox = createOutbox(h.deps);
    await outbox.capture(text("a"));
    expect(await outbox.flush()).toBe(0);
    expect(h.stored()).toHaveLength(1);
  });

  test("holds 50 and refuses the 51st with a notification", async () => {
    const h = harness();
    const outbox = createOutbox(h.deps);
    for (let index = 0; index < OUTBOX_LIMIT; index += 1) {
      expect(await outbox.capture(text(`n${index}`))).toBe("queued");
    }
    h.notices.length = 0;
    expect(await outbox.capture(text("one too many"))).toBe("full");
    expect(h.stored()).toHaveLength(OUTBOX_LIMIT);
    expect(h.stored().some((item) => item.capture.text === "one too many")).toBe(false);
    expect(h.notices).toEqual([MESSAGES.full]);
  });

  test("a full queue is emptied first when the Service is back, so the new capture is not refused", async () => {
    const h = harness();
    const outbox = createOutbox(h.deps);
    for (let index = 0; index < OUTBOX_LIMIT; index += 1) await outbox.capture(text(`n${index}`));
    h.service.up = true;
    expect(await outbox.capture(text("fresh"))).toBe("saved");
    expect(h.sent).toHaveLength(OUTBOX_LIMIT + 1);
    expect(h.stored()).toEqual([]);
  });

  test("a capture the Service refuses is dropped and does not block the ones behind it", async () => {
    const h = harness();
    const outbox = createOutbox(h.deps);
    await outbox.capture(text("bad"));
    await outbox.capture(text("good"));
    h.service.up = true;
    h.service.refuse = "invalid_payload";
    await outbox.flush();
    expect(h.stored()).toEqual([]);
    expect(h.notices.at(-1)).toContain("refused");
  });

  test("a refused direct capture is reported, not queued", async () => {
    const h = harness();
    h.service.up = true;
    h.service.refuse = "forbidden";
    expect(await createOutbox(h.deps).capture(text("x"))).toBe("refused");
    expect(h.stored()).toEqual([]);
  });
});

describe("parseQueue", () => {
  test("keeps well-formed entries and drops anything else", () => {
    const good = { id: "a", capture: { kind: "text" as const, text: "t" }, queuedAt: 5 };
    expect(parseQueue([good, null, 3, { id: 1 }, { id: "b", capture: { kind: "video" } }])).toEqual([good]);
    expect(parseQueue("nope")).toEqual([]);
  });

  test("never returns more than the limit", () => {
    const many = Array.from({ length: 80 }, (_, index) => ({ id: `${index}`, capture: { kind: "text" }, queuedAt: 0 }));
    expect(parseQueue(many)).toHaveLength(OUTBOX_LIMIT);
  });
});
