import type { SpeechEngine } from "./speechEngine";
import type { SpeechSegment } from "./speechText";

/** Whether the reader is idle, speaking or paused. */
export type ReaderState = "idle" | "reading" | "paused";

/** What the reader reports as it goes. */
export interface ReaderListener {
  /** The sentence now being spoken, or null when reading has ended or stopped. */
  onSegment: (segment: SpeechSegment | null) => void;
  onState: (state: ReaderState) => void;
}

/** Controls over a reading in progress. */
export interface Reader {
  /** Starts reading `segments`, replacing any reading in progress. */
  start(segments: readonly SpeechSegment[]): void;
  pause(): void;
  resume(): void;
  stop(): void;
  /** Takes effect from the next sentence. */
  setRate(rate: number): void;
  /** Takes effect from the next sentence. */
  setVoice(voice: string | null): void;
}

/**
 * Reads segments one sentence at a time, so the current sentence can be
 * highlighted and stop and pause work at any point. A speech engine given a
 * whole note would give no sentence boundaries to follow.
 */
export function createReader(
  engine: SpeechEngine,
  listener: ReaderListener,
  initial: { rate: number; voice: string | null },
): Reader {
  let queue: readonly SpeechSegment[] = [];
  let index = 0;
  let state: ReaderState = "idle";
  let rate = initial.rate;
  let voice = initial.voice;
  // Bumped on every start and stop, so a late callback from an old run is ignored.
  let run = 0;

  const setState = (next: ReaderState) => {
    if (state === next) return;
    state = next;
    listener.onState(next);
  };

  const finish = () => {
    run += 1;
    listener.onSegment(null);
    setState("idle");
  };

  const speakNext = () => {
    const segment = queue[index];
    if (!segment) {
      finish();
      return;
    }
    const mine = run;
    listener.onSegment(segment);
    // A sentence the engine cannot speak is skipped rather than ending the reading.
    const advance = () => {
      if (mine !== run) return;
      index += 1;
      speakNext();
    };
    engine.speak(segment.text, { rate, voice }, { onEnd: advance, onError: advance });
  };

  return {
    start(segments) {
      engine.cancel();
      run += 1;
      queue = segments;
      index = 0;
      if (segments.length === 0) {
        finish();
        return;
      }
      setState("reading");
      speakNext();
    },
    pause() {
      if (state !== "reading") return;
      engine.pause();
      setState("paused");
    },
    resume() {
      if (state !== "paused") return;
      engine.resume();
      setState("reading");
    },
    stop() {
      if (state === "idle") return;
      engine.cancel();
      finish();
    },
    setRate(next) {
      rate = next;
    },
    setVoice(next) {
      voice = next;
    },
  };
}
