import { render,screen } from "@testing-library/react";
import { describe,it,expect,vi } from "vitest";
import { PanelBoundary } from "../components/PanelBoundary.tsx";

describe("isolated panel recovery",()=>{
  it("keeps the chart and sibling controls mounted after a panel chunk error",()=>{
    const spy=vi.spyOn(console,"error").mockImplementation(()=>{});
    const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
    function FailedPanel():never{throw new Error("Failed to fetch dynamically imported module: /assets/old-panel.js");}
    try{
      render(<><div>Chart remains mounted</div><PanelBoundary><FailedPanel/></PanelBoundary><button>Other tool</button></>);
      expect(screen.getByText("Chart remains mounted")).toBeTruthy();
      expect(screen.getByRole("button",{name:"Other tool"})).toBeTruthy();
      expect(screen.getByText("Panel unavailable")).toBeTruthy();
      expect(screen.getByRole("button",{name:"Save queue & reload"})).toBeTruthy();
    }finally{spy.mockRestore();warn.mockRestore();}
  });
});
