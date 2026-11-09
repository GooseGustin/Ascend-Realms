import type { ReactNode } from "react";
import { X } from "lucide-react";

/**
 * The header every Right Panel shares — icon, title, a line of context, and a
 * close. Lifted from the prototype's repeated panel header (ADR-0027) and made
 * one component, because six copies of a header is six places to drift.
 */
export function PanelFrame({
  title,
  subtitle,
  icon,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  icon: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col h-full min-h-0">
      <header className="px-3 py-2.5 border-b border-[var(--ink-line)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-6 h-6 rounded grid place-items-center shrink-0 text-[var(--accent)] border border-[var(--ink-line)] bg-[var(--page-2)]">
            {icon}
          </span>
          <span className="min-w-0">
            <span className="block text-xs font-semibold text-[var(--ink)] truncate">{title}</span>
            {subtitle && (
              <span className="block text-[10px] font-mono text-[var(--ink-dim)] truncate">
                {subtitle}
              </span>
            )}
          </span>
        </div>
        <button
          onClick={onClose}
          title="Close"
          aria-label="Close panel"
          type="button"
          className="w-6 h-6 rounded grid place-items-center text-[var(--ink-dim)] hover:text-[var(--ink)] hover:bg-[var(--page-2)] cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </header>
      <div className="flex-1 min-h-0 overflow-y-auto p-3">{children}</div>
    </div>
  );
}
