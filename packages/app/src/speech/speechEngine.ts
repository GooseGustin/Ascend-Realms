/**
 * The seam between Read aloud and the browser's `speechSynthesis`.
 *
 * Everything that speaks goes through a `SpeechEngine`, so the reader's logic
 * is tested with a fake one and the real call is the only line the tests do
 * not run. Speech is entirely local: no key, no account, no Service.
 */

/** A voice the machine offers. */
export interface SpeechVoice {
  /** Stable name stored in preferences. */
  name: string;
  lang: string;
}

/** How one utterance ended. */
export interface UtteranceHandlers {
  onEnd: () => void;
  onError: () => void;
}

/** The few things Read aloud needs from a speech engine. */
export interface SpeechEngine {
  /** Speaks one utterance; the handlers fire when it finishes or fails. */
  speak(text: string, options: { rate: number; voice: string | null }, handlers: UtteranceHandlers): void;
  pause(): void;
  resume(): void;
  /** Drops the current utterance without calling its handlers. */
  cancel(): void;
  voices(): SpeechVoice[];
  /** Voices load late in some browsers; returns an unsubscribe. */
  onVoicesChanged(listener: () => void): () => void;
}

/** The engine over `window.speechSynthesis`, or null where the browser has none. */
export function browserSpeechEngine(): SpeechEngine | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
    return null;
  }
  const synth = window.speechSynthesis;
  // The current utterance's token, cleared on cancel: browsers fire `end` or
  // `error` for a cancelled utterance, and that must not advance the reader.
  let live: object | null = null;
  return {
    speak(text, options, handlers) {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = options.rate;
      const voice = options.voice ? synth.getVoices().find((item) => item.name === options.voice) : undefined;
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      }
      const token = {};
      live = token;
      utterance.onend = () => {
        if (live === token) handlers.onEnd();
      };
      utterance.onerror = () => {
        if (live === token) handlers.onError();
      };
      synth.speak(utterance);
    },
    pause: () => synth.pause(),
    resume: () => synth.resume(),
    cancel() {
      live = null;
      synth.cancel();
    },
    voices: () => synth.getVoices().map((voice) => ({ name: voice.name, lang: voice.lang })),
    onVoicesChanged(listener) {
      synth.addEventListener("voiceschanged", listener);
      return () => synth.removeEventListener("voiceschanged", listener);
    },
  };
}
