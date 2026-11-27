import { Bot, Timer } from "lucide-react";
import type { Note } from "@ascend/shared";
import { PanelFrame } from "./PanelFrame";
import { OutlinePanel } from "./OutlinePanel";
import { SearchPanel } from "./SearchPanel";
import { NewProjectPanel } from "./NewProjectPanel";
import { TriagePanel } from "./TriagePanel";
import type { PanelId } from "./Rail";
import type { OutlineLink } from "../outline";

/**
 * The docked Right Panel. It takes its own column and the page reflows beside
 * it rather than being covered, because a panel that hides the note it is
 * about defeats itself (docs/stage1-ui-design.md §2).
 *
 * Chat and Dungeon are stage-gated rather than absent: the prototype has both
 * built, and they are lifted when Stages 2 and 6 arrive. Saying so here is
 * better than a rail button that silently does nothing.
 */
export function RightPanel({
  panel,
  realm,
  note,
  outline,
  realms = [realm],
  files = [],
  onSelect,
  onCreateProject,
  onInboxChanged = () => undefined,
  onClose,
}: {
  panel: PanelId;
  realm: string;
  note: Note;
  /** The open note's outline, fed by the note editor. */
  outline: OutlineLink;
  /** Realm names, for Triage's destination picker. */
  realms?: string[];
  /** Every vault file, from which Triage derives the projects and notes to file into. */
  files?: string[];
  onSelect: (path: string) => void;
  onCreateProject: (name: string) => Promise<void>;
  /** Triage reports the new untriaged count after every action, for the explorer badge. */
  onInboxChanged?: (inboxCount: number) => void;
  onClose: () => void;
}) {
  // `right-panel` is what the layout CSS keys on, including the narrow-window
  // rule that floats the panel over the page instead of taking a column.
  return (
    <aside className="right-panel border-l border-[var(--ink-line)] bg-[var(--page)] flex flex-col min-h-0 overflow-hidden">
      {panel === "outline" && (
        <OutlinePanel note={note} outline={outline} onSelect={onSelect} onClose={onClose} />
      )}
      {panel === "search" && <SearchPanel onSelect={onSelect} onClose={onClose} />}
      {panel === "project" && (
        <NewProjectPanel realm={realm} onCreate={onCreateProject} onClose={onClose} />
      )}

      {panel === "triage" && (
        <TriagePanel
          realm={realm}
          realms={realms}
          files={files}
          onInboxChanged={onInboxChanged}
          onClose={onClose}
        />
      )}

      {panel === "chat" && (
        <PanelFrame
          title="The Steward"
          subtitle={`scoped to ${realm}`}
          icon={<Bot className="w-3.5 h-3.5" />}
          onClose={onClose}
        >
          <p className="text-xs text-[var(--ink-dim)] leading-relaxed">
            Arrives at Stage 6. Its context will be {realm}&rsquo;s notes, and it proposes edits as
            a diff you accept rather than writing into a note you authored.
          </p>
        </PanelFrame>
      )}

      {panel === "dungeon" && (
        <PanelFrame
          title="Dungeon"
          subtitle={`${realm} Presets`}
          icon={<Timer className="w-3.5 h-3.5" />}
          onClose={onClose}
        >
          <p className="text-xs text-[var(--ink-dim)] leading-relaxed">
            Arrives at Stage 2, with the extension. Presets and the timer are configured here; the
            countdown itself lives in the browser&rsquo;s Side Panel so it survives leaving this
            tab.
          </p>
        </PanelFrame>
      )}
    </aside>
  );
}
