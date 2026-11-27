import { useEffect, useId, useRef, useState } from "react";
import { Search } from "lucide-react";
import { Modal } from "./ui.tsx";

export interface WorkspaceCommand {
  id: string;
  title: string;
  group: string;
  hint?: string;
  keywords?: string;
  disabled?: boolean;
  run: () => void;
}

export function WorkspaceCommands({ open, onClose, commands }: { open: boolean; onClose: () => void; commands: WorkspaceCommand[] }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string>();
  const listId = useId();
  const resultList = useRef<HTMLDivElement>(null);
  const search = query.trim().toLowerCase();
  const results = commands.filter(command => `${command.title} ${command.group} ${command.keywords ?? ""}`.toLowerCase().includes(search));
  const enabled = results.filter(command => !command.disabled);
  const active = enabled.find(command => command.id === selected) ?? enabled[0];

  useEffect(() => {
    resultList.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [active?.id]);

  const execute = (command?: WorkspaceCommand) => {
    if (!command || command.disabled) return;
    onClose();
    command.run();
  };

  return (
    <Modal open={open} title="Workspace commands" onClose={onClose} width={540} manageFocus>
      <div className="nexus-command-palette">
        <div className="nexus-palette-search">
          <Search size={18} aria-hidden="true" />
          <input
            data-autofocus
            role="combobox"
            aria-label="Search workspace commands"
            aria-controls={listId}
            aria-expanded="true"
            aria-activedescendant={active ? `${listId}-${active.id}` : undefined}
            autoComplete="off"
            placeholder="Find an action…"
            value={query}
            onChange={event => { setQuery(event.target.value); setSelected(undefined); }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                const index = enabled.findIndex(command => command.id === active?.id);
                setSelected(enabled[Math.max(0, Math.min(enabled.length - 1, index + step))]?.id);
              } else if (event.key === "Enter") {
                event.preventDefault();
                execute(active);
              }
            }}
          />
        </div>
        <div ref={resultList} id={listId} className="nexus-palette-results" role="listbox" aria-label="Available commands">
          {results.map(command => (
            <button key={command.id} id={`${listId}-${command.id}`} type="button" role="option" tabIndex={-1}
              aria-selected={active?.id === command.id} aria-disabled={command.disabled || undefined}
              disabled={command.disabled} onPointerMove={() => { if (!command.disabled) setSelected(command.id); }}
              onMouseDown={event => event.preventDefault()} onClick={() => execute(command)}>
              <span><small>{command.group}</small><strong>{command.title}</strong></span>
              {command.hint && <kbd>{command.hint}</kbd>}
            </button>
          ))}
        </div>
        {results.length === 0 && <p className="nexus-palette-empty" role="status">No matching commands.</p>}
        <div className="nexus-palette-footer">↑ ↓ Navigate · Enter Run · Esc Close</div>
      </div>
    </Modal>
  );
}
