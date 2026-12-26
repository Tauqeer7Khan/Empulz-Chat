import { useState, type FormEvent } from "react";
import { FileText, Plus, Trash2 } from "lucide-react";
import {
  BUILT_IN_TEMPLATES,
  listMyTemplates,
  saveMyTemplates,
  type CanvasTemplate,
} from "../../lib/canvas-templates";
import { useUiStore } from "../../stores/ui";
import { Button } from "../ui/button";

const FIELD =
  "w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-focus-ring";
const HEADING = "text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]";

interface CanvasTemplatesPanelProps {
  /** Current canvas, offered as the start of a new template */
  canvasText: string;
  onUse: (template: CanvasTemplate) => void;
}

/** Ready-made templates of the canvas, and the user's own ones. */
export function CanvasTemplatesPanel({ canvasText, onUse }: CanvasTemplatesPanelProps) {
  const showToast = useUiStore((s) => s.showToast);
  const [mine, setMine] = useState(listMyTemplates);
  const [isCreating, setIsCreating] = useState(false);
  const [name, setName] = useState("");
  const [text, setText] = useState("");

  const store = (next: CanvasTemplate[]): boolean => {
    if (!saveMyTemplates(next)) {
      showToast("This browser could not save the template", "error");
      return false;
    }
    setMine(next);
    return true;
  };

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !text.trim()) return;
    if (store([{ id: crypto.randomUUID(), name: name.trim(), text }, ...mine])) {
      setIsCreating(false);
      showToast("Template saved");
    }
  };

  const row = (template: CanvasTemplate, isMine: boolean) => (
    <li key={template.id} className="flex items-stretch gap-1.5">
      <button
        type="button"
        onClick={() => onUse(template)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5 text-left hover:border-primary/50 hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <FileText className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
          {template.name}
        </span>
      </button>
      {isMine && (
        <button
          type="button"
          aria-label={`Delete template ${template.name}`}
          title="Delete template"
          onClick={() => {
            if (store(mine.filter((t) => t.id !== template.id))) {
              showToast("Template deleted", "info", {
                label: "Undo",
                onAction: () => store(mine),
              });
            }
          }}
          className="grid w-9 shrink-0 cursor-pointer place-items-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </li>
  );

  return (
    <div data-testid="canvas-templates-panel" className="flex-1 space-y-4 overflow-y-auto p-4">
      <p className="text-xs text-[var(--text-secondary)]">
        Pick a template to add it to the canvas. What is already written stays.
      </p>

      <section className="space-y-2">
        <h3 className={HEADING}>My templates</h3>
        {isCreating ? (
          <form
            onSubmit={handleCreate}
            className="space-y-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
          >
            <input
              autoFocus
              aria-label="Template name"
              placeholder="Template name"
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={FIELD}
            />
            <textarea
              aria-label="Template text"
              placeholder={"# Heading\n- List item\n- [ ] Task"}
              rows={8}
              value={text}
              onChange={(e) => setText(e.target.value)}
              className={`${FIELD} font-mono`}
            />
            <p className="text-[11px] text-[var(--text-muted)]">
              # makes a heading, - a list, **bold** bold text.
            </p>
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={!name.trim() || !text.trim()}>
                Save template
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setIsCreating(false)}
              >
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setName("");
              setText(canvasText);
              setIsCreating(true);
            }}
            className="gap-1.5"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Create template
          </Button>
        )}
        {mine.length > 0 && <ul className="space-y-1.5">{mine.map((t) => row(t, true))}</ul>}
      </section>

      <section className="space-y-2">
        <h3 className={HEADING}>Ready-made</h3>
        <ul className="space-y-1.5">{BUILT_IN_TEMPLATES.map((t) => row(t, false))}</ul>
      </section>
    </div>
  );
}
