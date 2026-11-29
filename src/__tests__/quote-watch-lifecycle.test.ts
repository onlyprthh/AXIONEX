import { afterEach, describe, expect, it, vi } from "vitest";
import { createQuoteWatchLifecycle, type QuoteWatch } from "../../server/quote-watch-lifecycle.js";

const pending = <T,>() => {
  let resolve!: (value:T)=>void;
  const promise=new Promise<T>(r=>{resolve=r;});
  return {promise,resolve};
};
const watch = (): QuoteWatch => ({stop:vi.fn(async()=>undefined),closed:new Promise(()=>undefined)});
afterEach(()=>vi.useRealTimers());

describe("single-flight quote watcher",()=>{
  it("stops an obsolete pending watcher before opening the new union",async()=>{
    vi.useFakeTimers();
    const first=pending<QuoteWatch>(), a=watch(), b=watch();
    const open=vi.fn<(symbols:string[], current:()=>boolean)=>Promise<QuoteWatch>>()
      .mockReturnValueOnce(first.promise).mockResolvedValueOnce(b);
    const lifecycle=createQuoteWatchLifecycle(open,vi.fn());
    lifecycle.setSymbols(["A"]);
    await vi.advanceTimersByTimeAsync(150);
    const current=open.mock.calls[0]![1];
    lifecycle.setSymbols(["B","B"]);
    await vi.advanceTimersByTimeAsync(150);
    expect(open).toHaveBeenCalledTimes(1);
    expect(current()).toBe(false);
    first.resolve(a);
    await vi.advanceTimersByTimeAsync(150);
    expect(a.stop).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[1]?.[0]).toEqual(["B"]);
    lifecycle.setSymbols([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(b.stop).toHaveBeenCalledTimes(1);
  });
  it("disposes a late subscription when every listener has gone",async()=>{
    vi.useFakeTimers();
    const first=pending<QuoteWatch>(), a=watch();
    const open=vi.fn(()=>first.promise);
    const lifecycle=createQuoteWatchLifecycle(open,vi.fn());
    lifecycle.setSymbols(["A"]);
    await vi.advanceTimersByTimeAsync(150);
    lifecycle.setSymbols([]);
    await vi.advanceTimersByTimeAsync(0);
    first.resolve(a);
    await vi.advanceTimersByTimeAsync(5000);
    expect(a.stop).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
  });
  it("retires callbacks from a closed watcher before retrying the same symbols",async()=>{
    vi.useFakeTimers();
    const closed=pending<void>();
    const first={...watch(),closed:closed.promise}, second=watch();
    const open=vi.fn<(symbols:string[], current:()=>boolean)=>Promise<QuoteWatch>>()
      .mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const lifecycle=createQuoteWatchLifecycle(open,vi.fn());
    lifecycle.setSymbols(["A"]);
    await vi.advanceTimersByTimeAsync(150);
    const oldCurrent=open.mock.calls[0]![1];
    closed.resolve(undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(oldCurrent()).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[1]![1]()).toBe(true);
    lifecycle.setSymbols([]);
    await vi.advanceTimersByTimeAsync(0);
  });
  it("retires rejected attempts and does not accept their late callbacks after retry",async()=>{
    vi.useFakeTimers();
    const a=watch();
    const open=vi.fn<(symbols:string[], current:()=>boolean)=>Promise<QuoteWatch>>()
      .mockRejectedValueOnce(new Error("partial open")).mockResolvedValueOnce(a);
    const lifecycle=createQuoteWatchLifecycle(open,vi.fn());
    lifecycle.setSymbols(["A"]);
    await vi.advanceTimersByTimeAsync(150);
    const failedCurrent=open.mock.calls[0]![1];
    expect(failedCurrent()).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(open).toHaveBeenCalledTimes(2);
    expect(failedCurrent()).toBe(false);
    expect(open.mock.calls[1]![1]()).toBe(true);
    lifecycle.setSymbols([]);
    await vi.advanceTimersByTimeAsync(0);
  });
  it("does not delay a new desired set behind a superseded failed open",async()=>{
    vi.useFakeTimers();
    let reject!: (reason: Error)=>void;
    const failed=new Promise<QuoteWatch>((_resolve,r)=>{reject=r;});
    const a=watch();
    const open=vi.fn<(symbols:string[], current:()=>boolean)=>Promise<QuoteWatch>>()
      .mockReturnValueOnce(failed).mockResolvedValueOnce(a);
    const lifecycle=createQuoteWatchLifecycle(open,vi.fn());
    lifecycle.setSymbols(["A"]);
    await vi.advanceTimersByTimeAsync(150);
    lifecycle.setSymbols(["B"]);
    reject(new Error("obsolete open"));
    await vi.advanceTimersByTimeAsync(150);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[1]![0]).toEqual(["B"]);
    expect(open.mock.calls[1]![1]()).toBe(true);
    lifecycle.setSymbols([]);
    await vi.advanceTimersByTimeAsync(0);
  });
  it("aborts a superseded provider startup immediately and opens the new symbol set", async () => {
    vi.useFakeTimers();
    const next = watch();
    const open = vi.fn<(symbols: string[], current: () => boolean, signal: AbortSignal) => Promise<QuoteWatch>>()
      .mockImplementationOnce((_symbols, _current, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }))
      .mockResolvedValueOnce(next);
    const error = vi.fn();
    const lifecycle = createQuoteWatchLifecycle(open, error);
    lifecycle.setSymbols(["A"]);
    await vi.advanceTimersByTimeAsync(150);
    const firstSignal = open.mock.calls[0]![2];
    expect(firstSignal.aborted).toBe(false);
    lifecycle.setSymbols(["B"]);
    expect(firstSignal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(150);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[1]![0]).toEqual(["B"]);
    expect(error).not.toHaveBeenCalled();
    lifecycle.setSymbols([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(next.stop).toHaveBeenCalledTimes(1);
  });
  it("retries failures without overlapping and cancels retries after last listener",async()=>{
    vi.useFakeTimers();
    const a=watch();
    const open=vi.fn<()=>Promise<QuoteWatch>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(a);
    const error=vi.fn();
    const lifecycle=createQuoteWatchLifecycle(open,error);
    lifecycle.setSymbols(["A"]);
    await vi.advanceTimersByTimeAsync(150);
    expect(error).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(open).toHaveBeenCalledTimes(2);
    lifecycle.setSymbols([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(a.stop).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10000);
    expect(open).toHaveBeenCalledTimes(2);
  });
});
