import { describe, expect, it } from "vitest";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

const ray: DrawingLine = {id:"ray",type:"horzray",price:1.2,time:1000,color:"#101010",points:[{time:1000,price:1.2}]};
describe("Horizontal ray price axis label",()=>{
  it("honors the toggle in normal and selected states, including legacy anchors",()=>{
    const primitive = new DrawingsPrimitive();
    primitive.setDrawings([ray]);
    expect(primitive.priceAxisViews()).toHaveLength(1);
    primitive.setDrawings([{...ray,showPriceLabels:false}]);
    expect(primitive.priceAxisViews()).toHaveLength(0);
    primitive.setSelected([ray.id]);
    expect(primitive.priceAxisViews()).toHaveLength(0);
    primitive.setDrawings([{...ray,showPriceLabels:true,points:undefined}]);
    expect(primitive.priceAxisViews()).toHaveLength(1);
  });
});
