# Performance measurements

## Extended SDK checks on 12 December 2026

These local runs followed coverage on Node 20.20.2, OpenJDK 24, java
0.18.0, HSQLDB 2.3.4 and Decoder 2.5.0. The comparison below uses the
development build saved before the latest changes. The separate release
comparison uses v2.1.0. Rebuild both checkouts with the same dependencies.

### Projection and transport

Run `node tools/benchmark-extended.mjs <built-tree>` in a fresh process
for each version, starting with the older build. Both builds need the
disposable world helper. Each row uses 15 timed operations after three
warmups. The script verifies results outside the timer. Peak RSS is the
cumulative high-water mark at that point in the process, including
fixture setup and serialization. It cannot isolate one query's footprint.

| Operation | Previous / current median ms | Ratio | Previous / current JSON bytes | Previous / current peak KiB |
|---|---:|---:|---:|---:|
| page | 15.001 / 17.797 | 0.84× | 22,013 / 22,013 | 264,584 / 263,552 |
| fleet | 23.346 / 29.679 | 0.79× | 952 / 471 | 286,344 / 288,128 |
| statistics | 5.931 / 7.740 | 0.77× | 51 / 51 | 287,624 / 291,584 |
| wide | 27.590 / 34.499 | 0.80× | 12,147,985 / 12,147,985 | 688,608 / 728,204 |

All four medians increased in this run. The new options trade additional
work for bounded frames, projection controls or fewer statements. No
general latency improvement was demonstrated for these four workloads.
The page projects two visible fields for 1,000 entities. The fleet
comparison deliberately changes the contract. The first fleet has 4,002
members. The earlier summary returns five and none for the second fleet.
The selected projection returns five and one, including the second
fleet's shared entity. It can require another round trip. Statistics
compare three direct scalar queries on a held connection with one SDK
query on 4,002 entities. The wide stream checks all 4,000 ordered IDs
around a 1,100,000-byte binary cell. A separate oversized text result
must fail at the 16 MiB ceiling. The limit bounds frame size only.

### Native inserts and report publishing

Run `node tools/benchmark-inserts.mjs` to alternate chunk sizes 1 and
100, with one warmup and seven measured pairs of 250 inserts. Both use
one transaction per sample. Medians were 180.91 and 52.08 ms
(3.47×). Independent SQL verified every value after commit. A cancelled
second insert rolled back the first.

Run `node tools/benchmark-report.mjs eager` and repeat with
`incremental` in a fresh process. For 100,000 records the files matched
by SHA-256 and parsed content (22,488,891 bytes). Peak RSS before
verification went from 192,080 to 67,456 KiB.
Elapsed time was 402.85 and 465.01 ms in this
single pair. Simulated ENOSPC on the second flush preserved the old file
and left no temporary sibling.

### Cache pressure

Run `node tools/benchmark-recency.mjs <previous-tree> .` for the
4,096-entry LRU test. Seven alternating pairs after warmup each contain
400 hits followed by admissions. Median run p50 fell from 0.339146 to
0.005019 ms (67.57×). Median run p95 fell from 0.560912 to 0.007890 ms.
These ratios apply to this eviction pattern only.

Run `node --expose-gc tools/benchmark-cache-memory.mjs` for 1,024 entries
with distinct 8 KiB buffers. Payload estimates include view lengths,
keys and scalar values. They exclude JS container overhead. GC and
allocator reuse affect memory deltas.

| Shape | Estimated bytes | External delta | Heap delta |
|---|---:|---:|---:|
| binary | 8,388,608 | 8,388,648 | 583,624 |
| map | 8,396,800 | 8,388,608 | 762,384 |
| model | 8,423,080 | 8,388,608 | 665,712 |

### Release comparison after the extended checks

The candidate ran first. Both versions used the same runner, benchmark
script and Decoder revision. Ratios above one indicate lower median time.
Startup is a single sample. See the [method](#benchmark-integrity).

| Operation | Samples | Base p50 / p95 / MAD ms | Candidate p50 / p95 / MAD ms | Median ratio |
|---|---:|---:|---:|---:|
| startup | 1 | 2900.8457 / — / — | 2752.1801 / — / — | 1.05× |
| entity_cached | 100 | 0.0182 / 0.0439 / 0.0023 | 0.0310 / 0.0739 / 0.0027 | 0.59× |
| entity_uncached | 100 | 7.5635 / 13.4159 / 1.3748 | 6.8990 / 16.3690 / 1.1577 | 1.10× |
| entity_lookup_190 | 7 | 36.2093 / 53.6019 / 4.0003 | 31.4616 / 36.1563 / 1.6885 | 1.15× |
| reserve_release | 100 | 0.2906 / 1.8469 / 0.0534 | 0.3203 / 1.3339 / 0.0751 | 0.91× |
| transaction_empty | 30 | 1.5458 / 7.7766 / 0.3080 | 1.8992 / 3.7079 / 0.2714 | 0.81× |
| full_scan_20k | 9 | 86.4014 / 135.8816 / 12.9366 | 91.3488 / 126.7721 / 25.7227 | 0.95× |
| stream_first_1k | 9 | 18.7761 / 22.9663 / 1.8315 | 17.6898 / 24.6637 / 2.5003 | 1.06× |
| concurrent_reads_4 | 7 | 432.4431 / 477.6482 / 10.3233 | 403.4081 / 466.7839 / 35.1944 | 1.07× |
| transaction_write_250 | 9 | 22.3667 / 32.2696 / 0.9481 | 18.4270 / 23.6464 / 1.3294 | 1.21× |
| allocate_100_ids | 5 | 527.5310 / 634.8393 / 31.1262 | 355.1561 / 358.5318 / 3.3757 | 1.49× |
| reserve_100_ids | 5 | 5.3053 / 6.1139 / 0.5241 | 3.5003 / 3.7991 / 0.0598 | 1.52× |
| schema_cold | 5 | 1751.3856 / 1889.2081 / 84.8819 | 1868.6031 / 2522.9422 / 165.7684 | 0.94× |
| schema_warm | 50 | 0.7890 / 0.9821 / 0.0380 | 0.9271 / 1.6599 / 0.1873 | 0.85× |
| schema_report_json | 9 | 48.7283 / 68.2895 / 6.3158 | 56.4991 / 65.7772 / 6.8116 | 0.86× |

## JDBC comparison after the bridge update (12 December 2026)

The working tree ran first, followed by v2.1.0 source at c387573. Both
used Node 20.20.2, java 0.18.0, OpenJDK 24, HSQLDB 2.3.4 and Decoder
2.5.0 at 969aff6. Coverage and install probes had finished. See
[benchmark integrity](#benchmark-integrity) for the calculation.
Ratios above one indicate a lower candidate median.

| Operation | Samples | Base p50 / p95 / MAD ms | Candidate p50 / p95 / MAD ms | Median ratio |
|---|---:|---:|---:|---:|
| startup | 1 | 2806.2229 / — / — | 2892.2705 / — / — | 0.97× |
| entity_cached | 100 | 0.0171 / 0.0505 / 0.0008 | 0.0168 / 0.0455 / 0.0015 | 1.02× |
| entity_uncached | 100 | 7.6400 / 13.6214 / 1.3351 | 7.0788 / 13.2362 / 1.3968 | 1.08× |
| entity_lookup_190 | 7 | 36.7215 / 41.8978 / 3.8190 | 32.6309 / 37.4796 / 3.3270 | 1.13× |
| reserve_release | 100 | 0.2877 / 2.3854 / 0.0495 | 0.3696 / 1.3237 / 0.0956 | 0.78× |
| transaction_empty | 30 | 1.7535 / 4.2991 / 0.2824 | 1.5095 / 3.5207 / 0.1816 | 1.16× |
| full_scan_20k | 9 | 95.1158 / 170.6214 / 11.0671 | 70.9245 / 107.3250 / 10.8440 | 1.34× |
| stream_first_1k | 9 | 16.9179 / 24.3978 / 0.8139 | 12.3933 / 15.6076 / 0.6710 | 1.37× |
| concurrent_reads_4 | 7 | 446.1128 / 514.1384 / 50.5647 | 388.8452 / 439.5113 / 15.1963 | 1.15× |
| transaction_write_250 | 9 | 20.8449 / 23.5996 / 2.7547 | 19.0115 / 23.2599 / 1.9774 | 1.10× |
| allocate_100_ids | 5 | 495.1033 / 543.5417 / 47.9975 | 508.3752 / 582.3735 / 49.4111 | 0.97× |
| reserve_100_ids | 5 | 4.1317 / 5.7203 / 0.1558 | 2.9183 / 5.8529 / 0.0872 | 1.42× |
| schema_cold | 5 | 1825.7679 / 1860.9098 / 35.1419 | 1755.1316 / 2002.7091 / 42.8462 | 1.04× |
| schema_warm | 50 | 0.8484 / 1.1788 / 0.0789 | 0.6752 / 0.9536 / 0.0451 | 1.26× |
| schema_report_json | 9 | 48.2113 / 67.0219 / 5.3947 | 56.9715 / 78.3349 / 17.8828 | 0.85× |

Eleven medians improved. Startup, connection checkout and release,
individual ID allocation and JSON reporting took longer. The connection
cycle added about 0.082 ms at the median, while its p95 fell. JSON
reporting had high dispersion. An earlier run during coverage with java
0.16.2 measured a slower empty transaction (0.53×) and a slower scan
(0.85×). The two runs differ in order, CPU load, bridge and checkout
tracking. They cannot isolate the effect of any one change.

## Decoder 2.5.0 measurements (12 December 2026)

Both builds used the same linked Decoder at `969aff6`, Node 20.20.2,
Java 24 and the same HSQLDB 2.3.4 driver. The baseline was built from
the source archive of StarMade-DB v2.1.0 (`c387573`). The candidate was
the development tree with the SMR1 reader and sequence changes. The
first pair ran baseline first during the coverage suite. The second
pair ran candidate first with the suite stopped. The local machine
was shared. Neither pair isolates the effect of an individual commit.

### Candidate first, then baseline

| Operation | Samples | Base p50 / p95 ms | Candidate p50 / p95 ms | Median ratio |
|---|---:|---:|---:|---:|
| startup | 1 | 3402.0519 / — | 2840.4321 / — | 1.20× |
| entity_cached | 100 | 0.0162 / 0.0751 | 0.0159 / 0.0421 | 1.01× |
| entity_uncached | 100 | 10.1688 / 19.8049 | 6.6209 / 20.8297 | 1.54× |
| entity_lookup_190 | 7 | 39.7378 / 50.1358 | 37.5223 / 62.3848 | 1.06× |
| reserve_release | 100 | 0.3928 / 2.9382 | 0.2896 / 1.5496 | 1.36× |
| transaction_empty | 30 | 1.5513 / 2.2850 | 1.6661 / 5.2397 | 0.93× |
| full_scan_20k | 9 | 89.9581 / 154.7176 | 93.1946 / 141.8349 | 0.97× |
| stream_first_1k | 9 | 14.6922 / 25.1802 | 14.5217 / 24.8050 | 1.01× |
| concurrent_reads_4 | 7 | 477.2454 / 589.9851 | 454.7029 / 495.0411 | 1.05× |
| transaction_write_250 | 9 | 26.6176 / 66.5183 | 25.7223 / 28.7793 | 1.03× |
| allocate_100_ids | 5 | 577.2026 / 713.6971 | 435.4644 / 460.7770 | 1.33× |
| reserve_100_ids | 5 | 4.4087 / 5.9464 | 3.2996 / 4.4754 | 1.34× |
| schema_cold | 5 | 1736.0602 / 2247.4485 | 1760.7126 / 1863.0822 | 0.99× |
| schema_warm | 50 | 0.7955 / 1.0371 | 0.6982 / 1.1508 | 1.14× |
| schema_report_json | 9 | 42.8300 / 48.4979 | 76.4577 / 91.4824 | 0.56× |

### Baseline first, then candidate during validation

| Operation | Samples | Base p50 / p95 ms | Candidate p50 / p95 ms | Median ratio |
|---|---:|---:|---:|---:|
| startup | 1 | 2782.4376 / — | 2762.8647 / — | 1.01× |
| entity_cached | 100 | 0.0234 / 0.0440 | 0.0226 / 0.0423 | 1.04× |
| entity_uncached | 100 | 6.1347 / 9.2819 | 7.0196 / 10.9052 | 0.87× |
| entity_lookup_190 | 7 | 31.1756 / 43.4406 | 34.9347 / 41.7485 | 0.89× |
| reserve_release | 100 | 0.2668 / 1.4737 | 0.3822 / 1.1847 | 0.70× |
| transaction_empty | 30 | 1.4295 / 3.1191 | 2.0972 / 4.2476 | 0.68× |
| full_scan_20k | 9 | 83.5174 / 142.4864 | 65.6310 / 103.0527 | 1.27× |
| stream_first_1k | 9 | 16.2934 / 18.4867 | 13.1355 / 17.5382 | 1.24× |
| concurrent_reads_4 | 7 | 394.0782 / 446.8909 | 405.0143 / 454.7476 | 0.97× |
| transaction_write_250 | 9 | 18.9772 / 27.6151 | 22.0959 / 50.0875 | 0.86× |
| allocate_100_ids | 5 | 524.3817 / 560.0981 | 322.6809 / 420.6441 | 1.63× |
| reserve_100_ids | 5 | 5.1282 / 6.1793 | 3.0740 / 3.2954 | 1.67× |
| schema_cold | 5 | 1704.0826 / 1798.7561 | 1803.6253 / 2079.5380 | 0.94× |
| schema_warm | 50 | 0.6789 / 1.5827 | 0.7784 / 1.5116 | 0.87× |
| schema_report_json | 9 | 42.9752 / 51.8351 | 35.8563 / 37.6500 | 1.20× |

A ratio above one means a shorter candidate median. The sequence changes
improved both allocation workloads in both runs. Empty transactions and
cold schema analysis were slower in both. The directions for the scan,
JSON report and several other operations changed between runs. Additional
pairs are needed before attributing these differences to specific changes.
Startup has only one observation per process.

### Binary and projection choices

Run `node tools/benchmark-binary.mjs` after building. The harness alternates
operation order for three warm-ups and 21 measured iterations, asserts exact
bytes, revisions, decode success and projected values, then emits raw samples
and percentiles. The read workload uses 32 distinct 1,024-byte fleet commands.
The projection workload includes the original fleet as a 33rd row. These are
paired API choices in the same build. The metadata, hash and raw modes do
different work and should only be used when sufficient.

| Operation | p50 / p95 ms during validation | p50 / p95 ms without validation |
|---|---:|---:|
| sequential | 101.274 / 157.311 | 104.610 / 286.664 |
| batch | 4.973 / 8.100 | 6.829 / 14.619 |
| metadata | 4.109 / 9.173 | 6.416 / 12.497 |
| hashes | 4.325 / 9.693 | 6.211 / 12.545 |
| raw | 4.467 / 6.236 | 5.753 / 10.284 |
| diagnostics | 3.205 / 6.427 | 3.821 / 12.143 |
| objects | 2.983 / 4.784 | 4.044 / 7.855 |
| tuples | 3.087 / 6.531 | 3.860 / 10.387 |

Full batch inspection required one statement versus 32 serial reads and
reduced the median by 20.37× and 15.32× respectively. The object and
tuple paths show no consistent timing advantage for such small results.
Keep diagnostics enabled when phase timings are useful.

## Historical measurements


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

## Local SDK comparison (12 December 2026)

Node 20.20.2, Java 24, HyperSQL 2.3.4, linked Decoder 2.4.0 at 3a31590.
At the time the validation workflow pinned Decoder 2.3.0; these are development measurements.
Use `node scripts/decoder-provenance.mjs` to check the selected checkout.
The JDBC benchmark prints this information on stderr before timing.

| Operation | Baseline p50 / p95 ms | Updated p50 / p95 ms | Median ratio |
|---|---:|---:|---:|
| TradeHistoryController.getStatistics, 58 trades | 15.209 / 30.319 | 12.599 / 18.469 | 1.21× |
| Projected ID reads, 190 entities | 381.431 / 534.464 | 14.525 / 30.421 | 26.26× |
| QueryExecutor, 2,000 rows × four fields, cursor vs blocks | 144.296 / 188.513 | 25.478 / 51.647 | 5.66× |

Each comparison used copies of tests/sandbox with two warm-ups. Trade runs
measured the full controller before and after the aggregate change (15 calls
per build); the totals and top five matched. The lookup comparison alternated
seven pairs on the updated build: individual select calls with concurrency
four versus selectByIds in two groups. Each result matched the original
ordered ID projection. This is a usage comparison, not a comparison with
full-model findByIds. For these small samples p95 is the observed maximum.
Concurrent tests and host load may affect timings.

The third comparison alternated nine pairs with result caching off and
`maxResultSize: 2000`. It generated the integer sequence 1–2,000, a row
label, double and boolean in SQL and checked every cell against a JS oracle.
The median increase in V8 heap used from immediately after explicit GC to
result delivery was 2,648,064 bytes with the cursor and 1,317,552 bytes
with blocks. This is neither peak memory nor total JVM memory.

The benchmark now retains measured samples in `samplesMs` (original order,
milliseconds). It checks both the exact returned IDs and persisted next value
for individual requests and range reservations. On the same development
machine, five samples gave p50/p95 of 658.268/713.734 ms for 100 concurrent
individual requests and 5.891/7.708 ms for a single reservation. This 111.7×
ratio compares existing APIs with different allocation semantics, not two
SDK releases. The fixture sequence starts at zero and ends at 100 in both cases.

## Grouped SDK catalog (12 December 2026)

Run `node tools/benchmark-catalog.mjs` after building. The benchmark copies
the sandbox, checks every projected metadata field and total against
individual reads and checks the query count for every run. Two warm-ups
precede nine alternating pairs. On Node 20.20.2, Java 24, HSQLDB 2.3.4 and
the local linked Decoder 2.4.0 checkout:

| Read of 16 modeled tables | Statements | p50 ms | p95 ms |
|---|---:|---:|---:|
| List names, then columns and counts per table | 33 | 108.969 | 161.126 |
| catalog with totals | 2 | 13.136 | 18.885 |

The median ratio is 8.30× for this catalog operation. This does not benchmark
the deep schema analyzer or imply that a combined count avoids table scans.

## Comparing revisions

The manual **Compare SDK benchmarks** workflow accepts a baseline revision
(default `v2.1.0`). Both builds must use the same Decoder pin. It runs the
candidate JDBC harness on both builds on a single runner, then checks the
catalog against individual queries on the candidate. The job summary lists
p50, p95, median absolute deviation and ratios. The artifact includes raw samples, commit IDs, runtime
versions, CPU information and the driver digest. The comparator fails on
missing workloads or inconsistent sample counts. A successful comparison
means the samples were collected, not that every workload got faster.

## Fresh-process startup profiles

The initial version of `tools/benchmark-startup.mjs` alternated two profiles across
20 pairs of fresh processes. Each opens a new fixture copy, checks the first
entity ID and then reads the 16-table SDK catalog. The timings start immediately
before importing the package, excluding process spawn and file copying.
Initialization stages overlap and must not be added together. Connection
creation includes first JVM use; it does not isolate JVM boot time.

Median milliseconds on 12 December 2026 with Node 20.20.2, Java 24, HSQLDB
2.3.4 and linked Decoder **2.5.0** at 969aff6:

| Phase | Default | Lean |
|---|---:|---:|
| Import | 426.29 | 447.13 |
| World validation | 1.15 | 1.15 |
| Driver setup | 0.62 | 0.68 |
| Connection creation | 821.82 | 830.67 |
| Pool initialization | 826.80 | 834.78 |
| All module initialization | 2860.44 | 842.72 |
| Open complete | 3296.69 | 1311.24 |
| First query alone | 88.25 | 106.82 |
| Import through first row | 3402.93 | 1468.28 |
| Subsequent SDK catalog | 87.97 | 76.35 |

For a one-off read, pass the following manager options to `withDatabase`:

```typescript
const modules = {
    enableRelationshipAnalysis: false,
    enableAdvancedCaching: false,
    enableMetricsCollection: false
};
```

This reduced time to the first row by 57% (2.32×), while the query itself
was slower. Median V8 heap used after the first row was 23,974,860 versus
23,453,236 bytes. The SDK catalog works without relationship analysis,
but deep schema analysis, database reports, advanced caching and metrics
require the corresponding modules. Use defaults for these tasks. These
profiles are explicit configuration choices, not a change to library defaults.

## JDBC handles and Decoder experiments

These experiments ran alongside local tests on 12 December 2026. Invoke them
after a build with the same environment as the JDBC benchmark.

`node tools/benchmark-handles.mjs` uses one exclusive session with one
statement shape. Five alternating samples each read 250 rows and verify
the actual IDs and UIDs. The median was 486.49 ms for 250 prepares and
250 metadata reads, 364.32 ms for one prepare and 250 metadata reads,
and 80.80 ms with both operations performed once. The latter is 6.02×
faster for this synthetic loop. Reusing the handle includes clearing
parameters and batches and restoring row and timeout limits.
The benchmark closes the handle before returning the lease. It uses no
DDL, reconnection or concurrent checkout. The result does not qualify a
persistent cross-request cache for production.

`node tools/benchmark-documents.mjs` compares 64 ordered edits on 32
slots or block definitions. It checks final inventory bytes and catalogue
XML and exercises edit limits. The median of nine paired samples after
warm-up was 102.451 ms for individual SDK inventory patches versus
1.287 ms for one grouped SDK patch (79.6×). Decoder catalogue patches
took 51.615 ms individually versus 6.528 ms grouped (7.9×). Use grouping
when intermediate revisions do not need to be persisted.

The same tool round-trips 32 synthetic player files, including worker
startup, input reading and result transfer. It checks saturation and
termination separately. Each configuration ran once. CPU combines user
and system time. Peak RSS is the process high-water mark, cumulative
across the experiment. No worker count is selected automatically.

| Workers | Wall ms | CPU ms | Peak RSS KiB | Max event loop delay ms |
|---:|---:|---:|---:|---:|
| 1 | 293.12 | 461.80 | 147836 | 3.90 |
| 2 | 285.35 | 786.46 | 170596 | 4.46 |
| 4 | 373.49 | 1420.88 | 216532 | 6.03 |

### JDBC block size, relationships and process lifetime

These local runs used Node 20.20.2, Java 24 and a disposable HSQLDB world
during validation. Run the scripts below after building the helper. The
benchmark workflow retains the individual JSON lines.

`node tools/benchmark-blocks.mjs` reads 8,192 ordered integer/string pairs
and checks every value. Each frame has a 16 MiB ceiling. Seven measured
passes alternate size order after one warm-up. Times are medians in ms and
include query execution. Stopping after one row discards the rest of the
first block. This measures the helper directly. SDK streams cap reads at
1,000 rows.

| Rows per call | Read calls | First block | Total | Unused after first row |
|---:|---:|---:|---:|---:|
| 32 | 256 | 8.09 | 58.16 | 31 |
| 64 | 128 | 9.06 | 43.97 | 63 |
| 128 | 64 | 9.11 | 30.71 | 127 |
| 256 | 32 | 9.72 | 27.81 | 255 |
| 512 | 16 | 10.58 | 23.95 | 511 |
| 1,024 | 8 | 9.85 | 21.97 | 1,023 |
| 2,048 | 4 | 10.85 | 20.53 | 2,047 |
| 4,096 | 2 | 13.87 | 20.37 | 4,095 |

`node tools/benchmark-relations.mjs` compares two queries with one LEFT
JOIN. Each case checks empty parents and ordered member IDs as applicable.
Payload size is UTF-8 JSON of the returned tuples, before assembly.
The timings are medians of seven alternating passes after one warm-up.

| Members | Parent characters | Split ms | Join ms | Split bytes | Join bytes |
|---:|---:|---:|---:|---:|---:|
| 0 | 4 | 6.78 | 3.73 | 19 | 21 |
| 0 | 4,096 | 7.33 | 4.31 | 4,111 | 4,113 |
| 1 | 4 | 4.50 | 2.66 | 27 | 23 |
| 1 | 4,096 | 6.11 | 2.92 | 4,119 | 4,115 |
| 100 | 4 | 5.52 | 5.44 | 918 | 2,003 |
| 100 | 4,096 | 7.56 | 22.53 | 5,010 | 411,203 |

On 4,100 synthetic sectors, the exact radius-five predicate took 6.80 ms.
Adding axis bounds before the same decimal squared-distance test took
4.21 ms. Both plans reported a full scan. Both included (3,4,0), rejected
(4,4,4) and handled signed 32-bit extremes. This experiment makes no
schema changes to an existing world.

`node tools/benchmark-exit.mjs` runs two children without calling
`process.exit`. The import completed in 391 ms. The second process
finished opening, reading and closing a disposable world in 3,663 ms.
Both remained alive at the 15 s watchdog deadline and were killed by
the parent. The recorded resource lists showed no Timeout. This reproduces
the symptom without a database connection but does not identify the
native handle owner. An expired watchdog is an observation, not a clean
shutdown. A missing child report fails the benchmark.

### Snapshot lookups and atomic observations

Run `node tools/benchmark-atomic.mjs` after building. One warm-up and
seven measured passes alternate the two modes on synthetic data. These
are same-build comparisons with validation running concurrently, using
Node 20.20.2 and Java 24. p95 is the maximum of seven observations.

| Operation | Baseline p50 / p95 ms | Candidate p50 / p95 ms | Median ratio |
|---|---:|---:|---:|
| 50 simultaneous lookups for the same key | 112.73 / 192.01 | 6.39 / 7.66 | 17.64× |
| 100 observations in one transaction | 141.17 / 223.86 | 31.83 / 54.04 | 4.44× |

The first case clears the lookup before each run and checks 50 distinct
objects with identical projected values. SQL calls fall from 50 to one.
The second compares 100 one-item batches with one native batch. Both
include reading and checking all resulting coordinates and timestamps.
The two observers are independent. Neither result predicts performance
with distinct lookup keys or arbitrary writes.

### Java bridge alternatives

`node tools/benchmark-bridge.mjs` compiles the repository's nested
test helper in a temporary directory, outside the distributed runtime.
The Java entry points for the normal build are unchanged. Seven measured
passes after warm-up ran alongside validation. The values below are
milliseconds per group, with p95 taken as the maximum of seven samples.

| Operation | Baseline p50 / p95 | Alternative p50 / p95 |
|---|---:|---:|
| Eight 64 KiB transfers, Base64 vs Java byte array | 7.89 / 13.55 | 9.73 / 17.20 |
| 40 statement executions, three setters vs one Java call | 50.91 / 92.70 | 70.80 / 87.87 |
| 30 updates, SDK execution vs direct prepared executeUpdate | 48.92 / 81.66 | 53.55 / 73.52 |

Each byte value, retained copy, signed ID, nullable text field and update
count is checked. The update paths differ in preparation and timeout
handling. This does not isolate metadata cost. Process high-water RSS is
cumulative, so it cannot establish a memory win for either encoding.
None of these alternatives improved median wall time in this run.
The SDK retains the existing paths. Error localization for grouped
bindings and generated-key handling were not qualified.

### Connection expansion

`node tools/benchmark-pool.mjs` issues eight reads per client in a
disposable world. It checks session settings on every lease and an empty
queue after each wave. One local sweep during validation produced the
following rates in reads per second, including the state check.

| Connection setting | 1 client | 2 clients | 4 clients | 8 clients | Checkout p95 at 8 clients |
|---|---:|---:|---:|---:|---:|
| 1 (pool disabled) | 57.61 | 118.01 | 169.51 | 291.13 | 8.45 ms |
| 2 | 167.31 | 463.93 | 512.94 | 504.55 | 13.81 ms |
| 3 | 374.24 | 366.62 | 577.74 | 503.47 | 18.66 ms |

The two pooled configurations started with one connection and grew to
their respective maxima. The unpooled case created 122 connections,
including setup reads, and retained none. A single JVM ran the settings
in ascending order. Initial query latency and RSS are recorded in the
artifact but cannot be treated as independent cold starts. These data
do not establish an optimal pool size.

### Traversal, child processes and archive reuse

These probes ran during validation. Their inputs are synthetic or copies
of the test fixture. No worker or archive cache is enabled by default.

| Scenario | Baseline p50 / p95 ms | Candidate p50 / p95 ms |
|---|---:|---:|
| 32 docking paths sharing a parent | 230.13 / 333.84 | 11.35 / 14.35 |
| 34 rows, four per page, 5 ms consumer delay | 91.22 / 99.18 | 53.81 / 59.74 |
| 20 inspections with byte-for-byte export | 161.97 / 181.48 | 46.21 / 55.35 |

Seven alternating passes follow one warm-up. `benchmark-traversal.mjs`
compares 64 queries with two frontier queries, then sequential pagination
with one prefetched block. `benchmark-blueprint.mjs` compares 20 parses
with one private document keyed by a full content revision. It checks
unchanged ZIP bytes, bypasses reuse for an explicit factory registry and
rejects an invalid replacement. The registry was empty. Behavior with
custom serialized entities remains unverified.

`benchmark-worker.mjs` verified the same projected row on 20 tasks.
Twenty disposable children took 68.47 s in total. One warm child took
3.48 s including setup, with median task latency of 6.05 ms. This single
run includes copying a fixture per process. The prototype checks a
fixture script generation, rejects stale requests, has a 10 s idle timer
and replaces a deliberately stalled child. It uses explicit child exit
after closing. It does not address native handle retention. The script
hash alone cannot identify changes to arbitrary world data files.

### Disposable plan comparison

`tools/benchmark-plans.mjs` checks identical ordered IDs on both sides
of a temporary index build. Each table received 2,000 generated rows.
The write times are single inserts in one JVM, baseline first. The second
pass can benefit from warm-up. They do not predict production write cost.

| Projection | Before | After, selective / broad | Insert before / after ms |
|---|---|---|---:|
| Sector bounds | Scan | Index / index | 28.34 / 36.99 |
| Conversation | Scan | Index / scan | 27.94 / 24.37 |
| Player name | Scan | Index / index | 22.77 / 93.19 |
| Fleet members | Existing index | Existing index for both | 41.67 / 23.84 |

The receiver-only filter did not benefit from a sender-first index.
The planner preferred an existing constraint index for membership.
The probe creates indexes only in its own temporary world.

### Request windows and admission

Both experiments use a disposable database and five measured passes
after warm-up. They leave the SDK scheduling policy unchanged.

- `tools/benchmark-window.mjs` issues 40 requests across two controllers
  on one sequence. The median fell from 267.27 ms with individual calls
  to 21.93 ms with a 2 ms collection window and one exact-size range
  per controller. Median per-client p95 changed from 247.42 and 252.73 ms
  to 21.92 and 16.50 ms. Every pass checked sorted unique IDs and the
  persisted next value. No IDs went unused or arrived out of order within
  a controller. The probe does not simulate client cancellation.
- `tools/benchmark-admission.mjs` mixes nine slow scans and twelve
  point reads on three connections. Allowing only two scans at a time
  reduced median interactive p95 from 88.55 to 29.42 ms. The median
  completion time for the whole wave rose from 94.52 to 118.94 ms.
  All scans finished and the queue emptied in both modes.

### Health probe scheduling

`tools/benchmark-health.mjs` uses three leased JDBC sessions and a
simulated clock. One session serves 13 reads, one stays idle and one is
closed at tick seven. Synchronized probes every six ticks made 13 ping
calls. Staggering initial probes and skipping a recently used session
made seven calls. Detection took five and three ticks respectively in
this phase alignment. The result counts ping calls, including the closed
handle. A ping can use JDBC isValid without issuing SQL. This does not
measure network failures, reconnection time or arbitrary phase offsets.
The pool's health timer is unchanged.

### Foreign keys and contiguous updates

`tools/benchmark-write-shapes.mjs` uses one temporary child table
referencing two entities. Forty operations alternate runs of two update
shapes. The reference checks one target and submits one batch per item.
The alternative checks both IDs in one query and submits eight contiguous
batches, without rearranging dependent updates. Both paths use one
transaction and the database FK remains active. Median time over five
passes fell from 176.12 to 26.49 ms. Both paths checked final labels and
exact parent IDs. The probe rejects a missing target at input index 40.
It does not cover composite nullable foreign keys or model sentinel rules.

### Profile invalidation on a disposable snapshot

`node tools/benchmark-profiles.mjs` generated 4,002 entities and one fleet.
Each pass verified the same schema and frequency results after five
refreshes. A simulated fleet change invalidated either all metadata and
profiles or just the fleet profile. Tests also checked a persisted rename.
Seven alternating passes followed warm-up on Node 20.20.2 and Java 24
during validation. The maximum of seven observations supplies p95.

| Strategy | Queries | Median ms | p95 ms |
|---|---:|---:|---:|
| Uncached | 55 | 240.39 | 353.82 |
| Clear all cached profiles and schema | 55 | 226.99 | 388.05 |
| Invalidate only FLEETS | 15 | 42.98 | 63.02 |

The scoped strategy was 5.28 times faster than clearing all profile data.
A repeat after moving from java 0.16.2 to 0.18.0 measured 299.74 ms
uncached, 282.13 ms with a global clear and 54.03 ms with scoped
invalidation (5.22×). Query counts remained 55, 55 and 15. With 4,002
distinct UIDs and `maxDistinct: 100`, the SDK executed only the table and
distinct counts, kept the exact cardinality and skipped grouping.
A 100-row budget for the entity table reduced five queries to one count
and marked both requested columns as skipped. The result depends on
reusing stable metadata across repeated requests.

### Export sink timing

Run `node tools/benchmark-sinks.mjs` after building. One warm-up and seven
alternating samples per variant exported two verified entity IDs, one per
page. Each timing below is an independent median in milliseconds.

| Delay per write | First row | Last row | Consumer | Elapsed | Outside consumer |
|---|---:|---:|---:|---:|---:|
| 0 ms | 6.67 | 13.72 | 0.04 | 13.76 | 13.73 |
| 25 ms | 5.94 | 38.73 | 50.28 | 63.46 | 13.48 |

A repeat with java 0.18.0 measured 0.04 and 50.17 ms of consumer time,
with 15.17 and 14.10 ms outside the consumer, respectively.
The second row waits for the first write. Time outside the consumer includes
JDBC, mapping, serialization and scheduling. The same probe issued one query
for 50 concurrent misses on one immutable snapshot and checked that a fresh
read and a cleared lookup bypassed the cached miss.

### Benchmark integrity

The manual workflow records the exact commits, JDK, driver digest, Node
runtime, architecture and CPU. The comparator checks all 15 named workloads,
sample counts, nonnegative timings and the reported median and nearest-rank
p95 against the raw observations. MAD is the median absolute deviation from
the median, in milliseconds. Startup is a single observation. Its p95 and
MAD are unavailable. The comparison rejects missing or duplicate workloads,
invalid samples and inconsistent summaries. Eight corrupted variants are
tested with `node scripts/check-benchmarks.mjs base.jsonl candidate.jsonl`.

### Diagnostics import cost

`node tools/benchmark-imports.mjs` alternated 15 pairs of fresh processes
after a warm-up pair on Node 20.20.2 with java 0.16.2. The median root
import took 437.33 ms and loaded the bridge. Importing
`starmade-db/doctor` took 6.77 ms (64.6×) and loaded neither java nor
nodejs-jdbc in the CommonJS module cache. This measures the import only.
Calling the diagnostic function performs additional checks.

## Final inventory comparisons

Local development measurements on 12 December 2026 used Node 20.20.2,
Java 24, HSQLDB 2.3.4, java 0.18.0 and Decoder 2.5.0 at 969aff6. Tests
and some probes ran concurrently. These are fixture results. Do not use
them as production capacity estimates. The benchmark workflow records
individual samples, with separate scripts for each comparison.

### Public API comparisons

| Probe under tools/ | Baseline | Opt-in alternative | Interpretation |
|---|---:|---:|---|
| benchmark-bound.mjs | 199.32 ms | 28.67 ms | 40 inserts followed by 40 updates in the same transaction. Reference queries fell from 40 to 1 and native batches from 80 to 9. |
| benchmark-window.mjs | 312.33 ms | 28.13 ms | FIFO ID window, no inversions or unused IDs in the fixture. |
| benchmark-admission.mjs | 96.01 ms | 33.80 ms | Median interactive p95 with nine vs two scan permits. Total duration rose from 102.04 to 139.07 ms. |
| benchmark-health.mjs | 13 probes | 8 probes | 13 useful reads in both schedules. One fallback SQL validation each. Detection took five vs three simulated ticks. |

Timing rows are medians of five measured runs. The admission limit
controls only callers sharing the same permit function. The health probe
uses logical ticks and injected disconnection. It does not estimate
network failure latency. The cache regression test primes two independent
queries and two lookups, commits a change to ENTITIES, then checks the
unrelated FLEETS query and lookup both hit. It also checks rollback,
explicit invalidation, DDL and a write through another API.

### Cold starts and worker lifetime

The instrumented startup script alternated 20 fresh processes per
profile. Medians in milliseconds include nested stages. JVM creation
runs from the first Java import to the bridge creation callback. Driver
time measures the first JDBCDriver construction. Connection and module
times include their nested work. The first row includes SDK import.

| Stage | Default | leanModules() |
|---|---:|---:|
| Import | 423.21 | 415.90 |
| JVM | 34.02 | 34.81 |
| Driver | 14.07 | 13.98 |
| World validation | 1.20 | 1.10 |
| Connections | 751.22 | 737.69 |
| Modules | 2775.00 | 747.23 |
| First row | 3289.75 | 1255.55 |
| Later catalog | 61.48 | 58.55 |
| Heap after first row, bytes | 25,265,460 | 24,759,556 |

With eight clients, the pool sweep observed 304, 450 and 544 reads/s
at settings 1, 2 and 3. Checkout p95 was 6.66, 14.44 and 12.67 ms.
RSS was 207, 225 and 215 MB in one process. First query including world
open took 2145, 2064 and 2048 ms respectively. The sweep also asserts
session restoration and empty queues with one, two and four clients.
Retain existing defaults because the best choice depends on workload.

The worker probe used 70.63 s for 20 isolated children and 3.76 s for
20 requests to one warm child, including setup and fixture copying.
A separate short idle timer shut down a worker without a close request.
A stale generation was rejected and a stuck child was replaced. Keep
this as a prototype. Both the import-only and the read-and-close children
in the natural exit probe required the 15 s watchdog. Closing SDK
resources alone does not guarantee process termination on this host.

### JDBC and Decoder decisions

* The bounded single-lease prototype took 572.56 ms for 250 queries,
  374.24 ms reusing the statement and 126.84 ms also reusing its layout
  (five-run medians). Prepares fell from 250 to one and metadata calls
  from 250 to one. The probe checks exclusive checkout, eviction, alias
  changes, a DDL type change and physical session replacement. It remains
  outside the pool because arbitrary external DDL cannot be observed.
* The bridge probe localized the failing second parameter and reduced
  setter crossings from 960 to 320 including warm-up. Seven-run medians
  for 40 queries were 30.33 and 30.11 ms. Eight 64 KiB transfers took
  6.18 ms encoded vs 7.43 ms direct. Thirty updates took 18.83 ms via
  the SDK vs 22.90 ms direct. Both paths rejected duplicate keys. Keep
  the existing write path including generated keys and result handling.
* Over nine samples, 64 edits took 113.27 vs 1.49 ms for inventory and
  49.95 vs 6.09 ms for catalog changes. Grouped outputs matched single
  edits in order. A pool of one, two or four workers took 297, 260 or
  345 ms for 32 independent round trips, including message passing.
  CPU time was 508, 805 or 1,617 ms. Process peak RSS was 145,672,
  164,988 or 211,636 KiB and maximum event loop delay was 3.72, 4.11
  or 6.34 ms. The probe checks saturation and cancellation on shutdown.
  Keep workers independent of transaction ownership.
* Twenty blueprint inspections took 170.31 vs 51.25 ms with private
  revision reuse (seven-run medians). The generated archive preserves
  unchanged bytes. A second archive requires a custom serializable
  factory. The probe verifies invocation, byte parity, default rejection
  before and after the custom read, and rejection of an invalid replacement.
  Keep option-dependent documents outside shared caches.

### Query shape decisions

The block sweep over 8,192 rows took 96.18 ms at 32 rows per call,
25.61 ms at 512, 20.46 ms at 2,048 and 22.90 ms at 4,096. First-block
latency at 4,096 was 15.32 ms and stopping at one row discarded 4,095
rows. Keep a bounded stream and let the caller choose page size.

With a 4 KiB parent and 100 children the join returned 411,203 JSON
bytes in 25.59 ms vs 5,010 bytes in 8.17 ms for split reads. With zero
children the join preserved the parent and took 4.72 vs 7.74 ms. Box
prefiltering plus exact spherical distance took 3.82 ms vs 6.95 ms for
distance alone with matching outputs. See the [plan comparison](#disposable-plan-comparison)
for deployment limits. A repeat on replicas showed conversation inserts
taking 42.31 vs 20.87 ms with the proposed index. Keep schema changes
outside automatic SDK startup.

### JDBC comparison against the preceding development build

The first pair ran candidate first while validation and other probes
were active. Both builds used the same linked Decoder and identical
fixture copies. Ratios divide the earlier median by the candidate median.
A value below one means the candidate was slower.

| Operation | Samples | Base p50 / p95 / MAD ms | Candidate p50 / p95 / MAD ms | Median ratio |
|---|---:|---:|---:|---:|
| startup | 1 | 2776.0574 / — / — | 2809.2851 / — / — | 0.99× |
| entity_cached | 100 | 0.0174 / 0.0519 / 0.0019 | 0.0198 / 0.0721 / 0.0008 | 0.88× |
| entity_uncached | 100 | 7.1695 / 12.0910 / 1.0657 | 7.6149 / 13.3315 / 1.5257 | 0.94× |
| entity_lookup_190 | 7 | 31.4947 / 46.1081 / 5.1605 | 31.5612 / 38.5445 / 1.8883 | 1.00× |
| reserve_release | 100 | 0.3319 / 0.4996 / 0.0552 | 0.4193 / 1.5321 / 0.0594 | 0.79× |
| transaction_empty | 30 | 2.3201 / 4.2652 / 0.3429 | 2.3490 / 3.5980 / 0.2467 | 0.99× |
| full_scan_20k | 9 | 84.5713 / 124.3032 / 21.9949 | 106.4220 / 137.5116 / 17.6304 | 0.79× |
| stream_first_1k | 9 | 14.5319 / 19.3206 / 1.1196 | 17.9083 / 29.9738 / 3.2129 | 0.81× |
| concurrent_reads_4 | 7 | 409.0188 / 490.4754 / 25.1057 | 434.3315 / 497.2870 / 49.2310 | 0.94× |
| transaction_write_250 | 9 | 25.6296 / 36.1865 / 2.8502 | 19.7525 / 26.7967 / 1.3771 | 1.30× |
| allocate_100_ids | 5 | 335.1771 / 364.4804 / 28.9673 | 411.6775 / 558.3207 / 56.9972 | 0.81× |
| reserve_100_ids | 5 | 2.5079 / 2.7100 / 0.1278 | 4.2050 / 7.1505 / 0.7873 | 0.60× |
| schema_cold | 5 | 1882.3711 / 1898.6646 / 16.2935 | 1757.5059 / 1801.0224 / 43.5165 | 1.07× |
| schema_warm | 50 | 0.6698 / 1.0498 / 0.0563 | 0.8355 / 1.1808 / 0.0618 | 0.80× |
| schema_report_json | 9 | 59.3158 / 68.0156 / 3.7185 | 38.9893 / 43.5060 / 3.7659 | 1.52× |

The reverse pair ran the earlier build first after the startup, plan,
relations and block sweeps finished. The full test suite was active.
The seed verifier overlapped the tail of the second run.

| Operation | Samples | Base p50 / p95 / MAD ms | Candidate p50 / p95 / MAD ms | Median ratio |
|---|---:|---:|---:|---:|
| startup | 1 | 2773.1805 / — / — | 2777.2396 / — / — | 1.00× |
| entity_cached | 100 | 0.0231 / 0.0809 / 0.0074 | 0.0320 / 0.1019 / 0.0122 | 0.72× |
| entity_uncached | 100 | 6.8997 / 9.6084 / 0.8663 | 7.7335 / 11.9470 / 1.2446 | 0.89× |
| entity_lookup_190 | 7 | 27.0761 / 39.3705 / 2.8786 | 27.4515 / 37.1594 / 2.4831 | 0.99× |
| reserve_release | 100 | 0.2776 / 0.6948 / 0.0501 | 0.3225 / 0.5858 / 0.0456 | 0.86× |
| transaction_empty | 30 | 1.7878 / 2.5913 / 0.4325 | 1.7526 / 3.2032 / 0.1827 | 1.02× |
| full_scan_20k | 9 | 72.6752 / 133.9626 / 5.6020 | 79.3345 / 126.9262 / 13.7066 | 0.92× |
| stream_first_1k | 9 | 15.9609 / 18.1974 / 1.1119 | 14.7140 / 20.3621 / 0.8415 | 1.08× |
| concurrent_reads_4 | 7 | 373.3070 / 452.3514 / 12.3910 | 428.3308 / 524.6560 / 59.7375 | 0.87× |
| transaction_write_250 | 9 | 16.5148 / 19.0330 / 1.1686 | 18.6198 / 26.3218 / 3.2871 | 0.89× |
| allocate_100_ids | 5 | 315.1834 / 355.6061 / 23.5402 | 343.4460 / 383.2573 / 2.9233 | 0.92× |
| reserve_100_ids | 5 | 2.8443 / 2.9772 / 0.0258 | 3.1139 / 3.3907 / 0.1550 | 0.91× |
| schema_cold | 5 | 1695.9928 / 1789.9607 / 93.9679 | 1793.3459 / 1984.4649 / 89.5155 | 0.95× |
| schema_warm | 50 | 0.7791 / 0.9686 / 0.0781 | 1.0925 / 1.2693 / 0.1017 | 0.71× |
| schema_report_json | 9 | 49.4061 / 69.5167 / 7.9005 | 38.3322 / 58.7600 / 1.2689 | 1.29× |

JSON schema reporting improved in both orders. Warm schema reads, cached
entity reads, four-way reads and the full scan took longer in both orders.
For example the reverse pair added 8.9 microseconds to a cached lookup
and 6.66 ms to the full scan. Stream and write timings changed direction
between pairs. The results support selective use of the grouped APIs.
They do not support a universal speedup or a claim of statistical
significance. Repeat on the deployment hardware before choosing limits.

## Follow-up on the 16 experiments

On 12 December 2026 the SDK adopted ten of the evaluated proposals in
a limited scope. These measurements supersede the earlier decisions
about leaving all sixteen as prototypes. The table below records the interim decisions before the
[final six comparisons](#final-six-decisions).

Run `node tools/benchmark-adopted.mjs` after building the checkout.
The script alternates order, discards the first pair and asserts equality
of each pair. The table shows median milliseconds across seven pairs on
Node 20.20.2, HSQLDB 2.3.4, Java 24, java 0.18.0 and Decoder 2.5.0
during local validation. All data is synthetic.

| Workload | Before | After | Ratio |
|---|---:|---:|---:|
| 20 serial roster reads vs one lease with repeated prepared reads | 138.25 | 41.89 | 3.30× |
| Small fleet with two members, split vs compact join | 14.49 | 7.90 | 1.83× |
| 4,097 sector markers, 256 vs 2,048 buffered rows per fetch | 47.66 | 39.34 | 1.21× |
| Exact sphere vs bounded exact sphere on the fixture axis | 23.09 | 18.64 | 1.24× |
| 20 inspections, parsing again vs one private revision | 223.36 | 9.26 | 24.12× |

For B01 and B02 the grouped roster case has 20 distinct IDs, one
populated fleet and 19 empty ones. It combines fewer checkouts,
one prepare and one metadata read. It does not isolate those effects.
No handle survives the call. B07 keeps 256 as the default because
large reads trade first-block latency and memory for throughput.
For E04 the compact join returns no heavy parent columns. For E06
the baseline uses the axis fixture's equivalent ABS(X) ordering.
Separate tests cover off-axis points on the sphere and outside it,
extreme signed coordinates, equal distances and truncation.

For H10, 15 fresh imports per path took median 489.83 ms at the root,
265.87 ms offline and 10.88 ms for doctor. The offline child exited
naturally in 410 ms including process startup. A 15 s watchdog stopped
the java-only, nodejs-jdbc-only, root import and read-and-close children.
The native bridge alone reproduced retention on this host. This finding
does not identify the exact retained native resource. The offline entry
avoids loading either bridge package. Reproduce with benchmark-imports.mjs
and benchmark-exit.mjs in tools.

I12 exposes the validated projection's access strategies. A plan with
placeholders cannot predict every literal-specific plan. No automatic
index changes follow. J11 exposes Decoder's grouped catalogue implementation
alongside the inventory helper. J12 limits work by batch and closes
workers on completion, cancellation or early exit. See the [earlier
worker sweep](#jdbc-and-decoder-decisions) for CPU and RSS trade-offs.
J13 reuses an immutable byte snapshot only when the entire revision
matches. The benchmark includes all returned byte copies and checks
serialization parity. Custom parse options always bypass this cache.

| Evaluation retained | Reason for retaining the existing runtime behavior |
|---|---|
| B03 | Three setters became one bridge call, but 30.33 vs 30.11 ms is too close to justify a second binding implementation. |
| B08 | Direct byte arrays took 7.43 vs 6.18 ms with Base64. Peak process RSS cannot isolate transfer cost. |
| B12 | The direct update path took 22.90 vs 18.83 ms and cannot replace generated-key and result handling. |
| H01 | Startup instrumentation wraps prototypes in a disposable process. The existing lean profile captures the useful configuration choice. |
| H03 | A warm child is fast, but checking only a script hash cannot establish whole-world identity. Reuse an open SDK scope for trusted in-process tasks. |
| H04 | Three connections improved the eight-client sweep, while one had lower acquisition p95. Measure on the target host before selecting a limit. |

### Sampling during relationship discovery

Repeated column sampling exceeded the existing 30 s timeout on the
integration fixture during validation and in a separate targeted run.
After sharing at most 64 successful distinct-value samples within one
discovery call, the targeted fixture completed in 16.43 s. This is a
single observation with concurrent test activity. A controlled three-table
test requires six sample queries instead of 24 for the same twelve
candidate matches. A second call reads all six columns again and observes
changed data. No timeout or confidence threshold changed. Samples can
contain up to 1,000 values each. Use a stable replica for reproducible
analysis and monitor the cost of large values.

## Final six decisions

This follow-up supersedes the earlier decisions on B03, H01, H03 and H04.
The host ran Node 20.20.2, Java 24, HSQLDB 2.3.4 and Decoder 2.5.0
(969aff6) on 12 December 2026. Other validation tasks were active.
Treat these as local observations. No benchmark changes a default.

### JDBC write batches and rejected alternatives

Run `node tools/benchmark-bridge.mjs` after building the helper.
The write comparison uses the same lease and SQL, 20 rows per batch,
one warm-up pair and seven timed pairs with alternating order.
Each sample includes statement preparation, the SDK binder, execution,
count checks and closure. The script compares the entire stored result
with the intended nullable Unicode values outside the timer.

| Parameters per row | Regular median ms | groupedStrings median ms | Ratio |
|---:|---:|---:|---:|
| 5 | 9.73 | 2.79 | 3.49× |
| 10 | 12.08 | 2.99 | 4.03× |
| 25 | 19.00 | 2.08 | 9.15× |
| 50 | 19.91 | 2.20 | 9.04× |
| 100 | 42.64 | 3.85 | 11.08× |

B03 is available for explicitly selected nullable string batches. With
three parameters and a result read, the single-statement probe went from
30.77 to 29.43 ms for 40 queries. Keep ordinary setters for those queries.
B08 remains closed. Eight 64 KiB transfers took 6.44 ms with Base64
and 9.02 ms with direct bytes. B12 remains closed. Thirty regular updates
took 16.34 ms versus 17.18 ms with direct execution. Both probes stay in
the benchmark to detect changes after a bridge or driver upgrade.

### Process reuse and admission

Run `node tools/benchmark-snapshot.mjs` for H03. Twenty identical
projections with full revision checks took 31,458 ms with new workers
and 2,356 ms with one worker, including creation and disposal (13.35×).
The first reused read took 1,527 ms and the next nineteen had a median
of 42.06 ms. All rows matched. This measures a small synthetic world.
The two full scans per read grow with the world size.

Run `node tools/benchmark-pool.mjs` for H04. With eight clients doing
eight reads each, the legacy direct setting of one yielded 302 reads/s
and created 122 connections across the sweep. The corrected bulk profile
used one connection across all four client counts. Its serialization
cost throughput. Compare actual limits before applying a recommendation.

| Profile | Peak pool size | Reads/s with eight clients | Checkout p95 ms |
|---|---:|---:|---:|
| bulk | 1 | 237 | 37.13 |
| balanced | 2 | 519 | 14.67 |
| map | 3 | 613 | 10.98 |

### Startup reports

Run `node tools/benchmark-startup.mjs` for H01. The current benchmark
alternates 20 pairs of fresh processes. Both profiles opt into a synthetic
first query before the caller reads a real entity and checks the catalog.
The table reports median milliseconds. The external probe measures import,
JVM and driver construction. The SDK reports the intervening setup phases
without patching runtime prototypes. Nested phases overlap.

| Phase | Default | minimal |
|---|---:|---:|
| Import | 426.19 | 431.08 |
| JVM | 35.22 | 36.92 |
| Driver construction | 14.79 | 14.44 |
| World validation | 1.17 | 1.59 |
| Modules | 2786.67 | 803.17 |
| Connection manager | 771.70 | 798.33 |
| JDBC factory | 0.84 | 1.07 |
| Initial pool | 768.60 | 795.29 |
| Open to executor ready | 2794.76 | 810.27 |
| Synthetic first query | 71.78 | 73.99 |
| Import to first entity | 3350.61 | 1368.25 |

The minimal profile reached the first entity 2.45× faster on this fixture.
It disables optional modules. The synthetic query adds work and is off by
default. The CLI benchmark uses a warmed JVM and measures a different scope.

## Metrics collection on Node 22 and 24

The first 2.2.0-rc.1 validation runs exceeded the existing one-second
budget for 1,000 metric submissions under coverage on both runtimes.
Each append sorted the entire bucket again. The collector now appends
the batch first and recalculates statistics once for each affected bucket
before notifying observers. For one timestamp and all three intervals,
the regression test checks three calculations instead of 3,000. It also
checks a second flush spanning two minute buckets.

On 12 December 2026 a local comparison without coverage submitted 1,000
ascending values at one timestamp to a fresh collector per sample.
It checked the count, mean and p95 for every interval. These are medians
of seven samples after one warm-up, measured while validation was running.

| Runtime | Before (ms) | After (ms) | Speedup |
|---|---:|---:|---:|
| Node 22.12.0 | 88.53 | 12.81 | 6.91× |
| Node 24.24.0 | 128.84 | 11.09 | 11.62× |

## External change notifications

After building the SDK, run `node tools/benchmark-changes.mjs`. The probe
appends 30 synthetic one-row transactions per setting with staggered delays.
It checks each exact ID and measures from the start of the append through
the listener, including filesystem time. On Linux x64 and Node.js 24.24.0
during validation on 2026-12-14, the results were as follows.

| Poll interval | Median | p95 | Event loop delay p99 (1 ms resolution) |
| --- | --- | --- | --- |
| 20 ms | 10.43 ms | 21.17 ms | 1.85 ms |
| 250 ms | 135.85 ms | 241.59 ms | 1.86 ms |

This probe excludes game and JDBC buffering. It measures sparse writes on
a local filesystem. Slower listeners, journal backlog and busy storage can
increase latency. At 250 ms the observer reads at most 64 KiB of new data
per tick (about 256 KiB/s before processing overhead). Choose a shorter
interval for busier journals and reconcile after gaps. The observer uses
bounded asynchronous reads and parses on the Node thread. These measurements
do not establish a latency guarantee under sustained write load.
