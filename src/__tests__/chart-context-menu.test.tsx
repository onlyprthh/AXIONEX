import {cleanup,fireEvent,render,screen} from "@testing-library/react";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {afterEach,describe,expect,it,vi} from "vitest";
import {ChartContextMenu} from "../pages/trading/ChartContextMenu.tsx";
afterEach(cleanup);
function setup(drawingsCount=3,lockedDrawingsCount=1,indicatorsCount=2){
  const alert=vi.fn(),clear=vi.fn(),indicators=vi.fn(),close=vi.fn();
  render(<ChartContextMenu x={100} y={100} price={1.12004} pipDigits={5} symbol="FX:EURUSD" drawingsCount={drawingsCount} lockedDrawingsCount={lockedDrawingsCount} indicatorsCount={indicatorsCount} onClose={close} onCopyPrice={vi.fn()} onOpenSettings={vi.fn()} onAddAlert={alert} onRemoveAllDrawings={clear} onClearIndicators={indicators}/>);
  return {alert,clear,indicators,close};
}
function setupFull(){
  const close=vi.fn(),quick=vi.fn(),alert=vi.fn(),reset=vi.fn();
  render(<ChartContextMenu x={100} y={100} price={65168.05} pipDigits={2} symbol="FX:BTCUSD" tick={{bid:65168.00,ask:65168.10}} drawingsCount={2} indicatorsCount={1} onClose={close} onCopyPrice={vi.fn()} onOpenSettings={vi.fn()} onAddAlert={alert} onQuickOrder={quick} onRemoveAllDrawings={vi.fn()} onClearIndicators={vi.fn()} onResetView={reset}/>);
  return {close,quick,alert,reset};
}
describe("chart context menu",()=>{
  it("routes the exact clicked price to the shared alert callback and removes obsolete items",()=>{
    const f=setup();
    fireEvent.click(screen.getByRole("button",{name:/Add alert on EURUSD at 1.12004/}));
    expect(f.alert).toHaveBeenCalledWith(1.12004);
    expect(f.close).toHaveBeenCalled();
    for(const label of ["Lock vertical cursor line by time","Table view","Object tree"]) expect(screen.queryByText(label)).toBeNull();
  });
  it("removes drawings and indicators together without removing locked drawings by default",()=>{
    const f=setup();
    fireEvent.click(screen.getByRole("button",{name:"Remove 2 drawings & 2 indicators"}));
    expect(f.clear).toHaveBeenCalledWith(false);
    expect(f.indicators).toHaveBeenCalledTimes(1);
  });
  it("includes locked drawings only when explicitly enabled",()=>{
    const f=setup();
    fireEvent.click(screen.getByRole("checkbox",{name:"Include locked drawings"}));
    fireEvent.click(screen.getByRole("button",{name:"Remove 3 drawings"}));
    expect(f.clear).toHaveBeenCalledWith(true);
    expect(f.indicators).not.toHaveBeenCalled();
  });
  it("hides the remove rows when nothing can be removed, instead of showing disabled zero-count rows",()=>{
    setup(0,0,0);
    for(const label of ["Remove 0 drawings","Remove 0 indicators","Remove 0 drawings & 0 indicators"]) expect(screen.queryByRole("button",{name:label})).toBeNull();
  });
  it("disables Paste when the drawing clipboard is empty and enables it when a copy exists",()=>{
    const { rerender } = render(<ChartContextMenu x={100} y={100} price={1.12004} pipDigits={5} symbol="FX:EURUSD" drawingsCount={2} indicatorsCount={1} canPaste={false} onClose={vi.fn()} onCopyPrice={vi.fn()} onOpenSettings={vi.fn()} />);
    expect((screen.getByRole("button",{name:"Paste Ctrl + V"}) as HTMLButtonElement).disabled).toBe(true);
    rerender(<ChartContextMenu x={100} y={100} price={1.12004} pipDigits={5} symbol="FX:EURUSD" drawingsCount={2} indicatorsCount={1} canPaste onClose={vi.fn()} onCopyPrice={vi.fn()} onOpenSettings={vi.fn()} />);
    expect((screen.getByRole("button",{name:"Paste Ctrl + V"}) as HTMLButtonElement).disabled).toBe(false);
  });
  it("shares the Settings panel's glass surface instead of the solid popover background (A-047)",()=>{
    setup();
    const menu=screen.getByRole("menu",{name:"Chart actions"});
    expect(menu).toHaveClass("nexus-chart-context-menu");
    expect(menu.className).not.toContain("bg-popover");
    // The shared surface rule must give the menu the exact same background
    // and edge tokens as the Settings panel — not a second hard-coded colour.
    const css=readFileSync(resolve(process.cwd(),"src/styles/app.css"),"utf8");
    const rule=css.match(/\.opencharts\.nexus-hosted \.nexus-chart-context-menu\{[^}]*\}/);
    expect(rule).not.toBeNull();
    expect(rule![0]).toContain("background:var(--settings-shell)");
    expect(rule![0]).toContain("border:1px solid var(--settings-edge)");
  });
  it("renders every menu item and the trade actions still fire",()=>{
    const f=setupFull();
    // Exact accessible names: several items carry a keyboard-shortcut suffix
    // ("Reset chart view Alt + R"), so anchored label-only regexes fail.
    // Exact strings keep "Remove 2 drawings" distinct from the combined
    // "Remove 2 drawings & 1 indicator" item.
    for(const label of ["Reset chart view Alt + R","Copy price 65168.05","Paste Ctrl + V","Add alert on BTCUSD at 65168.05… Alt + A","Buy 1 BTCUSD @ 65168.05 limit Alt + Shift + B","Sell 1 BTCUSD @ 65168.05 limit","Add order on BTCUSD at 65168.05… Shift + T","Remove 2 drawings","Remove 1 indicator","Remove 2 drawings & 1 indicator","Settings…"]) {
      expect(screen.getByRole("button",{name:label})).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button",{name:/Buy 1 BTCUSD @ 65168.05 limit/}));
    expect(f.quick).toHaveBeenCalledWith("BUY","LIMIT",65168.05);
    fireEvent.click(screen.getByRole("button",{name:/Sell 1 BTCUSD @ 65168.05 limit/}));
    expect(f.quick).toHaveBeenCalledWith("SELL","LIMIT",65168.05);
    fireEvent.click(screen.getByRole("button",{name:"Reset chart view Alt + R"}));
    expect(f.reset).toHaveBeenCalledTimes(1);
  });
});
