# Verification of fixes

StarMade-DB and StarMade-Decoder include fixes for the incompatibilities
identified on September 23, 2026. The
[compatibility report](SCHEMA_VALIDATION.md#corrections-open-20260923)
details the contracts, read profiles, and limits of the verification.
The initial noncompliant result and the September 12 and 20 verification
results are retained as historical records.

The fixes address the eight findings from the initial audit and the
additional regressions uncovered while extending the tests. The
[StarMade schema validation](SCHEMA_VALIDATION.md) uses the game schema and
Java sources as references. The Java sources were consulted locally and
remain private.

## StarMade 0.305.11

On December 14, 2026 the dedicated build `20261012_094029` ran twice
under Java 21 on a private, loopback-only copy of a 0.304.7 world.
Signals 0.4.0 loaded through StarLoader 1.0. Each run loaded a sector,
forced a save, closed HSQLDB cleanly and published the stopped state.
The SDK validated a 32-row snapshot from each session. These checks used
no connected players. The earlier multiplayer trials below remain specific
to their original builds.

The HSQLDB 2.3.4 driver was identical. All 16 table definitions matched
before and after the upgrade. The SDK read counts for every table and
checked 153 columns against the tracked contract. The two captures also
returned 24 key rows and 127 index rows each.
Decoder read 442 world documents byte-for-byte after factory registration
and parsed six SMD3 regions. The catalog retained all three entries.
These samples do not establish multiplayer catalog label synchronization.

Run `bash mod/verify.sh /path/to/StarMade /path/to/test-deps` against the
target build after compiling the SDK. The mocked player and event harness
covered all 484 executable lines and 250 branches across four classes.
The public feed contract, dedicated-only guard and factory callback
signatures required no changes. The manifest now targets 0.305.11.

The 2.5.2 source build pins StarMade-Decoder 2.5.2 (`b1b8500`).
The offline consumer checks verify the shipyard default, retired block
lookup API and the pinned Decoder revision in both deployment layouts.

The SDK passed 4,590 tests with 65,659 lines and 12,357 branches covered
across 97 files on Node 24.24.0. All 5,748 declarations passed the JSDoc
check, including private declarations. The database driver came from the
verified game installation. No game files are required in Git.

## Player carrier verification (2026-12-14, 2.5.0)

The isolated Signals 0.4.0 harness uses StarMade 0.304.7 classes and mocked
players. It covers piloting, gravity, mixed rail and legacy links, cycles,
unloaded structures, sector changes, reactor and legacy ranges, failure and
recovery. A separate Node process checks the emitted player row. JaCoCo
recorded 484 lines and 250 branches across four classes with zero misses.
SDK fixtures cover legacy frames, changes, exit, malformed frames and
recovery. This test does not exercise a live player on the production server.

## Ship stealth verification (2026-12-14, 2.4.0)

Companion 0.3.0 ran on an isolated StarMade 0.304.7 dedicated server
(build 20260628_193755, Java 21). The tested observer JAR had SHA-256
`7976810967895a7f31e47c7f2de1ee0e2aa7982d4b4962e642f49f9c32e69150`.
A separate temporary test fixture supplied capabilities and charges,
called the game drive and read the engine flags independently of the SDK.
The fixture is absent from the companion and package. No production world
was used.

The first run produced four matching transitions in 363 archived events.
The drive reported that it was unusable by a pilot. This run only verifies
telemetry under forced activation. In the second run, a stock client
loaded the sector. The fixture waited for a fully loaded 3,167-block
ship outside any fleet. The reactor drive reported usable before activation.
A 33-block docked child inherited the parent's state and source database ID.

| Server observation | SDK result on parent and child | Transitions |
| --- | --- | ---: |
| Jam capability installed, drive inactive | Both flags false | 0 |
| Jam activated | Jam true, Cloak false, positive countdown | 2 |
| Ten-second duration elapsed | Both false | 2 |
| Cloak capability added, drive inactive | Both false | 0 |
| Combined activation | Both true, positive countdown | 4 |
| Revealing action before expiry | Both false | 4 |

The SDK replayed 212 events from the second session. All 12 effect
events matched live IDs, order and payloads. Neither archive reported
missing or evicted events. The test did not exercise pilot input, legacy
power in a live world or visibility relative to individual sensors.

The Java harness covers legacy attribution, loading, read failures, timer
fallback, runtime ID changes, independent transitions and archive replay.
JaCoCo recorded 445/445 lines and 216/216 branches across four classes.
The SDK passed 4,589 tests on Node 24.24.0 with Decoder 2.5.1. All 97
TypeScript files reached 100% individual line and branch coverage
(65,640 lines and 12,346 branches). The documentation gate counted
5,744/5,744 declarations including private members.

## Companion performance and concurrent players (2026-12-14)

The optimized 0.2.0 JAR had SHA-256
`2355d98fbab8754d1b8046dc844c46c8cb8a55c80e0433c4f06fc0aeabc0ede1`.
The original was
`6cff07b875c9c0bc75ffd7429048c4edb405a85f5d94cf46be2bf80029871f1f`.
Both used StarMade 0.304.7 build 20260628_193755 with Java 21 in a
loopback-only network namespace. The live feed, edits, inventory,
industry and archive were enabled.

### Concurrent refinery trial

Two unmodified graphical clients joined the same dedicated server and
spawned in the same sector. A temporary server fixture waited for both
connections, placed three units of ore (495) into each player's personal
capsule refinery and read back stocks. The game scheduled production.
The fixture neither invoked the production routine nor emitted events.
Both refineries ran before the players finished spawning.

| Cycle | Ore per refinery | Metal mesh per refinery | New output events across both |
| --- | ---: | ---: | ---: |
| Initial | 3 | 0 | 0 |
| 1 | 2 | 10 | 2 |
| 2 | 1 | 20 | 2 |
| 3 | 0 | 30 | 2 |

The SDK observed six outputs of ten units of item 440, exactly matching
the 60 units in the two inventories. Both used inventory index 1 with
distinct holder runtime IDs. No input remainder was reported as output.
This validates personal refineries. Station production lines, logistics
and sustained concurrency beyond two players remain untested.

After spawning, both players started with 600 units of item 598 and
50,000 credits. Separate grants resulted in 612 units and 50,030 credits
for one player and 617 units and 50,060 credits for the other. The SDK
tracked the remaining player after the first left. A forced save emitted
both phases. After clean shutdown, replay returned 211 consecutive events,
including both joins, spawns and departures. All six output IDs matched
live delivery in order. There were no incomplete events, gaps in the
archive or reported evictions.

### Event window benchmark

The Java 24 harness sampled 125 sector rows and a full 1,024-event window,
adding one event every ten samples. Each JVM used a 256 MiB heap. After
one warm-up round, the median of five 150-frame rounds was 3,408 µs per
frame before and 741 µs after (78.3% less thread CPU). Median allocation
fell from 855,122 to 349,298 bytes per frame (59.2%). Both runs produced
the same output lengths. This measures window capture and encoding only.
The old path also converted the string to bytes again on file write.

Regression checks cover stable and evicted windows, detached samples,
Unicode and escaped strings, overflow including cached bytes, session
restart and SDK replay. JaCoCo measured 398/398 lines and 186/186 branches
across the four companion classes with the per-class gate enabled.

### Dedicated server comparison

The same saved world, 125-sector request, two forced saves, 30-second
measurement window and default sampling interval were used in all runs.
Every run exposed all 125 sectors and completed both saves. Linux
`schedstat` measured CPU time of the companion's writer thread. JVM process
time includes this thread and the rest of the server.

| Run | Build | Writer CPU (ms) | JVM CPU (s) | Samples | Median spacing (ms) |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 | Original | 238.61 | 18.98 | 38 | 743 |
| 2 | Optimized | 191.67 | 19.11 | 38 | 743 |
| 3 | Optimized | 198.94 | 21.76 | 39 | 744 |
| 4 | Original | 242.38 | 24.86 | 38 | 743 |

Mean writer CPU fell from 240.50 to 195.31 ms (18.8%). Mean JVM CPU fell
from 21.92 to 20.44 seconds (6.8%). The spread in JVM times exceeds the
difference between means. Two short runs per build do not establish a
repeatable whole-server gain. These runs had no connected clients.

## Multiplayer, journal and load trials (2026-12-14)

The full SDK validation with Node.js 24.24.0, JDK 24 and Decoder 2.5.1
passed 4,588 tests. All 97 TypeScript files reached 100% line and branch
coverage individually (65,618 lines and 12,336 branches). JSDoc covered
5,737 of 5,737 declarations including private members.

StarMade 0.304.7 build 20260628_193755 ran in a loopback-only network
namespace with a temporary world and Java 21. A stock graphical client
connected without the companion. Two sessions used different players,
one at a time. Live, archive, inventory, edits and industry were enabled.

- The first player joined, spawned, received 37 units of item 598 (600 to
  637) and 1,234 credits (50,000 to 51,234). Buying and selling one unit
  of item 261 changed the balance to 51,206 and back. The item appeared
  and disappeared. Neither direct shop action emitted a trade callback.
- Creating a ship consumed one core. The first block callback preceded
  database ID assignment. The next live view identified the one-block ship.
  The player changed sector from (2,2,2) to (3,2,2) and disconnected.
- A second session confirmed the corrected inventory metadata field
  through the SDK. It carried slot indices 11 through 17. The player
  reached the same item and credit totals after the grants.
- After shutdown, SDK replay returned 967 and 194 consecutive events,
  including both joins and departures, with no incomplete payloads, ID
  gaps or reported evictions. This only tests events the mod received.

The installed game's factory engine ran separately with a controlled
recipe and mock inventory. It invoked the same listener for five unused
ingredients and 27 finished items. Before filtering, this added an extra
event. The corrected observer reported only the 27 finished items and
ignored a separate resource with the same item type. Building and running
a physical factory in multiplayer remains untested.

### Fresh database journal

Before the first checkpoint, the initial script lacked table definitions.
Replaying the same 4,071,445-byte journal suffix for ENTITIES, SYSTEMS,
PLAYERS, SECTORS, TRADE_HISTORY and TRADE_NODES originally yielded 1,492
unsupported resyncs and zero commits. Reading initial definitions from the
log yielded 1,492 commits and 1,932 changes with zero resyncs. All batches
matched the checkpoint-based decode by deep equality. This was an offline
comparison of the same captured bytes.

A separate fresh-world run with the final JAR (SHA-256
`6cff07b875c9c0bc75ffd7429048c4edb405a85f5d94cf46be2bf80029871f1f`)
observed 763 commits and 795 changes live. One `unsupported` resync
remained near attachment and a gap was reported at shutdown. The server
completed two saves and the companion reported 125 sectors. This run used
no connected player. The factory filter used direct recipe types during
the second player trial and dynamic lookup in the final build to keep the
distribution check free of game package references.

### Short load comparison

Each run started from a separate copy of the same saved world without a
connected player. After initialization the server received a 125-sector
load request and two forced saves at 10 and 20 seconds. Both saves finished
in each 30-second window. Resident memory was sampled ten times per second.

| Run | Companion | Process CPU seconds | Peak RSS (MiB) | Distinct live samples |
| --- | --- | ---: | ---: | ---: |
| 1 | Off | 23.03 | 1,098 | — |
| 2 | On | 28.32 | 1,213 | 39 |
| 3 | On | 28.11 | 1,569 | 38 |
| 4 | Off | 27.66 | 1,454 | — |

The mean CPU time was 25.35 seconds without the companion and 28.22 with
it (+11.3%). Both enabled runs showed 125 sectors. Median sample spacing
was 743 ms and the longest observed interval was 2,486 ms. These are sample
intervals, not tick times. The comparison used the slot fix before the
factory filter. Two runs per configuration and variable JVM memory use
cannot establish sustained overhead or capacity with concurrent players.

## Dedicated server trial (2026-12-14)

The actual StarMade 0.304.7 build 20260628_193755 ran three times with
Temurin 21.0.12.1, a 3 GiB heap limit, four visible processors and Signals
0.2.0 as its only mod. The SDK ran under Node.js 24.24.0. The trial used
a disposable world on tmpfs, a separate home and a loopback-only network
namespace. The existing installation, service and worlds were left untouched.
The tested companion JAR had SHA-256
`4034db242605b8edf330f62eebdc5955d880d77b037ad7f5642025ce133fdfa6`.

| Run | Archived events | Observations |
| --- | ---: | --- |
| New world | 19 | 18 faction relationships and one list summary. A termination signal triggered the shutdown hook and stopped the feed. |
| Sector generation | 134 | One sector, one shop, seven fleets, 21 factions and JVM state in a live sample. Three PRE/POST save pairs in the archive. |
| Reload | 10 | Same sector ID, shop database ID and UID, different shop runtime ID. Seven fleets loaded again. |

All three runs reached server initialization and closed the database. The
SDK replayed all 163 archived events across nine distinct topics with no
missing IDs, reported evictions or incomplete payloads. A live subscription
received snapshots and deltas. A forced save produced a counter increment
and both phases. Normal shutdown produced a gap and a stopped file.
Resuming with an earlier epoch produced a reset. An earlier session's
archive remained readable after restart.

The journal observer also issued an `unsupported` resync during generation
before reporting committed keys. Consumers must reconcile on resync.
StarLoader could not resolve the provisional mod ID on the external directory
in the isolated network. The first launch logged missing default files and
an unavailable console. Later runs used a private input pipe. No companion
write or archive failure appeared in the three runs.

This trial had no connected client. Player actions, trading, industrial
production, client negotiation, sustained load and individual tick overhead
remain unqualified on a live server. Contiguous event IDs only establish
continuity after the companion observed the callbacks.

## Dedicated server and archive verification (2.3.0)

On 2026-12-14, the earlier SDK revision passed 4,584 tests with Node.js
24.24.0, JDK 24, HSQLDB 2.3.4 and the CI pin for Decoder 2.5.0. The
per-file gate covered all 65,591 lines and 12,317 branches across 97
TypeScript files. The documentation gate covered 5,736 declarations,
including private members. The 17 subscription tests also passed separately.
The packaged SDK passed both the Admin private runtime and DynMap layout
checks. The distribution gate checked 441 package files and the catalog
for all 16 models and 42 topics.

The local Java check against StarMade 0.304.7 calls `StarLoader.enableMod`
with the actual companion manifest. It varies the launch, server, client
and single-player flags across all 16 combinations. Only the dedicated
combination starts the companion. The check verifies absent listeners,
writer and companion files on denied startup, then simulates a client flag
during operation and checks that no client observations reach the files.
A distribution check also enforces both manifest booleans.

The Java-to-Node test received 94 observations across 42 documented topics,
then replayed 1,120 events from saved chunks after shutdown. It checked the
actual field names against the catalog and exercised inventory sub-stacks,
role masks, admin list sizes, individual edits, factory output and default settings. A separate
8,195-event burst with a blocked output directory retained the last 8,192
events and reported three losses. JaCoCo 0.8.13 measured 374/374 lines and
176/176 branches across four classes with per-class checks. The test uses
synthetic game objects and a temporary directory. It does not launch a live
multiplayer session or measure dedicated server tick overhead.

## Earlier detailed StarLoader monitoring (development baseline)

On 2026-12-14, Node.js 24.24.0, JDK 24, HSQLDB 2.3.4 and the linked
Decoder 2.5.1 passed 4,582 tests. All 97 executable TypeScript files reached
100% lines and branches individually. JSDoc covered 5,728/5,728 declarations,
including private members. A separate checkout with the CI pin for Decoder
2.5.0 passed 15 subscription tests and the packaged Admin and DynMap layout
checks. These checks do not run the applications against a multiplayer world.

The local companion check used StarMade 0.304.7, synthetic server objects,
the StarLoader event dispatcher and scheduler, and a separate Node process.
It received 38 observations across 36 topics, including a batch of 50 block
additions and one removal. JaCoCo reported 255/255 lines and 88/88 branches,
with zero misses per class across four classes. The distribution check compares
the [monitoring matrix](SDK.md#monitoring-coverage) and event catalog against
the source declarations. Test coverage measures executed code. It cannot
establish which callbacks a particular server or third-party mod will emit.

A local read-only timing check used 1,024 synthetic trade events and entity
rows with IDs, position and HP. After five warmups, 50 full reads from a
temporary in-memory filesystem gave the following timings while other tests
were running. These figures exclude Java collection, file replacement, diffing
and polling delay. Profile the game thread separately before deployment.

| Rows | File bytes | Median (ms) | p95 (ms) |
| ---: | ---: | ---: | ---: |
| 100 | 144880 | 3.50 | 5.17 |
| 1000 | 347380 | 5.49 | 7.92 |
| 10000 | 2408380 | 45.09 | 65.69 |

## Earlier counter-only validation (2.3.0 development)

On 2026-12-14, local validation with Node.js 24.24.0, JDK 24 and HSQLDB
2.3.4 passed 4,575 tests. All 96 executable TypeScript files reached 100%
lines and branches individually. The JSDoc check covered 5,684 declarations,
including private members. The package checks passed in both consumer layouts.

The separate JVM in `tests/sdk/changes.test.ts` writes to a disposable database.
Assertions cover exact keys, commit, rollback, checkpoint recovery and shutdown.
See [notification latency](PERFORMANCE.md#external-change-notifications).
The separate `mod/verify.sh` gate exercised the installed StarLoader API with
synthetic events and a Node consumer. JaCoCo 0.8.13 reported zero missed
lines or branches in both companion classes. A live multiplayer session
remains untested. No game sources or server JARs are distributed.

## Version 2.2.0

The final release candidate passed 4,567 tests on each runtime. The
release uses the same SDK source and tests. The build toolchain changed
after the candidate to support downloads on fresh machines.
All 94 executable TypeScript files reached 100% line and branch coverage
individually. JSDoc covered all 5,644 declarations including private members.
The Linux x64 checks used OpenJDK 24.0.2 and Decoder 2.5.0.

| Node | Lines | Branches | Offline installation |
|---|---:|---:|---|
| 22.12.0 | 64,955 | 11,980 | Admin and DynMap passed |
| 24.24.0 | 64,955 | 12,012 | Admin and DynMap passed |

The two candidate archives matched byte for byte. The local GitHub Packages
repack preserved all 2,725 paths. The [dependency audits](#dependency-check-12-december-2026)
reported zero findings.

## December 2026 SDK work in progress

### Final six experiments

The [final measurements](PERFORMANCE.md#final-six-decisions) cover B03,
B08, B12, H01, H03 and H04 on 12 December 2026. Four opt-in paths were
adopted. The direct byte and update probes remain benchmarks only.
The [inventory](INVENTORY.md) records 152 implementations and two
completed evaluations in the original order. No experiments remain open.

The final `npm run validate` in an isolated copy passed 4,566 tests.
All 94 executable TypeScript files individually passed the blocking
100% line and branch thresholds (64,949 lines and 12,010 branches).
JSDoc covered 5,644 of 5,644 declarations including private members.
These coverage totals exclude Java and standalone scripts. The source,
tests and compiled runtime matched the working tree. The 429-file npm
archive passed strict consumer compilation and runtime checks in both
layouts. The SDK type contracts, CLI checks and workflow lint passed
locally. No remote release or CI run was performed.

The new integration tests in `tests/sdk/experiments-next.test.ts` check
pool admission and lease reuse, anonymous timings, disposable CLI startup,
nullable strings and rollback, modified snapshots, invalid copies, queue
saturation, abort, idle expiry, rejected reads, restart and disposal.
The public and internal API references regenerated identically. Compared
with v2.1.0, the local API report lists 362 additions and 12 changes.
The only removed source declaration is RowId, which is still re-exported.
The offline package passed both Admin and DynMap checks with 2,706 files,
including actual worker reads and Decoder 2.5.0 at 969aff6.

### Follow-up on the 16 experiments

On 12 December 2026, npm run validate passed 4,561 tests after the
[follow-up](PERFORMANCE.md#follow-up-on-the-16-experiments). All 92 executable
TypeScript files individually passed the blocking 100% line and branch
thresholds. Totals were 64,665 lines, 12,028 branches and 2,605 functions.
JSDoc covered all 5,618 declarations including private members. The original
sampling test exceeded 30 seconds before bounded sample reuse and passed
in 8.50 seconds in the final suite with the same timeout and assertions.
The SDK contracts, generated references, inventory and workflow lint passed.

The 420-file npm archive passed Admin and DynMap checks, including NodeNext
and bundler compilation and natural exit after importing the offline path.
The bundled installation check verified 2,697 files and both consumer
layouts with Decoder 2.5.0 at 969aff6, Node 20.20.2 and JDK 24.0.2.
These checks ran locally. No remote publication was performed.

### Previous inventory review

On 12 December 2026, npm run validate passed 4,555 tests. All 91
executable TypeScript files reached 100% of lines and branches individually
under the blocking c8 gate. Totals were 64,474 lines, 11,820 branches and
2,581 functions. The JSDoc gate covered 5,605 of 5,605 declarations,
including private members. The TypeScript coverage figures exclude Java,
standalone scripts and probes. Strict SDK contracts, generated documentation
reproducibility, inventory order and local workflow lint checks passed.
This is a local working tree result. No publication or remote run is implied.

The final inventory review adds transaction and cache integration checks
in `tests/sdk/completion.test.ts`, negative and positive TypeScript
contracts, prepared-stream cancellation and telemetry assertions. The
[decision table](INVENTORY.md#decisions-for-the-final-35-entries) links
the public features to the [measurements](PERFORMANCE.md#final-inventory-comparisons).
The API comparison against v2.1.0 found eight changed entries, including
the expanded shared cache statistics. The RowId source declaration moved
and its SDK export remains available.

The packed consumer check verified 416 files and both layouts including
the typed transaction and lookup APIs. The offline installation check
verified 2,693 files with bundled Decoder 2.5.0 at 969aff6 under Node
20.20.2 and JDK 24.0.2. Both installations ran the deep doctor and
a synthetic fleet query. A separate local negative check initialized
the JVM with the correct driver, changed HSQLDB_JAR to an unrelated
temporary file, and confirmed a failing loaded-driver digest despite
a successful block read. The JVM kept its original driver. The system
Java runtime lacks JNI headers, so offline installation used a complete
JDK with the matching Node headers. The two Java source files reviewed
in the repository implement the project helper and its build script.
Neither the package nor the working file inventory contained game sources.

### Earlier verification

An earlier 12 December development build passed 4,545 tests with Decoder 2.5.0
and java 0.18.0 on Node 20.20.2. All 88 executable TypeScript files
individually reached 100% line and branch coverage under the blocking
c8 gate. Totals were 64,130 lines, 11,616 branches and 2,550 functions.
All 5,575 declarations passed the JSDoc check, including private members.
These totals exclude Java and standalone tools. Strict SDK type contracts
also passed. The report IDs match the original research order.

The local archive contained 404 files. Both Admin and DynMap consumer
layouts passed compilation under NodeNext and bundler resolution and
ran the new projection, transaction, inspection and cleanup assertions.
The command help and exit-code checks passed. The v2.1.0 API comparison
reports one removed source declaration for RowId. Its definition moved
to core/RowId and the SDK still re-exports the type. The comparison also
reports seven changed entries. Review the [SDK guide](SDK.md) before
upgrading. No remote CI run or release is implied.

Run `node tools/verify-generated.mjs` to check seeds 13, 4099 and
65537 against SQL after atomic inserts. The probe reduces each 26-row
duplicate-key failure to the two colliding rows and verifies rollback.
`node tools/verify-projections.mjs` confirms that the three PUBLIC
metadata queries exclude a second schema and preserve the order and
uniqueness of a composite index. Three fleet memberships share two
distinct entity keys.

The extended JDBC checks use only disposable worlds. Two concurrent
editors produced one successful update and one field conflict. A 201-key
lookup used three queries and the same budget rejected an extra read.
Trade summaries needed two queries plus one explicit item fetch. Two
separate diagnostic worlds retained independent state. Run
`node tools/verify-extended.mjs` after building.

An earlier development tree with Decoder 2.5.0 passed 4,526
tests on Node 20.20.2 with java 0.18.0. The per-file gate accepted all
86 executable TypeScript files, covering 63,638 lines and 11,288 branches.
JSDoc covered 5,546 of 5,546 declarations including private members.
The extracted archive had 396 files. The separate offline install probe
verified 2,673 paths per bundled package on each of three Node versions.

An earlier local validation with Decoder 2.5.0 passed 4,517 tests.
All 84 executable TypeScript files reached 100% lines (63,412) and
branches (11,179) individually. All 5,516 declarations passed the JSDoc
check, including private members. The packed consumer checks passed for
both layouts with 388 archive files. This covers the TypeScript SDK, not Java or benchmark scripts.

An earlier local c8 run on 12 December passed 4,487 tests with 62,322 lines
and 10,600 branches covered across 76 executable TypeScript files. The
per-file gate remained enabled. The JSDoc check covered 5,410 declarations.
The linked Decoder changed to 2.5.0 during development. These local checks
preceded the CI pin update to 2.5.0. The packaged consumer checks
also passed after the dependency change. A separate local pipeline smoke
test covered a slow sink, an aborted pipeline and a failing sink.

The [inventory](INVENTORY.md) has 154 entries including 152 implemented
and 2 evaluated proposals. Run `node scripts/check-inventory.mjs`
to check the IDs, report order and counts. This check covers the inventory
structure. Evidence for each behavior comes from tests and measurements.
References below identify changes, not release approval. A measured experiment
is not automatically a default setting.

| Inventory IDs | Implementation and evidence | Remaining limits |
|---|---|---|
| C04, F09, H09 | [Timeout, retry and shutdown](SDK.md#retry-and-shutdown). The tests hold a cursor and a transaction, refuse new work and check cleanup failures. | Only SDK-generated reads opt in. Native teardown can outlive the grace period. |
| C10, G03 | [Slow export sink](PERFORMANCE.md#export-sink-timing) and 50 concurrent missing-key reads on a snapshot. | Timing includes scheduling. Lookup coalescing is instance-local. |
| G02, I03, I05–I06 | [Table profiles](SDK.md#cost-limited-table-profiles) with exact counts, row and distinct limits, separate structural cache, scoped data invalidation and detached return values. | Per-statement timeout. External writes and direct JDBC access require explicit invalidation. |
| I11 | Performance provenance identifies monitor, connection health and fallback. Report views label missing measurements as unavailable. | Legacy numeric fields can contain placeholders. Check provenance before interpreting values. |
| L14 | Generated visibility batches use seeds 13, 4099 and 65537, compare an independent model to SQL, force rollback and check composite pagination with three projections. | Failures identify the seed and offending row or key. The generated JDBC probe shrinks injected duplicate keys to two rows. |
| C06, E07–E08 | [Traversal](SDK.md#traversal-and-optional-prefetch), grouped ancestors, missing flagships and one-block lookahead. | Prefetch waits for an outstanding fetch on early exit. |
| F03–F04, H07 | [Foreign-key and update grouping](PERFORMANCE.md#foreign-keys-and-contiguous-updates) and [health scheduling](PERFORMANCE.md#health-probe-scheduling). | Disposable probes only. |
| F07, H06 | [Window and admission experiments](PERFORMANCE.md#request-windows-and-admission). | No production scheduling policy. |
| H03, I12, J13 | [Warm process, disposable plans and revision reuse](PERFORMANCE.md#traversal-child-processes-and-archive-reuse). | Fixture-specific probes. |
| I10, J06, J09, K04 | [Report output](SDK.md#traversal-and-optional-prefetch), [semantic comparisons, previews and shareable errors](SDK.md#document-review-and-diagnostic-sharing). | Existing report formats and logs remain separate. |
| A09 | [Wall-clock checks](API.md#jdbc-wall-clock-values) over 16 combinations. | Zone-free timestamps only. |
| B03, B08, B12 | [Java bridge alternatives](PERFORMANCE.md#java-bridge-alternatives). | The [final campaign](PERFORMANCE.md#final-six-decisions) supports B03 for nullable string batches. B08 and B12 remain closed. |
| H04, H08 | [Connection expansion](PERFORMANCE.md#connection-expansion) plus transaction safety tests. | No automatic tuning. |
| D14, I02, I07, I09 | [Generated keys, named projections and structural diffs](SDK.md#reusable-projections-and-structural-snapshots) with a three-query budget. | Live-to-live diffs include generated names. Deep analyzer and model comparisons remain separate. |
| E18–E19, F01–F02, F05, F11–F12, G01 | [Atomic SDK writes](SDK.md#atomic-writes-on-a-disposable-world), two concurrent increments, conditional rename, cleanup and rollback after 105 observations. | Use tx.controller for bound projections and writes. Legacy controller instances acquire separate leases. |
| G03–G04, G08–G09 | [Snapshot lookups](SDK.md#read-only-snapshot-lookups) with abort, eviction, failures and late completion checks. | Fresh and cached policies work on writable worlds. Only snapshot mode can retain misses. |
| L05 | Six clean offline installs, two per runtime. See the [package probe](#offline-package-installation). | Local Linux x64. Remote matrix pending. |
| B07, E04, E06, H10 | [Block sizes, query shapes and exit watchdog](PERFORMANCE.md#jdbc-block-size-relationships-and-process-lifetime). | Neither child exited within 15 seconds. |
| A10, B06, B09–B11 | SMR1 version and layout checks, in-place text decoding, positional duplicate labels in exact mode and fallback diagnostics. | Oversized Java frames fail at 16 MiB. No partial cursor restart. |
| B01–B02 | [Single-lease experiment](PERFORMANCE.md#jdbc-handles-and-decoder-experiments) checks handle and layout reuse. | Capacity one with alias, schema epoch, type and session changes tested. |
| C01, C03, C05, H05 | Prepared streams, explicit cursor requirement, queue cancellation and admission limits. | Cancellation is cooperative after checkout. The stream deadline covers admission and pauses. Native preparation and cleanup may settle later. |
| C07–C10 | CSV and NDJSON sink, durable page checkpoints, readiness and sink timings. | A failed page may replay. |
| D03, D12–D13, D15 | Offline placeholder descriptions, numeric sums and counts, positional tuples and diagnostic opt-in. | No consistent timing benefit for tiny projections. |
| E01–E03, E10–E17 | Compact fleet cards, territory, station, route and conversation pages, player names, effects and sector counts, storage usage. | The legacy summary retains fixed fields. The new projection uses per-parent shares. Name search matches exact account or display names. |
| F06, F08, F10 | Unsupported RETURNING detection per controller, safe counter checks and transaction-scoped binary edits. | Numeric sequences remain restricted to safe integers. |
| G05–G07, G10 | Query executor recency, byte estimates, volatile expression bypass and bounded history. | CacheManager measures binary views and maintains recency independently of the query cache. |
| J01–J05, J07, J10, J14 | Grouped cells, immutable internal bindings, edit descriptions, changed ranges, validation and offline file lookup. | Transient JDBC block size is independent of the output budget. The optional window helper has a separate byte budget. |
| J11–J12 | [Decoder edit and pool experiments](PERFORMANCE.md#jdbc-handles-and-decoder-experiments). | Synthetic files only. |
| K05–K10, L14 | Driver hash, JDBC probe, command help and read-only routes, seeded page and projection checks. | The deep check requires the optional helper. |
| L08–L09 | Release manifest and file-list verification against the existing release. | Validation below covers a local repack. No publication. |
| A01–A02, L13 | Explicit values in row-stream-jdbc.test.ts exercise both JDBC paths, including dates, bytes, null primitives, scaled decimals and BIGINT. | Exact conversion requires opt-in. The Java helper has functional tests, not a Java coverage percentage. |
| A03–A05 | Cache ownership, preview snapshots and cursor limits are checked in row-stream-jdbc.test.ts and workflow.test.ts. | Preview observers must return serializable data. |
| B04–B05 | Regular block reads, streamed exact values and parameterized caps are exercised on HSQLDB. | Block selection remains optional. |
| D01–D02, D10, M01 | Projection descriptors, key handling, positional lookups and hasMore have workflow and compile-time checks. | Positional lookup requires one integer key. Paging supports composite keys. |
| D04–D06 | Literal searches, comparisons, ranges, IN and grouped conditions on select calls. | The same predicates apply to ordered pages. |
| A06–A08 | Signed grouped and facade keys, controller retry, concurrent closure and handle invalidation. | Use toExactJSON for signed model keys. Legacy serialization remains unchanged. |
| C02, D07–D11, K11 | Composite and text paging, typed iterators, cardinality helpers and synthetic tables. | No shared transaction across pages. |
| E05, I01, I04, I08 | Bounded viewport and grouped SDK catalog with optional totals. | The deep schema analyzer remains separate. |
| K01–K03 | Operation budgets, reader selection, payload estimates, mapping time, duration percentiles and pool snapshots. | Positional parameterized module only. |
| L01, L04 | Strict NodeNext and bundler checks on the extracted SDK use linked dependencies. The [bundled probe](#offline-package-installation) installs into isolated Admin and DynMap layouts. | Existing applications remain unchanged. |
| L03 | Clean build and live edits of both SDK declarations and Java helper verified on a disposable checkout. | Restart JVM after rebuilding Java. |
| L11 | JSDoc and API generation include generated row members. The consumer check compiles and runs the fleet, inspector and atomic recipes extracted from the guide. | Negative projection tests are in tests/sdk/types.contract.ts. |
| E09, E20 | Two trade queries and a range-allocation example with persisted sequence checks. | See [measurements](PERFORMANCE.md#local-sdk-comparison-12-december-2026). |
| K12–K13 | [Recovery actions and SDK examples](SDK.md#error-recovery). | Actual application deployments remain outside the test. |
| L06–L07, L12 | Linked revision checks, project links and raw timing samples. | Bundled candidates carry Decoder version, mode and commit. Historical published archives are unchanged. Remote workflow pending. |

The [startup experiment](PERFORMANCE.md#fresh-process-startup-profiles)
covers H01–H02 without changing module defaults. L02 adds a [standalone doctor import](PERFORMANCE.md#diagnostics-import-cost). L10 adds a local API comparison, described in the
[API guide](API.md#reviewing-compatibility-against-v210).
The [inventory](INVENTORY.md) identifies open work by report ID. See [SDK examples](SDK.md) for the public contracts.

### Offline package installation

On 12 December the native bridge java 0.16.2 failed to compile under Node
24.24.0 in the V8 indexed getter. The lockfile now selects java 0.18.0
and nan 2.30.0. The earlier Node 20 compatible build passed the following local checks
on Linux x64, with OpenJDK 24.0.2, HSQLDB 2.3.4 and Decoder 2.5.0 at
`969aff69732b0b1c003b2ed5ce828e12cc772989`.

| Node | ABI | Admin layout | DynMap layout |
|---|---:|---|---|
| 20.19.0 | 115 | Deep doctor and query passed | Deep doctor and query passed |
| 22.12.0 | 127 | Deep doctor and query passed | Deep doctor and query passed |
| 24.24.0 | 137 | Deep doctor and query passed | Deep doctor and query passed |

After building both projects, set `JAVA_HOME` to a complete JDK and set
`HSQLDB_JAR`. Run `node scripts/check-bundled.mjs` with the matching Node
headers available to node-gyp. Preparing dependencies from the two
lockfiles can require the registry. The subsequent two npm installs use
offline mode and a private empty cache. The test removes third-party
logs and Java example archives from its temporary staging area, checks the
file list and installs the bundled SDK in isolated Admin and DynMap layouts.
Both import from the package root, run `doctor --deep` and read a synthetic
fleet. The archive is disposable unless an explicit output directory is passed to the check. The two applications retain their existing
imports and deployment settings.

The installed probe records Node, ABI, architecture, JDK, Decoder revision,
dependency mode, file count and archive SHA-256. The Decoder check uses
the workflow revision and the lockfile version. Local changes to its
source, build scripts, native files, CLI, manifest, lockfile or TypeScript
configuration block timing. Rebuild before measuring because Git cannot
identify stale ignored build outputs.

### Release archive checks

The historical npm archive for v2.1.0 contains Decoder 2.3.0. Its SHA-256
matches the previous publication workflow. A local GitHub Packages repack
preserved all 2,602 paths. The manually dispatched workflow now reads
`.github/release.json`. Check the archive with `node scripts/check-release.mjs
archive.tgz pack.json` before publishing. The manifest binds version,
Decoder version, compressed SHA-256 and SHA-256 of sorted package-relative
paths joined with LF (no final newline). For a new release review the actual
path list and the dependencies before updating those values. The workflow
checks the existing prohibited file patterns independently.

### Dependency check (12 December 2026)

The stable 2.2.0 lockfile pairs node-gyp 13.2.0 with tar 8.1.7.
The older node-gyp called tar with a stream API that tar 8 no longer
accepts. This failed on GitHub Actions when the headers were downloaded,
although local header files had worked. Fresh cache checks on Node
22.22.2 and 24.24.0 downloaded headers and verified their checksums.
The supported Node range is `^22.22.2 || ^24.15.0 || >=26.0.0`.
Both stable lockfile audits returned zero findings.

The earlier 2.2.0-rc.1 candidate required Node.js 22.12.0 and used
java 0.18.0 and node-gyp 12.4.0 and pins tar 8.1.7 via npm overrides.
The previous candidate used tar 7.5.24. Its production audit reported
three high-severity packages and the full audit reported two. Both
reports traced the finding to tar. Both lockfile audits now report zero
findings (`npm audit` and `npm audit --omit=dev`, 12 December 2026).

Clean installs with strict engine checks compiled the native bridge on
Node 22.12.0 and 24.24.0. On both runtimes, node-gyp also extracted
the matching local headers from a tarball using the overridden tar
dependency. The extracted node.h matched the input byte for byte.
The offline installation check verifies the tar version inside the
installed package. This matters because a consuming project does not
inherit the SDK's root npm overrides.

## Initial audit findings

| Finding | Fix and evidence |
| --- | --- |
| The pool assigned the same connection to two borrowers concurrently | The pool reserves connections before any wait and counts pending creations toward capacity. Pool concurrency and lifecycle tests cover these guarantees. |
| The global pool ignored the requested world | Each factory owns pools keyed by URL and configuration. JDBC tests cover separate databases and managers sharing one database. |
| The pool retained transaction options | Transactions restore the original options and use native rollback. The pool invalidates completed contexts and discards sessions it cannot restore. |
| Different queries collided in the cache | Cache keys preserve the exact SQL and limits. Mutations invalidate the cache, and stale in-flight results are discarded. |
| Execution timeouts were ignored | JDBC receives the timeouts. After cancellation, the session waits for the operation to finish before it can be reused. |
| Disabling metrics also disabled SQL validation | Validation runs independently and prevents execution if the validator fails. |
| ESM models used `require` | ESM imports and deferred relationship resolution are covered by decoding and model tests. |
| The `starmade-db/interfaces` export was missing | The entry point was added. Resolution of all six package exports and their declarations was verified. |

[Controller behavior and JDBC guarantees](#controleurs-et-garanties-jdbc)
covers additional guarantees. Tests cover HSQLDB aliases, BIGINT IDs,
concurrent allocations, composite keys, JDBC errors, cancellations, and
private methods.

## Method

`npm run validate` checks types, JSDoc descriptions, and coverage of all
executable TypeScript files in `src`. The command enforces 100% line and
branch coverage **per file**. Only `.d.ts` declaration files are excluded.
The coverage thresholds are met without coverage exclusion annotations.

The JSDoc check walks module declarations and class, interface, and enum
members, including protected and private members. It verifies that each
has a description. The guides and comments were also reviewed for
accuracy. The [public](api/reference.md) and [internal](api/internal.md)
references are generated from the same declarations.

Each run uses a temporary copy of `tests/sandbox` and in-memory HSQLDB
databases. The driver is `/srv/StarMade/lib/hsqldb.jar`. The isolated JVM
startup tests run before the native bridge starts in the main test process.

## StarMade-Decoder 2.3.0 SDK integration — December 11, 2026

`npm run validate` passes with **4,476 tests** and meets the enforced
thresholds of 100% line and branch coverage in each of the **72 executable
files**, with no skipped tests. The suite runs on a working copy with
Node.js 20.20.2, OpenJDK 24.0.2, the local HSQLDB driver, and the
StarMade-Decoder `v2.3.0` archive.

| Metric | Covered / total |
| --- | ---: |
| Lines | 61,900 / 61,900 |
| Branches | 10,395 / 10,395 |
| Functions | 2,404 / 2,404 |
| Public, protected, and private JSDoc declarations | 5,208 / 5,208 |

Verification covers diagnostics for corrupt cells, BIGINT precision, two
concurrent writes for the same revision, conflicts caused by a change in
binary padding, and cache invalidation. It also covers entity and blueprint
inspection, targeted reads of SMD3 segments, operation-specific tag
extensions, and previews of inventory, tag, and catalogue edits. The SDK
TypeScript contracts compile. The per-file counts are written to
`coverage/coverage-summary.json`.

The `StarMade-DB validation` workflow runs the suite and enforces the
thresholds on pushes to `main`, tags matching `v*`, and pull requests
targeting `main`. It builds StarMade-Decoder from the commit tagged
`v2.3.0` and verifies the checksum of the HSQLDB 2.3.4 driver fetched from
Maven Central. The distribution check verifies that the tag, manifest,
and npm lockfile agree, then checks the Git and npm file inventories.

The npm audit on December 11, 2026 still reports high-severity advisories
in the JNI build chain involving `tar` 7 and its dependents. The patched
versions of `tar` require Node.js 22. Version 2.1.0 retains Node.js 20 support,
and those advisories remain open.

## Compatibility with StarMade-Decoder 2.3.0 — December 11, 2026

StarMade-DB with its SDK tools was verified against the StarMade-Decoder
`v2.3.0` archive (`1b9b8f0`) and `fast-xml-parser` 5.12.1. Its database
codecs are identical to those in 2.2.0. The Python oracle passes for Java
remote controls and zlib-compressed prices.

`npm run validate` passes with **4,469 tests**, **5,140 JSDoc declarations**,
and **100% line and branch coverage in each of the 68 executable files**
(61,524 lines and 10,284 branches). The TypeScript contract for SDK
projections also compiles. Verification uses Node.js 20.20.2, OpenJDK
24.0.2, and the local HSQLDB driver on a copy of the fixture.

## SDK developer workflows — December 11, 2026

Verification with Node.js 20.20.2, OpenJDK 24.0.2, the world's HSQLDB
driver, and StarMade-Decoder 2.2.0 passes with **4,469 tests**. Each of the
**68 executable files** reaches 100% line and branch coverage
(61,524 of 61,524 lines and 10,284 of 10,284 branches). The JSDoc check
verifies all **5,140 declarations**, including private and protected
members and generated types. The TypeScript projection contracts compile
with the expected errors for invalid filters and columns.

Verification covers the CLI, creating and closing the synthetic world,
fleet relationships, BIGINT IDs, and diagnostics and diffs for a binary
edit previewed on a copy. The package includes the executable, declarations,
and [SDK guide](SDK.md). The fixture is generated on demand from synthetic data.

## JDBC optimizations — December 11, 2026

`npm run validate` passes with **4,459 tests**. The exact counts confirm
that each of the **61 source files** meets the enforced thresholds.

| Metric | Covered / total |
| --- | ---: |
| Lines | 60,842 / 60,842 |
| Branches | 10,064 / 10,064 |
| Functions | 2,348 / 2,348 |
| Public, protected, and private JSDoc declarations | 5,031 / 5,031 |

The suite runs against an isolated StarMade-Decoder 2.2.0 package, with
Node.js 20.20.2, OpenJDK 24.0.2, and the local HSQLDB driver. The new
verification scenarios cover JDBC types, ordering and duplicates, early
cursor termination, returning connections to the pool, and rolling back
a partially failed batch. The test for 100 concurrent allocations takes
520 ms, below the five-second threshold. The package includes the
project's own JDBC helper and contains no game source code or binaries.
The [performance report](PERFORMANCE.md) provides the timings and
reproduction command.

## Compatibility with StarMade-Decoder 2.2.0 — December 11, 2026

StarMade-DB 2.0.2 (baseline `d338385`) was verified with StarMade-Decoder
`v2.2.0` (`e678f2e`). Its database codecs are identical to those at tag
`v2.0.2`. The Decoder's independent binary oracle also passes.

`npm run validate` ran with Node.js 20.20.2, OpenJDK 24.0.2, and
`/srv/StarMade/lib/hsqldb.jar` on a copy of the HSQLDB fixture. All
**4,436 tests** pass. Each of the 60 source files meets the enforced
thresholds, with 60,554 of 60,554 lines and 9,883 of 9,883 branches
covered and no new exclusions. The JSDoc check verifies all 5,008
declarations, including private and protected members. c8 writes its
reports to `coverage/` in the run directory.

## Verified results after the fixes — September 23, 2026

All **4,436 tests** pass in `npm run validate`, with none skipped.
Each of the 60 source files meets the enforced thresholds.

| Metric | Result |
| --- | --- |
| Lines | 60,554 / 60,554 — 100% |
| Branches | 9,881 / 9,881 — 100% |
| Functions | 2,331 / 2,331 — 100% |
| Public, protected, and private JSDoc declarations | 5,008 / 5,008 — 100% |

The API references were regenerated. The JDBC verification for the new
columns, the independent binary contracts, and the 13 SQL examples all
pass. The sibling Decoder repository passes 1,547 tests with none
skipped and passes its exact per-file coverage check, covering all
28,422 lines and 8,870 branches. Its JSDoc, installed package, source
boundary, and Python interoperability checks pass. The JDK reads the
corrected price data successfully, and the StarMade-3D consumer passes
its TypeScript check.

The npm package inventory was checked. It contains 285 files and no
game Java source or binaries. Both repositories shipped the fixes in
version 2.0.2. The c8 reports are in `coverage/` in each repository, and
the verification logs are in `/tmp/starmade-db-compat-20260923/`.

## Verified results — September 12, 2026

All **4,413 tests** pass in `npm run validate`, with none skipped.
The c8 measurements reach 100% in each of the 60 source files.

| Metric | Result |
| --- | --- |
| Lines | 60,461 / 60,461 — 100% |
| Branches | 9,835 / 9,835 — 100% |
| Functions | 2,322 / 2,322 — 100% |
| Public, protected, and private JSDoc declarations | 4,997 / 4,997 — 100% |

The production build (`npm run build:prod`) and final JSDoc check pass.
The full npm audit reports **0 vulnerabilities**. All six package
exports and their declaration files resolve correctly. The HTML report
is written to `coverage/index.html` and the detailed counts to
`coverage/coverage-summary.json`.

## Documented limitations

The `starmade-decoder` dependency is linked to the sibling repository.
A standalone installation requires providing that dependency. The
HSQLDB driver must match the database. JDBC streaming holds a connection
until iteration ends. Analysis scores are estimates, cache
recommendations are advisory, and exporting metrics over HTTP is
unsupported. See the [README](../README.md) and [API guide](API.md).

## Cleanup and compatibility results — September 20, 2026

Verification of the cleaned-up repository with the local Decoder 1.6.0
passes with **4,427 tests** and no skipped tests. Each of the 60 source
files meets the existing enforced thresholds of 100% line and branch
coverage.

| Metric | Result |
| --- | --- |
| Lines | 60,500 / 60,500 — 100% |
| Branches | 9,849 / 9,849 — 100% |
| Functions | 2,324 / 2,324 — 100% |
| Public, protected, and private JSDoc declarations | 4,999 / 4,999 — 100% |

The getting-started and API guides were combined in [API.md](API.md),
and the controller guarantees are grouped below. The cleanup removed
obsolete JDBC prototypes, Mocha and ts-node configurations, and the
empty TypeScript project. The test runner, both active build
configurations, the explorer, and the generated references remain in
use. IDE caches, intermediate build files, reports, and experimental
SQL data were removed from Git tracking and kept locally.

The three original binary failures were reproduced before cleanup and
fixed after an explicit scope extension. The
[binary-format evidence](SCHEMA_VALIDATION.md#decoder-compatibility--september-20-2026)
supports the new assertions for Java remote-control serialization, strict
errors on truncated data, reads of 16- and 19-byte resource cells, and
rejection of lossy conversion. The HSQLDB fixture and SQL data were
preserved as-is.

Verification on a disposable copy covered the README and API read and
transaction examples, exploration of `PLAYERS`, and a JDBC
`INSERT`/`SELECT` round trip checking the exact bytes for 16-byte resource
cells and Java remote controls. A JDK `ObjectInputStream` also read the
model's output. The public and internal references were regenerated and
local Markdown links checked. The tests run without game source files
and the repository includes none.

<a id="controleurs-et-garanties-jdbc"></a>

## Controller behavior and JDBC guarantees

This supplement describes controller behavior verified against the documented
[StarMade schema](SCHEMA_VALIDATION.md), the game Java sources consulted privately (not redistributed),
and isolated copies of the HSQLDB fixture. Tests never require writing to a running
StarMade world.

### Reads, identifiers and statistics

`findById(id, {skipCache: true})` reads the current database state without reading or
populating the controller cache. Sequence allocation uses this mode before its
compare-and-swap update.

Controller sort columns must exist in the model schema. Sort direction is `ASC` or
`DESC`; limits and offsets must be nonnegative safe integers. A zero limit means
no controller limit. Invalid options fail before cache access or SQL execution.

Computed SQL aliases use quoted lowercase names so JDBC preserves the names consumed
by controller statistics. Counts, grouped distributions and maximum identifiers are
checked against real fixture queries; JDBC uppercase column labels must not silently
turn these results into zero.

### Mutations and generated identifiers

For an auto-increment primary key omitted from `create`, when a returned record is
requested, the INSERT and identity lookup execute on the same JDBC connection before
it is released. Explicit primary keys, including zero, are preserved. BIGINT identities
returned as strings retain their exact value beyond JavaScript's safe integer range.
An unsuccessful query or unusable generated identity rejects the operation.

Nullable composite foreign keys follow SQL `MATCH SIMPLE`: if any component is null
or undefined, no parent lookup is required. StarMade's `-1` sentinel also represents
an absent reference. Fully specified references are checked against their parent.

`EffectsController.removeEffectsFromEntity`,
`PlayerMessagesController.markAllAsRead` and `VisibilityController.clearObserver`
return the affected-row count reported by JDBC, including zero.

Where a bulk operation exposes `batchSize`, it must be a positive safe integer. When their stop-on-error
option is selected, the first failure stops all subsequent batches. A bulk operation
is not automatically transactional; already completed records remain completed.

### Fleet membership and docking

Fleet membership is stored with an `ID` primary key. Composite convenience methods
resolve `(FLEET_ID, ENTITY_ID)` before changing or deleting that membership. A failed
lookup is propagated; a missing membership produces the documented missing-record
result.

Docking filters use `DOCKED_TO`, fleet membership and entity type. Stations have
`ENTITIES.TYPE = 1`. Flagship filtering compares `FLEETS.FLAGSHIP_ID` with the member's
`ENTITY_ID`; there are no `DOCKING_STATUS` or `IS_FLAGSHIP` columns.

`EntitiesController.findEntities({dockedToId})` filters children by their actual
`DOCKED_TO` parent. Dependency checks and docking-chain traversal use this relationship,
including children beyond the first 100 rows. Root, untouched and spawned predicates
remain grouped when combined with other filters.

### Coordinates and sequences

Sector coordinates are global; `(X, Y, Z)` is unique independently of `STELLAR`.
Coordinate-conflict checks preserve a zero excluded identifier. Sector protection
filters accept only documented numeric protection flags.

On HSQLDB, sequence allocation falls back to an optimistic compare-and-swap update.
An ID or range is claimed only when that update affects exactly one row. Contention
retries re-read uncached state and stop after 100 attempts. Batch sizes must be positive
safe integers and may not exceed 10,000. Concurrent allocation tests assert unique
individual IDs and disjoint ranges.
