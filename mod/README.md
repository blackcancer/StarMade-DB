# StarMade DB Signals

Optional dedicated-server StarLoader companion for StarMade 0.305.11 (build `20261012_094029`) and StarLoader 1.0.
Rebuild Signals 0.4.0 from this checkout when upgrading from 0.304.7.
The mod version and version 1 snapshot contract are unchanged.
See the [dedicated server checks](../docs/QUALITY.md#starmade-030511).
The SDK's [journal observer](../docs/SDK.md#observing-external-commits) works independently.

## Dedicated server requirement

Install the JAR only on a dedicated server launched with `-server`. Leave
the client installation unchanged. The manifest declares `server_mod: true`
and `client_mod: false`. Activation also requires the dedicated launch flag,
StarLoader's dedicated runtime and no client startup. A client, a local
single-player game or an ambiguous startup state leaves the companion idle,
even when all JVM feature flags are set. No listeners, sampling task or
writer are started by the companion in those contexts.

The guards also apply to callbacks, sampling and output after activation.
They rely on the local StarLoader runtime. Anyone controlling the JVM can
modify it. Keep the mod and its private files under the server account.

## Build and verify locally

Run `npm run build` in the repository first. Use a JDK with Java 11 target
support and a local game installation. Provide JaCoCo 0.8.13 runtime agent
and standalone CLI as `agent.jar` and `cli.jar` in one directory.
In its `mock/` subdirectory supply the unmodified Maven Central JARs for
Mockito Core 5.18.0, Byte Buddy and Byte Buddy Agent 1.17.5, and Objenesis
3.3, retaining their artifact-version filenames. Only the test harness uses them.

```sh
bash mod/verify.sh /path/to/StarMade /path/to/test-deps
```

The check uses real StarLoader listeners and synthetic server events in a
temporary working directory. It exercises all 16 combinations of launch and runtime flags, cancellation,
IO recovery, delivery to a separate Node process and listener removal.
It deliberately blocks the output directory first, so an IO warning is expected.
It requires 100% line and branch coverage per mod class. See
`reports/signals/coverage.csv` and `reports/signals/signals.jar`. The JAR
contains only the companion classes and metadata. No game files are bundled.
The optional check requires a local game JAR and runs separately from npm CI.

## Trial on a dedicated test server

1. Check that the provisional local ID 1923202201 in `mod.json` is unused.
   Replace it with an assigned resource ID before public distribution.
2. With the test server stopped, place the verified JAR in its `mods`
   directory. Start StarMade with `-server` and its installation as the working directory.
3. Check `moddata/StarMadeDB/signals` and run the [Node reader](../docs/SDK.md#optional-starloader-activity)
   under the same OS account. The filesystem must support atomic replacement.
4. Trigger a player sector change, faction change or save and compare the
   counters. Stop the test server and remove the JAR to disable the mod.

Listeners increment counters for player sector transitions, proposed entity
faction changes, fleet cache loads, sector unloads and post-save events.
One daemon checks for changes every 100 ms and replaces a small local file.
The format is a version, a session UUID and five ordered counters. The mod
opens no network port. In counter mode no individual player data or coordinates are recorded.
This is an experimental activity indicator. The isolated check does not
exercise a complete multiplayer server or client negotiation.

### Reproduce the dedicated server trial

See the [three-run results](../docs/QUALITY.md#dedicated-server-trial-2026-12-14).
Use an isolated installation, a fresh world and a private console. Enable
all four optional settings below alongside detailed monitoring. Wait for
server initialization and a fresh snapshot. Restart once and pass the
previous event cursor to the reader. Expect a reset.

On the test server console, issue `/load_sector_range 2 2 2 2 2 2` and wait
for sector data. Run `/force_save`, verify both phases and the save counter,
then run `/shutdown 5`. Verify the stopped file and replay the session's
archive. Restart on the same temporary world and load the sector again.
Compare persistent keys for any retained structures. Generated objects
and event totals depend on the world. Stop the test server after the check.

## Player carriers in 0.4.0

With `-Dstarmadedb.live=true`, the server tick samples each player in the
existing private world snapshot. It follows the controlled structure or the
character’s active gravity source through executed rails and legacy docks.
Unloaded parts, cycles, sector mismatches, incomplete links and non-ship
roots yield a null carrier. Proximity alone never confirms boarding.

Reactor ships report `JumpAddOn.getDistance()`. Legacy ships report the
base distance only with a drive collection and zero otherwise. A failed
equipment read leaves the ship ID intact and sets the distance to null.
This is nominal range, independent of jump readiness. See the
[SDK contract](../docs/SDK.md#player-carriers-and-jump-range). Keep the
feed outside public directories. Upgrade relays and readers before removing
any separate carrier collector at a coordinated server maintenance window.

## Detailed monitoring in 0.3.0

Live mode includes [ship jamming and cloaking](../docs/SDK.md#ship-jamming-and-cloaking)
and 44 event topics. Ship observations include independent ships and
docked children. No activation or power state is changed by monitoring.
The observer uses the server's effective state without a viewer. A map
service must apply its own access policy before disclosing hidden ships.

Counters are the default. To enable the detailed feed on a test server, add
`-Dstarmadedb.live=true` before the JVM's `-jar` argument. The default
`-Dstarmadedb.ticks=19` schedules a sample every 20 server ticks in this build.
The scheduler waits at least one tick between runs. Increase this interval
for busy servers and adjust the reader's stale threshold accordingly.

The mod copies scalar state on the server thread. A daemon serializes one
pending sample at a time to `moddata/StarMadeDB/world.json` through atomic
replacement. Newer samples can supersede pending samples. Until another
event arrives, samples reuse the immutable 1,024-event window and its UTF-8
encoding. Rows, timestamps and sequence numbers are refreshed at the same
cadence. A pending sample retains its own view of the event window. Session
startup clears both caches. The 8 MiB limit applies to the whole frame,
including cached bytes. The file contains
sensitive game data including credits, coordinates, combat state and faction
relationships. Restrict its directory to the server account, keep it outside
the web root and never forward the complete file to browsers. No account
names, chat bodies, blueprint names or network addresses are requested for
the feed. Entity UIDs can themselves reveal player-chosen names.

Check the [SDK guide](../docs/SDK.md#live-state-and-server-events) for all
topics, coverage limits and recovery. Exercise a stationary health change,
fleet order, trade, permission check and a server restart. Verify that the
reader drops stale views and reconciles after reconnecting. Compare server
tick duration with monitoring off and on before choosing a sample interval.
Disable the JVM property and restart to return to counters only. A stopped
or stale file is invalid. Remove retained files according to local policy.

### Optional detail and retention settings

Each option below also requires `-Dstarmadedb.live=true`. All default to off.

| JVM option | Effect |
| --- | --- |
| `-Dstarmadedb.inventory=true` | Scan online player inventory stacks on the sampling tick. Export type totals only. |
| `-Dstarmadedb.edits=true` | Report individual block edits and logic connections in addition to aggregate block counts. |
| `-Dstarmadedb.industry=true` | Observe factory output quantities. No recipe, inventory or production state is modified. |
| `-Dstarmadedb.archive=true` | Save event chunks alongside the live view for [offline replay](../docs/SDK.md#reading-saved-events). |

Archive filenames follow `events-<epoch>-<end>.json`. A write is due after
10 seconds, at 1,024 queued events or on disable. The writer retries a failed
chunk separately while accepting up to 8,192 more events. Older pending
events are evicted on overflow and the next chunk reports their count.
Abrupt shutdown or a persistent storage failure may lose unsaved events.
Atomic replacement requires a local filesystem. The mod never deletes saved
chunks. Use a private volume with a quota and arrange retention before
enabling archival. Check free space and move consumed files off the server.
