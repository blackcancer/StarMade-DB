package net.initsysrev.db;

import api.listener.Listener;
import api.listener.events.Event;
import api.listener.events.controller.fleet.FleetCacheEvent;
import api.listener.events.entity.SegmentControllerChangeFactionEvent;
import api.listener.events.player.PlayerChangeSectorEvent;
import api.listener.events.world.WorldSaveEvent;
import api.listener.events.world.sector.SectorUnloadEvent;
import api.mod.StarLoader;
import api.mod.StarMod;
import java.io.IOException;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLongArray;
import java.util.function.Predicate;

/** Server-only hints. No game objects, SQL, names or coordinates cross the listener boundary. */
public final class Signals extends StarMod {
    /** Ordered counters in the v1 file format. */
    private final AtomicLongArray counts = new AtomicLongArray(5);
    /** Registration cleanup in the server lifecycle thread. */
    private final List<Runnable> removals = new ArrayList<>();
    /** Distinguish process restarts from count changes. */
    private final String epoch = UUID.randomUUID().toString();
    /** Private output directory relative to the server working directory. */
    private final Path directory = Paths.get("moddata", "StarMadeDB");
    /** Single writer, stopped on disable. */
    private ScheduledExecutorService writer;
    /** Last successfully published counters. */
    private String previous = "";

    /** Report a persistent storage failure only once per outage. */
    private boolean failed;

    /** Register a constant-time listener and retain its exact removal handle. */
    private <T extends Event> void track(Class<T> type, int slot, Predicate<T> accept) {
        Listener<T> listener = new Listener<T>() {
            /** Ignore client-side and already cancelled activity. */
            public void onEvent(T event) {
                if (event.isServer() && !event.isCanceled() && accept.test(event)) counts.incrementAndGet(slot);
            }
        };
        StarLoader.registerListener(type, this, listener);
        removals.add(() -> StarLoader.unregisterListener(type, listener));
    }

    /** Subscribe once. The server thread never waits for disk writes. */
    @Override public void onEnable() {
        if (writer != null) return;
        track(PlayerChangeSectorEvent.class, 0, e -> e.getOldSectorId() != e.getNewSectorId());
        track(SegmentControllerChangeFactionEvent.class, 1, e -> e.getOldFaction() != e.getNewFaction());
        track(FleetCacheEvent.class, 2, e -> true);
        track(SectorUnloadEvent.class, 3, e -> true);
        track(WorldSaveEvent.class, 4, e -> e.condition == Event.Condition.POST);
        writer = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread thread = new Thread(r, "StarMade-DB signals");
            thread.setDaemon(true);
            return thread;
        });
        writer.scheduleWithFixedDelay(this::publish, 0, 100, TimeUnit.MILLISECONDS);
    }

    /** Replace a bounded snapshot atomically and retry transient IO errors next tick. */
    private synchronized void publish() {
        String data = "v1 " + epoch + " " + counts;
        if (data.equals(previous)) return;
        try {
            Files.createDirectories(directory);
            Path temp = Files.createTempFile(directory, "signals", ".tmp");
            try {
                Files.writeString(temp, data);
                Files.move(temp, directory.resolve("signals"), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
                previous = data;
                failed = false;
            } finally {
                Files.deleteIfExists(temp);
            }
        } catch (IOException failure) {
            if (!failed) System.err.println("StarMade DB Signals could not publish counters: " + failure.getClass().getSimpleName());
            failed = true;
        }
    }

    /** Stop listening and flush the last dirty counters. */
    @Override public void onDisable() {
        if (writer == null) return;
        removals.forEach(Runnable::run);
        removals.clear();
        writer.shutdownNow();
        writer = null;
        publish();
    }
}
