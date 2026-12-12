/** @fileoverview Opt-in single-block lookahead for cursor and page generators. */

/** Start one extra read before yielding, waiting for it and closing the source on early return. */
export async function* prefetchOne<T>(source:AsyncGenerator<T>):AsyncGenerator<T> {
    let next=source.next();
    try {
        for(;;){
            const item=await next;
            if(item.done) return;
            next=source.next();
            // The caller can hold the current block beyond the next promise rejection.
            void next.catch(()=>{});
            yield item.value;
        }
    } finally {
        await next.catch(()=>{});
        await source.return(undefined);
    }
}
