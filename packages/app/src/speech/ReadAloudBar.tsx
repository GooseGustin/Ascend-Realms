import { Pause, Play, Square } from "lucide-react";
import { SPEEDS } from "./prefs";
import type { ReadAloud } from "./useReadAloud";

/**
 * The small bar shown while something is being read aloud: pause or resume,
 * stop, speed and voice. It renders nothing when idle, so it takes no room
 * until it is needed.
 */
export function ReadAloudBar({ reader }: { reader: ReadAloud }) {
  if (reader.state === "idle") return null;
  const paused = reader.state === "paused";
  return (
    <div className="read-aloud-bar" role="group" aria-label="Read aloud">
      <button
        type="button"
        className="insert-button"
        title={paused ? "Resume reading" : "Pause reading"}
        aria-label={paused ? "Resume reading" : "Pause reading"}
        onClick={paused ? reader.resume : reader.pause}
      >
        {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
      </button>
      <button type="button" className="insert-button" title="Stop reading" aria-label="Stop reading" onClick={reader.stop}>
        <Square className="w-3.5 h-3.5" />
      </button>
      <label className="read-aloud-field">
        Speed
        <select
          value={String(reader.rate)}
          aria-label="Reading speed"
          onChange={(event) => reader.setRate(Number(event.target.value))}
        >
          {[...new Set([...SPEEDS, reader.rate])].sort((a, b) => a - b).map((speed) => (
            <option key={speed} value={String(speed)}>
              {speed}×
            </option>
          ))}
        </select>
      </label>
      {reader.voices.length > 0 && (
        <label className="read-aloud-field">
          Voice
          <select
            value={reader.voice ?? ""}
            aria-label="Reading voice"
            onChange={(event) => reader.setVoice(event.target.value === "" ? null : event.target.value)}
          >
            <option value="">Default</option>
            {reader.voices.map((voice) => (
              <option key={voice.name} value={voice.name}>
                {voice.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}
