import { useEffect, useRef, useState, type KeyboardEvent } from "react";

interface InlineNameInputProps {
  /** Initial value for the input */
  initialValue?: string;
  /** Called when the user submits a valid name */
  onSubmit: (name: string) => void;
  /** Called when the user cancels (Escape or empty) */
  onCancel: () => void;
  /** Placeholder text */
  placeholder?: string;
  /** Whether to auto-focus on mount */
  autoFocus?: boolean;
}

export function InlineNameInput({
  initialValue = "",
  onSubmit,
  onCancel,
  placeholder = "Name",
  autoFocus = true,
}: InlineNameInputProps) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocus && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [autoFocus]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const trimmed = value.trim();
      if (trimmed) {
        onSubmit(trimmed);
      } else {
        onCancel();
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    }
  };

  const handleBlur = () => {
    const trimmed = value.trim();
    if (trimmed) {
      onSubmit(trimmed);
    } else {
      onCancel();
    }
  };

  return (
    <input
      ref={inputRef}
      type="text"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
      placeholder={placeholder}
      className="inline-name-input"
      autoComplete="off"
      spellCheck={false}
    />
  );
}