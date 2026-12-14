package net.initsysrev.db;

import api.listener.events.Event;
import api.listener.events.controller.fleet.FleetCacheEvent;
import api.listener.events.entity.SegmentControllerChangeFactionEvent;
import api.listener.events.player.PlayerChangeSectorEvent;
import api.listener.events.world.WorldSaveEvent;
import api.listener.events.world.sector.SectorUnloadEvent;
import api.mod.ModSkeleton;
import api.mod.StarLoader;
import java.io.File;
import java.nio.file.*;

/** Exercise the installed StarLoader API in an isolated working directory. */
public final class VerifySignals {
    /** Check event filtering, actual output, recovery and unregistering. */
    public static void main(String[] args) throws Exception {
        ModSkeleton skeleton = ModSkeleton.fromJarFile(new File(args[0]), true);
        assert skeleton.isServerMod() && !skeleton.isClientMod();
        assert skeleton.getSmdResourceId() > 0;
        Signals mod = new Signals();
        mod.setSkeleton(skeleton);
        Path dir = Paths.get("moddata","StarMadeDB");
        Files.createDirectories(dir.getParent());
        Files.writeString(dir,"blocked");
        mod.onDisable();
        mod.onEnable();
        try {
            mod.onEnable();
            Thread.sleep(250);
            Files.delete(dir);
            Path file = dir.resolve("signals");
            for(int i=0;i<100 && !Files.exists(file);i++)Thread.sleep(25);
            assert Files.readString(file).endsWith("[0, 0, 0, 0, 0]");
            Process consumer = new ProcessBuilder("node",args[1]).inheritIO().start();
            for(int i=0;i<400 && !Files.exists(Paths.get("consumer.ready"));i++)Thread.sleep(25);
            assert Files.exists(Paths.get("consumer.ready"));
            PlayerChangeSectorEvent move = new PlayerChangeSectorEvent(null,1,2);
            StarLoader.fireEvent(move,false);
            StarLoader.fireEvent(move,true);
            move.setCanceled(true);
            StarLoader.fireEvent(move,true);
            StarLoader.fireEvent(new PlayerChangeSectorEvent(null,1,1),true);
            StarLoader.fireEvent(new SegmentControllerChangeFactionEvent(null,1,1),true);
            StarLoader.fireEvent(new SegmentControllerChangeFactionEvent(null,1,2),true);
            StarLoader.fireEvent(new FleetCacheEvent(null,null),true);
            StarLoader.fireEvent(new SectorUnloadEvent(new it.unimi.dsi.fastutil.objects.ObjectArrayList<>(),null),true);
            StarLoader.fireEvent(new WorldSaveEvent(false,false,null,Event.Condition.PRE),true);
            StarLoader.fireEvent(new WorldSaveEvent(false,false,null,Event.Condition.POST),true);
            for(int i=0;i<100 && !(Files.exists(file) && Files.readString(file).endsWith("[1, 1, 1, 1, 1]"));i++)Thread.sleep(25);
            assert Files.readString(file).matches("v1 [a-f0-9-]{36} \\[1, 1, 1, 1, 1\\]") : Files.readString(file);
            assert consumer.waitFor() == 0;
        } finally { mod.onDisable(); }
        assert StarLoader.getListeners(PlayerChangeSectorEvent.class).isEmpty();
    }
}
