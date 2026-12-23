import { describe, expect, test } from "bun:test";
import { createReader, type ReaderState } from "../src/speech/reader";
import { DEFAULT_PREFS, loadPrefs, savePrefs } from "../src/speech/prefs";
import type { SpeechEngine, UtteranceHandlers } from "../src/speech/speechEngine";
import type { SpeechSegment } from "../src/speech/speechText";

/** A speech engine that records what it was asked and lets the test finish each utterance. */
function fakeEngine() {
  const spoken: { text: string; rate: number; voice: string | null }[] = [];
  const calls: string[] = [];
  let handlers: UtteranceHandlers | null = null;
  const engine: SpeechEngine = {
    speak(text, options, next) {
      spoken.push({ text, ...options });
      handlers = next;
    },
    pause: () => void calls.push("pause"),
    resume: () => void calls.push("resume"),
    cancel() {
      calls.push("cancel");
      handlers = null;
    },
    voices: () => [],
    onVoicesChanged: () => () => undefined,
  };
  return { engine, spoken, calls, end: () => handlers?.onEnd(), fail: () => handlers?.onError() };
}

const seg = (text: string, from: number): SpeechSegment => ({ text, from, to: from + text.length });

function harness() {
  const fake = fakeEngine();
  const shown: (string | null)[] = [];
  const states: ReaderState[] = [];
  const reader = createReader(
    fake.engine,
    { onSegment: (s) => shown.push(s?.text ?? null), onState: (s) => states.push(s) },
    { rate: 1, voice: null },
  );
  return { ...fake, shown, states, reader };
}

describe("reader", () => {
  test("speaks sentence by sentence, then ends", () => {
    const h = harness();
    h.reader.start([seg("One.", 0), seg("Two.", 5)]);
    expect(h.spoken.map((s) => s.text)).toEqual(["One."]);
    h.end();
    expect(h.spoken.map((s) => s.text)).toEqual(["One.", "Two."]);
    h.end();
    expect(h.shown).toEqual(["One.", "Two.", null]);
    expect(h.states).toEqual(["reading", "idle"]);
  });

  test("pause and resume reach the engine and change state", () => {
    const h = harness();
    h.reader.start([seg("One.", 0)]);
    h.reader.pause();
    h.reader.resume();
    expect(h.calls).toContain("pause");
    expect(h.calls).toContain("resume");
    expect(h.states).toEqual(["reading", "paused", "reading"]);
  });

  test("stop cancels, clears the highlight, and ignores a late end", () => {
    const h = harness();
    h.reader.start([seg("One.", 0), seg("Two.", 5)]);
    h.reader.stop();
    h.end();
    expect(h.spoken).toHaveLength(1);
    expect(h.shown).toEqual(["One.", null]);
    expect(h.states.at(-1)).toBe("idle");
  });

  test("a new start replaces the old reading", () => {
    const h = harness();
    h.reader.start([seg("Old.", 0)]);
    h.reader.start([seg("New.", 0)]);
    expect(h.spoken.map((s) => s.text)).toEqual(["Old.", "New."]);
  });

  test("an utterance that fails is skipped", () => {
    const h = harness();
    h.reader.start([seg("One.", 0), seg("Two.", 5)]);
    h.fail();
    expect(h.spoken.map((s) => s.text)).toEqual(["One.", "Two."]);
  });

  test("speed and voice apply from the next sentence", () => {
    const h = harness();
    h.reader.start([seg("One.", 0), seg("Two.", 5)]);
    h.reader.setRate(1.5);
    h.reader.setVoice("Ada");
    h.end();
    expect(h.spoken[0]).toMatchObject({ rate: 1, voice: null });
    expect(h.spoken[1]).toMatchObject({ rate: 1.5, voice: "Ada" });
  });

  test("nothing to read ends at once", () => {
    const h = harness();
    h.reader.start([]);
    expect(h.spoken).toHaveLength(0);
    expect(h.states).toEqual([]);
  });
});

describe("speech preferences", () => {
  const store = (initial?: string) => {
    let value = initial ?? null;
    return {
      getItem: () => value,
      setItem: (_key: string, next: string) => void (value = next),
    };
  };

  test("round-trip through storage", () => {
    const s = store();
    savePrefs({ voice: "Ada", rate: 1.25 }, s);
    expect(loadPrefs(s)).toEqual({ voice: "Ada", rate: 1.25 });
  });

  test("bad or missing data gives the default", () => {
    expect(loadPrefs(store())).toEqual(DEFAULT_PREFS);
    expect(loadPrefs(store("not json"))).toEqual(DEFAULT_PREFS);
    expect(loadPrefs(store('{"rate":99,"voice":4}'))).toEqual(DEFAULT_PREFS);
  });

  test("storage that throws is tolerated", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(loadPrefs(broken)).toEqual(DEFAULT_PREFS);
    expect(() => savePrefs(DEFAULT_PREFS, broken)).not.toThrow();
  });
});
