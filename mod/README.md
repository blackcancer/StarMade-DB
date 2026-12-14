# StarMade DB Signals

Optional server-side StarLoader companion for StarMade 0.304.7 and StarLoader 1.0.
The SDK's [journal observer](../docs/SDK.md#observing-external-commits) works independently.

## Build and verify locally

Run `npm run build` in the repository first. Use a JDK with Java 11 target
support and a local game installation. Provide JaCoCo 0.8.13 runtime agent
and standalone CLI as `agent.jar` and `cli.jar` in one directory.

```sh
bash mod/verify.sh /path/to/StarMade /path/to/jacoco
```

The check uses real StarLoader listeners and synthetic server events in a
temporary working directory. It verifies cancellation, client filtering,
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
   directory. Start StarMade with its installation as the working directory.
3. Check `moddata/StarMadeDB/signals` and run the [Node reader](../docs/SDK.md#optional-starloader-activity)
   under the same OS account. The filesystem must support atomic replacement.
4. Trigger a player sector change, faction change or save and compare the
   counters. Stop the test server and remove the JAR to disable the mod.

Listeners increment counters for player sector transitions, proposed entity
faction changes, fleet cache loads, sector unloads and post-save events.
One daemon checks for changes every 100 ms and replaces a small local file.
The format is a version, a session UUID and five ordered counters. The mod
opens no network port. No individual player data or coordinates are recorded.
This is an experimental activity indicator. The isolated check does not
exercise a complete multiplayer server or client negotiation.
