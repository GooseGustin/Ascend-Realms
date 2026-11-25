import { useState, useEffect, useRef } from "react";
import { X, Plus, ChevronDown, Folder } from "lucide-react";
import type { Realm as SharedRealm, Project as SharedProject } from "@ascend/shared";
import { api, describeError } from "../api";
import { DestinationPicker, foldersIn } from "../explorer/DestinationPicker";

interface CaptureOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  realms: SharedRealm[];
  projects: SharedProject[];
  selectedRealm: string;
  onTaskCreated: () => void;
}

export function CaptureOverlay({ 
  isOpen, 
  onClose, 
  realms, 
  projects, 
  selectedRealm, 
  onTaskCreated 
}: CaptureOverlayProps) {
  const [text, setText] = useState("");
  const [destination, setDestination] = useState<string | null>(null);
  const [heading, setHeading] = useState<string>("Tasks");
  const [error, setError] = useState<string | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const currentRealm = realms.find((r) => r.path === selectedRealm);
  const realmProjects = projects.filter((p) => p.path.startsWith(`${selectedRealm}/Projects/`));

  const defaultDestination = `${selectedRealm}/Tasks.md`;
  const [lastDest, setLastDest] = useState<string>(defaultDestination);
  const [lastHeading, setLastHeading] = useState<string>("Tasks");

  const allFiles = realms.flatMap((r) => [r.path])
    .concat(projects.map((p) => p.index_path))
    .concat(realmProjects.flatMap((p) => p.path));

  const folders = foldersIn(allFiles, realms.map((r) => r.path));

  const allowedFolders = folders.filter((f) => 
    f === selectedRealm || f.startsWith(`${selectedRealm}/`)
  );

  const effectiveDest = destination || lastDest;
  const effectiveHeading = heading || lastHeading;

  // Focus management
  useEffect(() => {
    if (isOpen) {
      // Trap focus within the overlay
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          onClose();
        }
      };
      document.addEventListener("keydown", handleKeyDown);
      // Focus the input
      setTimeout(() => inputRef.current?.focus(), 0);
      return () => document.removeEventListener("keydown", handleKeyDown);
    }
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || !destination) return;
    
    setError(null);
    try {
      await api.createTask(destination, trimmed, heading);
      setText("");
      setLastDest(destination);
      setLastHeading(heading);
      onTaskCreated();
      onClose();
    } catch (err) {
      const report = describeError(err, "Could not capture the task");
      setError(report.hint ? `${report.message} ${report.hint}` : report.message);
    }
  };

  const handleDestinationConfirm = (dest: string) => {
    setDestination(dest);
    if (dest.endsWith("/Tasks.md")) {
      setHeading("Tasks");
    } else if (dest.endsWith("/index.md")) {
      setHeading("Tasks");
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        ref={overlayRef}
        className="modal capture-overlay"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Capture Task"
      >
        <header className="capture-head">
          <h2>Capture Task</h2>
          <button
            className="icon-button"
            onClick={onClose}
            aria-label="Close"
            type="button"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        <form onSubmit={handleSubmit} className="capture-form">
          <div className="capture-input-row">
            <input
              ref={inputRef}
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="What needs doing?"
              className="capture-input"
              autoFocus
            />
            <button
              type="submit"
              className="capture-submit"
              disabled={!text.trim() || !destination}
              aria-label="Capture task"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>

          <div className="capture-destination-row">
            <button
              type="button"
              className="destination-button"
              onClick={() => {}}
            >
              <Folder className="w-3.5 h-3.5" />
              <span>{effectiveDest}</span>
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            {effectiveHeading && (
              <span className="task-heading-badge">#{effectiveHeading}</span>
            )}
          </div>

          {error && <div className="capture-error">{error}</div>}

          <div className="capture-actions">
            <button type="button" className="ghost-button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary-button" disabled={!text.trim() || !destination}>
              <Plus className="w-3.5 h-3.5" />
              Capture
            </button>
          </div>
        </form>

        <DestinationPicker
          request={{ mode: "copy", source: "task" }}
          files={allowedFolders}
          realms={realms.map((r) => r.path)}
          onCancel={() => {}}
          onConfirm={handleDestinationConfirm}
        />
      </div>
    </div>
  );
}

