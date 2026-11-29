/** Size-aware transport batching. Limits are per request, never per chart.
 * Account for JSON being escaped again when placed in the durable outbox.
 * Oversized singletons are emitted separately, allowing the caller to
 * report storage failure rather than silently drop an item. */
export function* drawingBatches<T>(rows:Iterable<T>,maxEncodedChars=96_000,maxRows=256):Generator<T[]> {
  let batch:T[]=[];let size=2;
  for(const row of rows){
    const cost=JSON.stringify(row).length+320;
    if(batch.length&&(size+cost>maxEncodedChars||batch.length>=maxRows)){
      yield batch;batch=[];size=2;
    }
    batch.push(row);size+=cost;
  }
  if(batch.length)yield batch;
}
