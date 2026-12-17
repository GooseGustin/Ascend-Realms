import { useState } from "react";
import { normaliseHost } from "@ascend/shared";

/**
 * The one way the Focus settings page takes a site: a Preset's blocked and
 * allowed sites and the Always-Blocked List all add through it, so a pasted
 * URL is read the same way everywhere.
 */

/** The text input style the Focus settings page uses throughout. */
export const inputClass =
  "w-full rounded border border-[var(--ink-line)] bg-[var(--page-2)] text-[var(--ink)] text-xs px-2 py-1.5";

/**
 * An input that adds one site to a list, rejecting what is not a hostname.
 * `onAdd` answers whether the site was taken; `false` means it is listed
 * already.
 */
export function AddSite({
  label,
  disabled,
  onAdd,
}: {
  label: string;
  disabled: boolean;
  onAdd: (host: string) => boolean;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const submit = () => {
    if (!value.trim()) return;
    const host = normaliseHost(value);
    if (!host) {
      setError(`"${value.trim()}" is not a site`);
      return;
    }
    if (onAdd(host)) {
      setValue("");
      setError(undefined);
    } else {
      setError(`${host} is already listed`);
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-1.5">
        <input
          aria-label={label}
          value={value}
          placeholder="example.com"
          disabled={disabled}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            }
          }}
          className={`${inputClass} font-mono`}
          autoComplete="off"
          spellCheck={false}
        />
        <button type="button" className="ghost-button compact shrink-0" onClick={submit} disabled={disabled}>
          Add
        </button>
      </div>
      {error && (
        <p role="alert" className="text-[11px] text-[var(--danger)]">
          {error}
        </p>
      )}
    </div>
  );
}
