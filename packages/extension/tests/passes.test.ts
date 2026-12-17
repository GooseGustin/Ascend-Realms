import { describe, expect, test } from "bun:test";
import type { BlockingRules, SoftPass } from "@ascend/shared";
import { dungeonName, failureText, siteUrl } from "../src/challenge";
import { challengeFor, onHosts, requestPass } from "../src/passes";

// The challenge page's worker side: what the page is told to show, and a
// typed phrase taken to a fake Service. What is asserted is what the user
// would see and what the Service is asked.

const NOW = 1_000_000;
const ENDS = NOW + 30 * 60_000;

function rules(passes: SoftPass[] = [], needsPhrase = true): BlockingRules {
  return {
    alwaysBlocked: { sites: ["listed.com"], categories: [] },
    dungeon: {
      runId: "run-1",
      endsAt: ENDS,
      rules: { alwaysBlocked: ["bad.com"], allowlist: [], hard: ["facebook.com"], soft: ["reddit.com", "x.com"] },
      realm: "Coding",
      preset: "Deep",
      needsPhrase,
      passes,
    },
  };
}

describe("challengeFor", () => {
  test("names the site and the Dungeon, and says whether to ask for the phrase", () => {
    expect(challengeFor(rules(), "reddit.com", NOW)).toEqual({
      kind: "challenge",
      host: "reddit.com",
      realm: "Coding",
      preset: "Deep",
      needsPhrase: true,
      endsAt: ENDS,
    });
    const free = challengeFor(rules([], false), "x.com", NOW);
    expect(free.kind === "challenge" && free.needsPhrase).toBe(false);
  });

  test("never offers a form for a Hard Block, an always-blocked or an unlisted site", () => {
    for (const host of ["facebook.com", "bad.com", "github.com"]) {
      expect(challengeFor(rules(), host, NOW).kind).toBe("open");
    }
  });

  test("never offers a form for a Soft Block added to the Always-Blocked List after the run began", () => {
    const later = rules();
    later.alwaysBlocked = { sites: ["reddit.com"], categories: [] };
    expect(challengeFor(later, "reddit.com", NOW).kind).toBe("open");
  });

  test("has nothing to challenge once the run is over or the site is passed", () => {
    expect(challengeFor(rules(), "reddit.com", ENDS).kind).toBe("open");
    expect(challengeFor(undefined, "reddit.com", NOW).kind).toBe("open");
    const passes = [{ host: "reddit.com", until: NOW + 60_000 }];
    expect(challengeFor(rules(passes), "reddit.com", NOW).kind).toBe("open");
    expect(challengeFor(rules(passes), "reddit.com", NOW + 60_000).kind).toBe("challenge");
  });
});

describe("requestPass", () => {
  function fakeService(answer: (payload: Record<string, unknown>) => unknown) {
    const asked: Array<Record<string, unknown>> = [];
    const applied: unknown[] = [];
    const deps = {
      request: async (type: string, payload: Record<string, unknown>) => {
        expect(type).toBe("blocking.pass");
        asked.push(payload);
        return answer(payload);
      },
      apply: async (value: unknown) => {
        applied.push(value);
      },
    };
    return { deps, asked, applied };
  }

  test("a granted pass applies the rules it came with before the page opens the site", async () => {
    const granted = rules([{ host: "reddit.com", until: NOW + 600_000 }]);
    const service = fakeService(() => ({ pass: { host: "reddit.com", until: NOW + 600_000 }, rules: granted }));
    expect(await requestPass(service.deps, "reddit.com", "the phrase")).toEqual({ ok: true, until: NOW + 600_000 });
    expect(service.asked).toEqual([{ host: "reddit.com", phrase: "the phrase" }]);
    expect(service.applied).toEqual([granted]);
  });

  test("a wrong phrase opens nothing", async () => {
    const service = fakeService(() => {
      throw new Error("wrong_phrase");
    });
    expect(await requestPass(service.deps, "reddit.com", "nope")).toEqual({ ok: false, reason: "wrong_phrase" });
    expect(service.applied).toEqual([]);
  });

  test("with no Service there is no pass", async () => {
    const service = fakeService(() => {
      throw new Error("not_connected");
    });
    expect(await requestPass(service.deps, "reddit.com", "x")).toEqual({ ok: false, reason: "offline" });
  });

  test("sends no phrase for a Preset that sets none", async () => {
    const service = fakeService(() => ({ pass: { host: "x.com", until: 1 }, rules: rules() }));
    await requestPass(service.deps, "x.com", undefined);
    expect(service.asked).toEqual([{ host: "x.com" }]);
  });
});

describe("the challenge page's words", () => {
  test("name the Dungeon by its Realm and Preset", () => {
    expect(dungeonName({ realm: "Coding", preset: "Deep" })).toBe("Coding · Deep");
    expect(dungeonName({ realm: "Coding", preset: undefined })).toBe("Coding");
  });

  test("say why the site stayed closed", () => {
    expect(failureText({ ok: false, reason: "wrong_phrase" })).toContain("not the Preset's phrase");
    expect(failureText({ ok: false, reason: "offline" })).toContain("not reachable");
    expect(failureText({ ok: false, reason: "refused", code: "not_soft_block" })).toContain("not a Soft Block");
  });

  test("open the site's front page after a pass", () => {
    expect(siteUrl("reddit.com")).toBe("https://reddit.com/");
  });
});

describe("onHosts", () => {
  test("matches a host and its subdomains, as a DNR rule does", () => {
    expect(onHosts("https://www.reddit.com/r/x", ["reddit.com"])).toBe(true);
    expect(onHosts("https://reddit.com/", ["reddit.com"])).toBe(true);
    expect(onHosts("https://notreddit.com/", ["reddit.com"])).toBe(false);
    expect(onHosts("chrome-extension://id/challenge.html?host=reddit.com", ["reddit.com"])).toBe(false);
    expect(onHosts(undefined, ["reddit.com"])).toBe(false);
    expect(onHosts("not a url", ["reddit.com"])).toBe(false);
  });
});
