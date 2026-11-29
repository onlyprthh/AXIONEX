/** Preload after startup, one group at a time, without treating background
 * download failures as fatal or competing with initial candle requests. */
export function warmPanels(loaders:Array<()=>Promise<unknown>>,delay=500):()=>void{
  let cancelled=false;
  let timer:ReturnType<typeof setTimeout>;
  const next=(index:number)=>{
    if(cancelled||index>=loaders.length)return;
    timer=setTimeout(()=>{if(!cancelled)void loaders[index]!().catch(()=>undefined).then(()=>next(index+1));},index===0?delay:120);
  };
  next(0);
  return ()=>{cancelled=true;clearTimeout(timer);};
}
