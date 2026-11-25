import { useState } from "react";
import { Plus, ChevronDown, Folder } from "lucide-react";
import type { Realm as SharedRealm, Project as SharedProject } from "@ascend/shared";
import { api, describeError } from "../api";
import { DestinationPicker, foldersIn } from "../explorer/DestinationPicker";

interface TaskWidgetProps {
  realms: SharedRealm[];
  projects: SharedProject[];
  selectedRealm: string;
  onTaskCreated: () => void;
}

export function TaskWidget({ realms, projects, selectedRealm, onTaskCreated }: TaskWidgetProps) {
  const [text, setText] = useState("");
  const [showPicker, setShowPicker] = useState(false);
  const [destination, setDestination] = useState<string | null>(null);
  const [heading, setHeading] = useState<string>("Tasks");
  const [error, setError] = useState<string | null>(null);

  const currentRealm = realms.find((r) => r.path === selectedRealm);
  const realmProjects = projects.filter((p) => p.path.startsWith(`${selectedRealm}/Projects/`));

  const defaultDestination = `${selectedRealm}/Tasks.md`;
  const [lastDest, setLastDest] = useState<string>(defaultDestination);
  const [lastHeading, setLastHeading] = useState<string>("Tasks");

  // Build folder list for the destination picker
  const allFiles = realms.flatMap((r) => [r.path]) // realm roots
    .concat(projects.map((p) => p.index_path)) // project index files
    .concat(realmProjects.flatMap((p) => p.path)); // project folders

  const folders = foldersIn(allFiles, realms.map((r) => r.path));

  // Filter folders: only those in the current realm + its projects
  const allowedFolders = folders.filter((f) => 
    f === selectedRealm || f.startsWith(`${selectedRealm}/`)
  );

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
      setShowPicker(false);
      onTaskCreated();
    } catch (err) {
      const report = describeError(err, "Could not add the task");
      setError(report.hint ? `${report.message} ${report.hint}` : report.message);
    }
  };

  const handleDestinationConfirm = (dest: string) => {
    setDestination(dest);
    // Auto-set heading based on destination
    if (dest.endsWith("/Tasks.md")) {
      setHeading("Tasks");
    } else if (dest.endsWith("/index.md")) {
      setHeading("Tasks");
    }
    setShowPicker(false);
  };

  // Use last destination if none selected yet
  const effectiveDest = destination || lastDest;
  const effectiveHeading = heading || lastHeading;

  return (
    <div className="task-widget">
      <form onSubmit={handleSubmit} className="task-widget-form">
        <div className="task-input-row">
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="What needs doing?"
            className="task-input"
            autoFocus
          />
          <button
            type="submit"
            className="task-submit"
            disabled={!text.trim() || !destination}
            aria-label="Add task"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>

        <div className="task-destination-row">
          <button
            type="button"
            className="destination-button"
            onClick={() => setShowPicker(true)}
          >
            <Folder className="w-3.5 h-3.5" />
            <span>{effectiveDest}</span>
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
          {effectiveHeading && (
            <span className="task-heading-badge">#{effectiveHeading}</span>
          )}
        </div>

        {error && <div className="task-error">{error}</div>}
      </form>

      {showPicker && (
        <DestinationPicker
          request={{ mode: "copy", source: "task" }}
          files={allowedFolders}
          realms={realms.map((r) => r.path)}
          onCancel={() => setShowPicker(false)}
          onConfirm={handleDestinationConfirm}
        />
      )}
    </div>
  );
}