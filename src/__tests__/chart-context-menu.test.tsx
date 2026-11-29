import {cleanup,fireEvent,render,screen} from "@testing-library/react";
import {afterEach,describe,expect,it,vi} from "vitest";
import {ChartContextMenu} from "../pages/trading/ChartContextMenu.tsx";
afterEach(cleanup);
function setup(drawingsCount=3,lockedDrawingsCount=1,indicatorsCount=2){
  const alert=vi.fn(),clear=vi.fn(),indicators=vi.fn(),close=vi.fn();
  render(<ChartContextMenu x={100} y={100} price={1.12004} pipDigits={5} symbol="FX:EURUSD" drawingsCount={drawingsCount} lockedDrawingsCount={lockedDrawingsCount} indicatorsCount={indicatorsCount} onClose={close} onCopyPrice={vi.fn()} onOpenSettings={vi.fn()} onAddAlert={alert} onRemoveAllDrawings={clear} onClearIndicators={indicators}/>);
  return {alert,clear,indicators,close};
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
  it("shows all three disabled actions when nothing can be removed",()=>{
    setup(0,0,0);
    for(const label of ["Remove 0 drawings","Remove 0 indicators","Remove 0 drawings & 0 indicators"]) expect((screen.getByRole("button",{name:label}) as HTMLButtonElement).disabled).toBe(true);
  });
});
