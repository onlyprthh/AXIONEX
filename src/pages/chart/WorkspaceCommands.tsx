import { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { Modal } from "./ui.tsx";
export interface WorkspaceCommand {
  id: string; title: string; group: string; hint?: string; keywords?: string; disabled?: boolean; run: () => void;
}
export function WorkspaceCommands({ open, onClose, commands }: { open: boolean; onClose: () => void; commands: WorkspaceCommand[] }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const resultList = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);
  const results = useMemo(() => commands.filter(c => (c.title + " " + c.group + " " + (c.keywords ?? "")).toLowerCase().includes(query.trim().toLowerCase())), [commands, query]);
  const index = Math.min(selected, Math.max(0, results.length - 1));
  useEffect(() => { resultList.current?.querySelector<HTMLElement>('[data-selected="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [index, query]);
  const execute = (command?: WorkspaceCommand) => { if (!command || command.disabled) return; onClose(); command.run(); };
  return <Modal open={open} title="Workspace commands" onClose={onClose} width={540}>
    <div className="nexus-command-palette">
      <div className="nexus-palette-search"><Search size={18}/><input ref={input} aria-label="Search workspace commands" placeholder="Find an action…" value={query} onChange={e => { setQuery(e.target.value); setSelected(0); }} onKeyDown={e => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setSelected(Math.max(0, Math.min(results.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)))); }
        else if (e.key === "Enter") { e.preventDefault(); execute(results[index]); }
      }}/></div>
      <div ref={resultList} className="nexus-palette-results" aria-label="Available commands">
        {results.length === 0 && <p className="nexus-palette-empty">No matching commands.</p>}
        {results.map((c, i) => <button key={c.id} type="button" disabled={c.disabled} data-selected={i === index} onMouseEnter={() => setSelected(i)} onClick={() => execute(c)}>
          <span><small>{c.group}</small><strong>{c.title}</strong></span>{c.hint && <kbd>{c.hint}</kbd>}
        </button>)}
      </div>
      <div className="nexus-palette-footer">↑ ↓ Navigate · Enter Run · Esc Close</div>
    </div>
  </Modal>;
}
