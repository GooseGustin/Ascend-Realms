import { Bot } from "lucide-react";
import type { Note, Realm } from "@ascend/shared";
import { DungeonPanel } from "./DungeonPanel";
import { PanelFrame } from "./PanelFrame";
import { OutlinePanel } from "./OutlinePanel";
import { HighlightsPanel } from "./HighlightsPanel";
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
 * Chat is stage-gated rather than absent: the prototype has it built, and it
 * is lifted when Stage 6 arrives. Saying so here is better than a rail button
 * that silently does nothing.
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
  realmConfigs = [],
  dungeonFocus = 0,
  presetRevision = 0,
  onOpenFocusSettings,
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
  /** Every Realm with its config, for the Dungeon launcher's picker and allowlists. */
  realmConfigs?: Realm[];
  /** Bumped by the Dungeon shortcut so the launcher moves focus to Start. */
  dungeonFocus?: number;
  /** Moves when the Presets may have changed; the Dungeon launcher reads them again. */
  presetRevision?: number;
  /** Opens Focus settings from the launcher's "Edit Presets…", with a way to pick a Preset back. */
  onOpenFocusSettings?: ((choose: (name: string) => void) => void) | undefined;
  onClose: () => void;
}) {
  // `right-panel` is what the layout CSS keys on, including the narrow-window
  // rule that floats the panel over the page instead of taking a column.
  return (
    <aside className="right-panel border-l border-[var(--ink-line)] bg-[var(--page)] flex flex-col min-h-0 overflow-hidden">
      {panel === "outline" && (
        <OutlinePanel note={note} outline={outline} onSelect={onSelect} onClose={onClose} />
      )}
      {panel === "highlights" && <HighlightsPanel note={note} outline={outline} onClose={onClose} />}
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
        <DungeonPanel
          realm={realm}
          realms={realmConfigs}
          focusRequest={dungeonFocus}
          presetRevision={presetRevision}
          onOpenFocusSettings={onOpenFocusSettings}
          onOpenNote={onSelect}
          onClose={onClose}
        />
      )}
    </aside>
  );
}
