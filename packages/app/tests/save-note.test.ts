/**
 * A save quotes the version the note was loaded at (issue #40), so the
 * Service can refuse it with a 409 instead of overwriting an Obsidian edit.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { api, ApiError } from "../src/api";

const realFetch = globalThis.fetch;
let sent: { url: string; init: RequestInit | undefined } | undefined;

function answer(status: number, body: unknown): void {
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    sent = { url: String(url), init };
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  sent = undefined;
});

describe("api.saveNote", () => {
  test("sends the base version with the content", async () => {
    answer(200, { path: "Core/a.md", content: "x", version: "v2" });
    const saved = await api.saveNote("Core/a.md", "x", "v1");

    expect(sent?.init?.method).toBe("PUT");
    expect(JSON.parse(String(sent?.init?.body))).toEqual({ content: "x", baseVersion: "v1" });
    expect(saved.version).toBe("v2");
  });

  test("leaves the base version out when there is none", async () => {
    answer(200, { path: "Core/a.md", content: "x" });
    await api.saveNote("Core/a.md", "x", undefined);
    expect(JSON.parse(String(sent?.init?.body))).toEqual({ content: "x" });
  });

  test("a stale save rejects with the 409 and the note as it is now", async () => {
    answer(409, {
      ok: false,
      code: "note_conflict",
      message: "Core/a.md changed outside this editor since it was opened",
      details: { current: { path: "Core/a.md", content: "theirs" } },
    });

    const caught = await api.saveNote("Core/a.md", "mine", "v1").catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(409);
    expect((caught as ApiError).details).toEqual({ current: { path: "Core/a.md", content: "theirs" } });
  });
});
