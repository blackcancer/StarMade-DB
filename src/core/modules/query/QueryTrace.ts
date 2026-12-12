/** @fileoverview Per-module asynchronous query accounting without retaining SQL or parameters. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID, createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { ConfigurationError } from '../../errors.js';

/** Lifecycle channel for positional parameterized queries inside a trace. */
const events = channel('starmade-db.query');

/** Estimate scalar payload bytes without serializing row contents or retaining the result. */
function payloadBytes(rows:unknown[][]) {
    let bytes=0;
    for(const row of rows)for(const value of row){
        if(value==null)continue;
        if(ArrayBuffer.isView(value))bytes+=value.byteLength;
        else if(typeof value==='string')bytes+=Buffer.byteLength(value);
        else bytes+=typeof value==='boolean'?1:8;
    }
    return bytes;
}

/** Counters belonging to one callback, including parallel child operations. */
class Trace {
    /** Unique operation identifier shared by all child queries. */
    readonly traceId = randomUUID();
    /** Query template fingerprints, never raw values. */
    readonly seen = new Set<string>();
    /** Completed call durations, bounded by the query budget. */
    readonly times: number[] = [];
    /** Total attempts admitted. */
    queries = 0;
    /** Total rows returned. */
    rows = 0;
    /** Estimated result payload size, excluding object and protocol overhead. */
    bytes = 0;
    /** Time spent creating projected SDK objects. */
    mappingMs = 0;
    /** Cumulative driver time. */
    jdbcMs = 0;
    /** Cumulative acquisition time. */
    poolMs = 0;

    /** Set an upper bound before starting the first query. */
    constructor(/** Maximum number of admitted statements. */ readonly budget: number) {}

    /** Admit a statement before preparation, emitting only an ordinal. */
    begin(sql: string) {
        if (this.queries >= this.budget) throw new ConfigurationError('Query budget exhausted');
        const ordinal = ++this.queries;
        this.seen.add(createHash('sha256').update(sql).digest('hex'));
        events.publish({ traceId: this.traceId, ordinal, phase: 'start' });
        const start = performance.now();
        return (data:unknown[][], jdbcMs:number, poolMs:number, failed:boolean, reader?:string) => {
            const rows=data.length;
            const bytes=payloadBytes(data);
            this.bytes+=bytes;
            const elapsedMs = performance.now() - start;
            this.times.push(elapsedMs);
            this.rows += rows;
            this.jdbcMs += jdbcMs;
            this.poolMs += poolMs;
            events.publish({ traceId: this.traceId, ordinal, phase: 'end', rows, bytes, reader, jdbcMs, poolMs, elapsedMs, failed });
        };
    }
}

/** Isolate concurrent traces on one parameterized module. */
export class QueryTrace {
    /** Operation-local state, unset outside an explicit trace. */
    readonly context = new AsyncLocalStorage<Trace>();

    /** Collect nearest-rank percentiles and process metrics until the callback settles. */
    async run<T>(task: () => Promise<T>, budget = 10000) {
        if (!Number.isSafeInteger(budget) || budget < 0 || budget > 10000) throw new ConfigurationError('Invalid query budget');
        const state = new Trace(budget);
        const delay = monitorEventLoopDelay();
        delay.enable();
        const start = performance.now();
        try {
            const value = await this.context.run(state, task);
            const {traceId, queries, rows, bytes, mappingMs, jdbcMs, poolMs, times} = state;
            times.sort((a,b) => a-b);
            const percentile = (fraction: number) => times[Math.ceil(times.length * fraction) - 1] ?? 0;
            return { value, traceId, queries, rows, bytes, mappingMs, jdbcMs, poolMs, duplicates: queries - state.seen.size,
                p50Ms: percentile(.5), p95Ms: percentile(.95), elapsedMs: performance.now() - start,
                rssBytes: process.memoryUsage.rss(), maxLoopDelayMs: delay.max / 1e6 };
        } finally { delay.disable(); }
    }
}
