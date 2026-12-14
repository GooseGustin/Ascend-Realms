import type { GitStatus } from "@ascend/shared";
import React from "react";

interface GitConsentPanelProps {
  status: GitStatus;
  onInitialize: () => void;
  onEnable: () => void;
  onDecline: () => void;
  onCommit: () => void;
  onResume: () => void;
  onClose: () => void;
}

export function GitConsentPanel({
  status,
  onInitialize,
  onEnable,
  onDecline,
  onCommit,
  onResume,
  onClose,
}: GitConsentPanelProps) {
  const renderUnasked = () => (
    <>
      <h4 className="font-bold text-lg mb-2">Automatic Version History</h4>
      <p className="text-sm text-[var(--ink-dim)] mb-4">
        Ascend can use Git to automatically save snapshots of your vault, providing a complete version
        history and a safety net for your work.
      </p>
      {status.nestedIn && (
        <div className="bg-[color-mix(in_srgb,var(--warn)_10%,var(--realm-bg-surface))] border border-[color-mix(in_srgb,var(--warn)_35%,transparent)] text-[var(--warn)] px-4 py-3 rounded-md mb-4 text-sm">
          <strong>Warning:</strong> Your vault is located inside another Git repository at{" "}
          <code className="text-xs">{status.nestedIn}</code>. Ascend will create a{" "}
          <strong>separate, independent</strong> history for your vault and will not touch the parent
          repository.
        </div>
      )}
      <div className="flex justify-end gap-2">
        <button onClick={onDecline} className="px-4 py-2 text-sm rounded-md border border-[var(--realm-hairline)] text-[var(--ink)] hover:bg-[var(--realm-wash)]">
          Not Now
        </button>
        {status.repo ? (
          <button onClick={onEnable} className="px-4 py-2 text-sm rounded-md bg-[var(--realm-accent)] text-white font-semibold hover:brightness-110">
            Enable
          </button>
        ) : (
          <button
            onClick={onInitialize}
            className="px-4 py-2 text-sm rounded-md bg-[var(--realm-accent)] text-white font-semibold hover:brightness-110"
          >
            Initialize Repository
          </button>
        )}
      </div>
    </>
  );

  const renderGranted = () => (
    <>
      <h4 className="font-bold text-lg mb-2">Git Status</h4>
      {status.halted && (
        <div className="bg-[color-mix(in_srgb,var(--danger)_10%,var(--realm-bg-surface))] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] text-[var(--danger)] px-4 py-3 rounded-md mb-4 text-sm">
          <strong>Sync Paused!</strong> A conflict occurred during sync. Please resolve the conflict in
          your vault using a Git client, then click Resume.
          <div className="flex justify-end mt-2">
            <button
              onClick={onResume}
              className="px-4 py-2 text-sm rounded-md bg-[var(--realm-accent)] text-white font-semibold hover:brightness-110"
            >
              Resume Automatic Sync
            </button>
          </div>
        </div>
      )}
      <div className="text-sm text-[var(--ink-dim)]">
        <p>
          {status.dirty > 0
            ? `${status.dirty} unsaved change${status.dirty > 1 ? "s" : ""}.`
            : "All changes are saved."}
        </p>
        <p>Last snapshot: {status.lastCommitAt ? new Date(status.lastCommitAt).toLocaleString() : "Never"}</p>
      </div>
      <div className="flex justify-end gap-2 mt-4">
        <button onClick={onClose} className="px-4 py-2 text-sm rounded-md border border-[var(--realm-hairline)] text-[var(--ink)] hover:bg-[var(--realm-wash)]">
          Close
        </button>
        <button
          onClick={onCommit}
          disabled={status.dirty === 0 || status.halted}
          className="px-4 py-2 text-sm rounded-md bg-[var(--realm-accent)] text-white font-semibold hover:brightness-110 disabled:opacity-45 disabled:cursor-not-allowed"
        >
          Save Snapshot Now
        </button>
      </div>
    </>
  );

  const renderDeclined = () => (
    <>
      <h4 className="font-bold text-lg mb-2">Version History Disabled</h4>
      <p className="text-sm text-[var(--ink-dim)] mb-4">
        You have opted out of automatic version history for this vault. You can enable it at any time from
        the settings panel.
      </p>
      <div className="flex justify-end gap-2">
        <button onClick={onClose} className="px-4 py-2 text-sm rounded-md border border-[var(--realm-hairline)] text-[var(--ink)] hover:bg-[var(--realm-wash)]">
          Close
        </button>
      </div>
    </>
  );

  return (
    <div className="p-4 bg-[var(--realm-bg-surface)] text-[var(--ink)] rounded-lg border border-[var(--realm-hairline)]">
      {status.consent === "unasked" && renderUnasked()}
      {status.consent === "granted" && renderGranted()}
      {status.consent === "declined" && renderDeclined()}
    </div>
  );
}
