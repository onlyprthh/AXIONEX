import { Component, Suspense, type ReactNode } from "react";
import { isChunkLoadError } from "../lib/chunk-recovery.ts";

type Props={children:ReactNode;fallback?:ReactNode};
class PanelErrorBoundary extends Component<{children:ReactNode},{error:Error|null}>{
  state:{error:Error|null}={error:null};
  static getDerivedStateFromError(error:Error){return {error};}
  componentDidCatch(error:Error){console.warn("[Panel] Isolated panel failure",error);}
  render(){
    if(!this.state.error)return this.props.children;
    return <div role="alert" className="pointer-events-auto rounded-md border border-border bg-card p-3 text-sm text-foreground shadow-lg" style={{position:"relative",zIndex:30}}>
      <p className="font-medium">Panel unavailable</p>
      <p className="mt-1 text-xs text-muted-foreground">{isChunkLoadError(this.state.error)?"This tab could not load a panel from its current build. The chart is still running.":"This panel encountered an error. The chart is still running."}</p>
      <div className="mt-2 flex gap-2"><button type="button" className="rounded border border-border px-2 py-1" onClick={()=>{window.dispatchEvent(new Event("nexus-workspace-flush"));window.location.reload();}}>Save queue &amp; reload</button>{!isChunkLoadError(this.state.error)&&<button type="button" className="rounded border border-border px-2 py-1" onClick={()=>this.setState({error:null})}>Retry panel</button>}</div>
    </div>;
  }
}
export function PanelBoundary({children,fallback}:Props){
  return <PanelErrorBoundary><Suspense fallback={fallback??<div role="status" className="pointer-events-none absolute top-8 right-3 z-20 rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground shadow">Opening panel…</div>}>{children}</Suspense></PanelErrorBoundary>;
}
