import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createReader, type Reader, type ReaderState } from "./reader";
import { loadPrefs, savePrefs } from "./prefs";
import { browserSpeechEngine, type SpeechEngine, type SpeechVoice } from "./speechEngine";
import type { SpeechSegment } from "./speechText";

/** What a component gets to drive Read aloud. */
export interface ReadAloud {
  /** False where the browser has no speech synthesis, so actions are disabled. */
  supported: boolean;
  state: ReaderState;
  rate: number;
  voice: string | null;
  voices: SpeechVoice[];
  start: (segments: readonly SpeechSegment[]) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  setRate: (rate: number) => void;
  setVoice: (voice: string | null) => void;
}

/**
 * Read aloud for a component: a reader over the speech engine, with the voice
 * and speed kept in browser storage. `onSegment` is called with each sentence
 * as it starts, and with null when reading ends; it is read through a ref so
 * a new callback each render does not restart anything. Reading stops when
 * the component goes away.
 */
export function useReadAloud(
  engine: SpeechEngine | null | undefined,
  onSegment: (segment: SpeechSegment | null) => void,
): ReadAloud {
  const resolved = useMemo(() => (engine === undefined ? browserSpeechEngine() : engine), [engine]);
  const [state, setState] = useState<ReaderState>("idle");
  const [prefs, setPrefs] = useState(() => loadPrefs());
  const [voices, setVoices] = useState<SpeechVoice[]>(() => resolved?.voices() ?? []);
  const segmentRef = useRef(onSegment);
  segmentRef.current = onSegment;
  const readerRef = useRef<Reader | null>(null);

  useEffect(() => {
    if (!resolved) return;
    readerRef.current = createReader(
      resolved,
      { onSegment: (segment) => segmentRef.current(segment), onState: setState },
      loadPrefs(),
    );
    const refresh = () => setVoices(resolved.voices());
    refresh();
    const unsubscribe = resolved.onVoicesChanged(refresh);
    return () => {
      unsubscribe();
      readerRef.current?.stop();
      readerRef.current = null;
    };
  }, [resolved]);

  const setRate = useCallback((rate: number) => {
    readerRef.current?.setRate(rate);
    setPrefs((current) => {
      const next = { ...current, rate };
      savePrefs(next);
      return next;
    });
  }, []);

  const setVoice = useCallback((voice: string | null) => {
    readerRef.current?.setVoice(voice);
    setPrefs((current) => {
      const next = { ...current, voice };
      savePrefs(next);
      return next;
    });
  }, []);

  return {
    supported: resolved !== null,
    state,
    rate: prefs.rate,
    voice: prefs.voice,
    voices,
    start: useCallback((segments) => readerRef.current?.start(segments), []),
    pause: useCallback(() => readerRef.current?.pause(), []),
    resume: useCallback(() => readerRef.current?.resume(), []),
    stop: useCallback(() => readerRef.current?.stop(), []),
    setRate,
    setVoice,
  };
}
