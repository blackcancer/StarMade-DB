# Performance measurements

The benchmark compares commit `d338385` with the integration of grouped reads,
the JDBC cursor, batch writes, and the pool wait queue. Both processes use
StarMade-Decoder 2.2.0, Node.js 20.20.2, OpenJDK 24.0.2, and the same HSQLDB
driver. The workload combines the repository fixture with an indexed
synthetic table of 20,000 rows. The measurements exclude two warm-up
iterations. Each process contributes one cold-start measurement. The p95
estimates for small samples are indicative.

| Operation | Before p50 / p95 (ms) | After p50 / p95 (ms) | p50 speedup |
| --- | ---: | ---: | ---: |
| Cold start | 2,702.861 | 2,836.574 | 0.95× |
| Entity read, warm cache | 0.020 / 0.047 | 0.020 / 0.076 | 1.02× |
| Entity read, uncached | 10.896 / 15.034 | 7.312 / 12.710 | 1.49× |
| Read 190 complete entities | 1,235.554 / 1,269.309 | 29.228 / 40.543 | 42.27× |
| Acquire and release a connection | 2.253 / 3.090 | 0.279 / 1.401 | 8.07× |
| Empty transaction | 3.642 / 5.104 | 1.997 / 7.101 | 1.82× |
| Full scan of 20,000 rows | 1,332.632 / 1,499.346 | 85.245 / 175.009 | 15.63× |
| First 1,000-row page of 20,000 rows | 1,385.671 / 1,482.069 | 18.786 / 22.566 | 73.76× |
| 250 reads, concurrency of 4 | 3,479.061 / 3,514.396 | 409.552 / 469.892 | 8.49× |
| 250 transactional writes | 149.304 / 194.018 | 16.629 / 27.225 | 8.98× |
| 100 concurrent allocations from one sequence | 2,164.336 / 2,185.955 | 651.563 / 805.689 | 3.32× |
| Schema analysis, cleared cache | 1,937.360 / 2,142.453 | 1,641.673 / 1,716.999 | 1.18× |
| Schema analysis, warm cache | 0.765 / 1.024 | 0.684 / 0.924 | 1.12× |
| JSON schema report | 45.567 / 49.844 | 40.746 / 46.252 | 1.12× |

Both runs use the Node.js APIs in this repository. The grouped read is
compared with 190 uncached `findById` calls, and native batching is compared
with `TransactionContext.executeBatch` inside a transaction. The benchmarks
verify order, page contents, and counts after the writes commit. The
first-page measurement stops after 1,000 rows. Both runs use the same schema
analysis options and time writing the JSON report to disk.

JVM and JDBC initialization accounts for most of the startup time on this
installation. More runs are needed to quantify the differences in startup
and warm-cache reads. The 100× target remains open for all operations. The
initial prototype reached 229× on the first page by using a specialized
reader directly. The integrated API incurs the cost of validation, JDBC
metadata, and generic type conversion.

When designing workloads, measure first-page latency, overall throughput,
cold and cached reads, pool contention, and transaction latency separately.
Apply the same freshness and precision requirements to each run.

## ID allocation

The first full run exposed contention on conditional updates to the same
sequence. The controller now queues individual allocations per sequence and
uses the conditional database update to coordinate across controllers or
processes. The test still requires 100 distinct, contiguous IDs, a final
value of 100, and a runtime under five seconds.

JVM-side prepared statement caching and changes to the startup lifecycle
remain candidates for investigation. The measured latency gains use the
existing freshness guarantees. Other optimizations would require changes
to those guarantees or reuse of a running process.

## Reproduction

Build the baseline and candidate checkouts with the same JDK and provide the
same StarMade-Decoder version to both. Set `HSQLDB_JAR` and the JDK library path
needed by the local JDBC bridge. Run one checkout at a time from the candidate:

```sh
node tools/benchmark-jdbc.mjs /path/to/baseline
node tools/benchmark-jdbc.mjs /path/to/candidate
```

Each run writes JSON timing records to standard output and destroys its copy
of the fixture after the last operation.
