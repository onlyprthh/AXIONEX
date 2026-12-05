/** Stable slots allow duplicate symbols without sharing chart identity. */
export const CHART_PANE_KEY="axionex_chart_panes_v1";
export const PANE_LAYOUTS=[
 {id:"single",label:"1 chart",count:1,grid:"grid-cols-1 grid-rows-1"},
 {id:"two-columns",label:"2 charts · side by side",count:2,grid:"grid-cols-2 grid-rows-1"},
 {id:"two-rows",label:"2 charts · stacked",count:2,grid:"grid-cols-1 grid-rows-2"},
 {id:"three-columns",label:"3 charts · side by side",count:3,grid:"grid-cols-3 grid-rows-1"},
 {id:"three-grid",label:"3 charts · split",count:3,grid:"grid-cols-2 grid-rows-2"},
 {id:"four-grid",label:"4 charts · grid",count:4,grid:"grid-cols-2 grid-rows-2"},
] as const;
export type PaneLayoutId=typeof PANE_LAYOUTS[number]["id"];
export const paneLayout=(id:unknown)=>PANE_LAYOUTS.find(l=>l.id===id)??PANE_LAYOUTS[5];
export function normalizePaneSymbols(value:unknown,primary:string):string[]{
 const defaults=[primary,...["FX:EURUSD","FX:GBPUSD","FX:USDJPY","FX_IDC:XAUUSD"].filter(s=>s!==primary)].slice(0,4);
 const raw=Array.isArray(value)?value:[];
 return defaults.map((fallback,i)=>typeof raw[i]==="string"&&raw[i].trim()?raw[i]:fallback);
}
export function replacePaneSymbol(slots:readonly string[],index:number,symbol:string):string[]{
 return slots.map((s,i)=>i===index?symbol:s);
}
export function paneSpan(id:PaneLayoutId,index:number):string{
 return id==="three-grid"&&index===0?"col-span-2":"";
}
export type PaneRange={from:number;to:number};
export const paneViewKey=(slot:number,symbol:string,timeframe:string)=>JSON.stringify([slot,symbol,timeframe]);

/** Translate, rather than scale, the price range during a canvas drag. */
export function panPanePrice(range:{min:number;max:number},deltaY:number,pricePerPixel:number){
 const shift=deltaY*pricePerPixel;
 return {min:range.min+shift,max:range.max+shift};
}

/** Pane sync is ON by default (owner order, 6 Dec 2026): the "Sync in
    layout" Symbol/Interval toggles were removed from the "..." menu, so
    there is no UI to turn sync on — it must already be on. An explicit
    false still opts a pane out. */
export type PaneSyncOptions={symbol:boolean;interval:boolean};
export function normalizePaneSync(value:unknown):PaneSyncOptions {
 const v=value&&typeof value==="object"?value as Partial<PaneSyncOptions>:{};
 return {symbol:v.symbol!==false,interval:v.interval!==false};
}
export function effectivePaneValues<T>(slots:readonly T[],active:number,value:T,linked:boolean,count:number):T[]{
 return slots.map((previous,index)=>index===active||linked&&index<count?value:previous);
}

/** Refit only a pane that was following the latest bar and retains its default price window. */
export function shouldRefitPaneHistory(followRight:boolean, carriedTf:boolean, bars:number, fitted:{bars:number;min:number;max:number}|null, override:{min:number;max:number}|null):boolean {
 return followRight && !carriedTf && fitted!==null && bars-fitted.bars>50 && override?.min===fitted.min && override?.max===fitted.max;
}

/** Refit the default price window after the layout settles (A-037): the
 * fit was computed at a transient width — first paint before the sidebar
 * laid out, a tab return — so the visible bars, and the price window
 * that fits them, have moved since. Only while the override is still
 * the default fit; a manual pan/zoom is the user's range and is never
 * refit. A width move under 30px / 5% is layout noise, not a new view. */
export function shouldRefitOnWidthChange(
  fitted: { min: number; max: number; width: number } | null,
  override: { min: number; max: number } | null,
  width: number,
): boolean {
  if (!fitted || !override || width <= 0 || fitted.width <= 0) return false;
  if (override.min !== fitted.min || override.max !== fitted.max) return false;
  return Math.abs(width - fitted.width) > Math.max(30, fitted.width * 0.05);
}
