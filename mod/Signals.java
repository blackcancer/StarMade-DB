package net.initsysrev.db;

import org.schema.game.common.controller.Ship;
import org.schema.game.common.controller.SegmentController;
import org.schema.game.common.controller.elements.jumpdrive.JumpDriveElementManager;
import org.schema.game.common.data.player.PlayerState;
import api.listener.Listener;
import api.listener.events.Event;
import api.listener.events.controller.fleet.FleetCacheEvent;
import api.listener.events.entity.SegmentControllerChangeFactionEvent;
import api.listener.events.player.PlayerChangeSectorEvent;
import api.listener.events.world.WorldSaveEvent;
import api.listener.events.world.sector.SectorUnloadEvent;
import api.listener.events.controller.ServerInitializeEvent;
import api.utils.StarRunnable;
import api.listener.fastevents.FastListenerCommon;
import api.listener.fastevents.FactoryManufactureListener;
import java.lang.reflect.Proxy;
import api.listener.fastevents.segmentpiece.SegmentPieceAddListener;
import api.listener.fastevents.segmentpiece.SegmentPieceRemoveListener;
import api.listener.events.controller.fleet.FleetUnCacheEvent;
import api.listener.events.fleet.FleetAttackedEvent;
import api.listener.events.block.BlockPublicPermissionEvent;
import api.listener.events.inventory.metaobject.InventoryPutMetaItemEvent;
import api.listener.events.faction.npc.NPCDiplomacyActionEvent;
import api.listener.events.faction.npc.NPCExecuteDiplomacyReactionEvent;
import api.listener.events.state.ShipyardEnterStateEvent;
import api.listener.events.systems.SystemsRebootingEvent;
import api.listener.events.world.sector.SectorGenerateEvent;
import api.listener.events.world.PlanetCreateEvent;
import api.listener.events.entity.*;
import api.listener.events.faction.*;
import api.listener.events.player.*;
import api.listener.events.world.sector.SegmentControllerUnloadEvent;
import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import api.mod.StarLoader;
import api.mod.ModStarter;
import api.common.GameCommon;
import api.SMModLoader;
import api.mod.StarMod;
import java.io.IOException;
import static java.nio.charset.StandardCharsets.UTF_8;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLongArray;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Predicate;

/** Server counters and optional local snapshots. Only detached values reach the writer. */
public final class Signals extends StarMod {
    /** Ordered counters in the v1 file format. */
    private final AtomicLongArray counts = new AtomicLongArray(5);
    /** Registration cleanup in the server lifecycle thread. */
    private final List<Runnable> removals = new ArrayList<>();
    /** Distinguish process restarts from count changes. */
    private String epoch;
    /** Private output directory relative to the server working directory. */
    private final Path directory = Paths.get("moddata", "StarMadeDB");
    /** Single writer, stopped on disable. */
    private ScheduledExecutorService writer;
    /** Last successfully published counters. */
    private String previous = "";

    /** Report a persistent storage failure only once per outage. */
    private boolean failed;

    /** One outstanding immutable sample, replaced when the file writer falls behind. */
    private final AtomicReference<Map<String,Object>> latest = new AtomicReference<>();
    /** Serializes detached snapshots on the writer thread. */
    private final Gson json = new GsonBuilder().serializeNulls().create();
    /** Sampling task bound to the server loop. */
    private StarRunnable sampler;
    /** Per-session sample number. */
    private long sequence;
    /** Hard bound on the number of records in a sample. */
    static final int LIMIT = 32768;

    /** Collect an entire view or discard it. Partial snapshots must never synthesize removals. */
    static void add(List<Object> rows, Object row) {
        if (rows.size() >= LIMIT) throw new IllegalStateException("World view too large");
        rows.add(row);
    }

    /** Recent notifications are independent of sampled state and survive skipped samples. */
    private final Deque<Map<String,Object>> history = new ArrayDeque<>();
    /** Immutable window reused until the next event, guarded by history. */
    private List<Map<String,Object>> window;
    /** Identity of the last window serialized by the single file writer. */
    private Object encodedWindow;
    /** JSON array corresponding to encodedWindow, never supplied by a caller. */
    private byte[] windowJson;
    /** Separate pending queue for optional archival, guarded by history. */
    private final Deque<Map<String,Object>> pending=new ArrayDeque<>();
    /** Active world name when archival is enabled. */
    private String archiveWorld;
    /** Number of evicted pending events carried into the next saved chunk. */
    private long dropped;

    /** Frozen chunk retried independently of events arriving during IO. */
    private Map<String,Object> retry;
    /** Time of the previous chunk write, in monotonic nanoseconds. */
    private long archivedAt;

    /** Stable player keys for leave hooks that expose only a name. Never exported. */
    private final Map<String,String> online = new ConcurrentHashMap<>();
    /** Monotonic activity cursor within this mod session. */
    private long cursor;

    /** Keep at most 1024 detached events and preserve tick ordering across producers. */
    void record(String topic, Map<String,String> fields) {
        synchronized (history) {
            if (history.size() == 1024) history.removeFirst();
            var entry=Map.<String,Object>of("topic",topic,"id",++cursor,"at",System.currentTimeMillis(),"fields",fields);
            history.addLast(entry);
            window=null;
            if (archiveWorld!=null) {
                if (pending.size()==8192) {
                    pending.removeFirst();
                    dropped++;
                }
                pending.addLast(entry);
            }
        }
    }

    /** Collect a consistent view of the bounded activity window. */
    private List<Map<String,Object>> events() {
        synchronized (history) {
            if (window==null) window=List.copyOf(history);
            return window;
        }
    }

    /** Register advisory event data without exposing a mutable event to another thread. */
    private <T extends Event> void observe(Class<T> type, String topic, java.util.function.Function<T,Map<String,String>> fields) {
        Listener<T> listener = new Listener<T>() {
            /** Missing objects in a game callback produce an explicit incomplete observation. */
            public void onEvent(T event) {
                if (!dedicated() || !event.isServer() || event.isCanceled()) return;
                try {
                    record(topic,fields.apply(event));
                } catch (RuntimeException missing) {
                    record(topic,Map.of("incomplete","true"));
                }
            }
        };
        StarLoader.registerListener(type,this,listener);
        removals.add(() -> StarLoader.unregisterListener(type,listener));
    }

    /** Register server events with a small, versioned set of scalar fields per topic. */
    private void observeActivity() {
        observe(PlayerJoinWorldEvent.class,"player.join",e -> {
            var player = e.getPlayerState();
            String id = Long.toString(player.getDbId());
            online.put(player.getName(),id);
            return Map.of("playerId",id);
        });
        observe(PlayerLeaveWorldEvent.class,"player.leave",e ->
            Map.of("playerId",online.remove(e.getPlayerName()),"faction",Integer.toString(e.getFactionId())));
        observe(PlayerDeathEvent.class,"player.death",e -> Map.of("playerId",Long.toString(e.getPlayer().getDbId())));
        observe(PlayerSpawnEvent.class,"player.spawn",e -> Map.of("playerId",Long.toString(e.getPlayer().getOwnerState().getDbId())));
        observe(PlayerChangeSectorEvent.class,"player.sector",e -> Map.of("playerId",Long.toString(e.getPlayerState().getDbId()),
            "fromRuntimeId",Integer.toString(e.getOldSectorId()),"toRuntimeId",Integer.toString(e.getNewSectorId())));
        observe(PlayerJoinFactionEvent.class,"player.joinFaction",e -> Map.of("playerId",Long.toString(e.getPlayer().getDbId()),
            "from",Integer.toString(e.getPreviousFactionId()),"to",Integer.toString(e.getNewFactionId())));
        observe(PlayerLeaveFactionEvent.class,"player.leaveFaction",e -> Map.of("playerId",online.get(e.getPlayer()),
            "faction",Integer.toString(e.getFaction().getIdFaction())));
        observe(PlayerPickupFreeItemEvent.class,"inventory.pickup",e -> Map.of("playerId",Long.toString(e.getPlayer().getDbId()),
            "item",Short.toString(e.getItem().getType()),"count",Integer.toString(e.getItem().getCount()),"phase",e.getCondition().name()));
        observe(FactionCreateEvent.class,"faction.create",e -> Map.of("faction",Integer.toString(e.getFaction().getIdFaction())));
        observe(FactionRelationChangeEvent.class,"faction.relation",e -> Map.of("from",Integer.toString(e.getFrom().getIdFaction()),
            "to",Integer.toString(e.getTo().getIdFaction()),"previous",e.getOldRelation().name(),"relation",e.getNewRelation().name()));
        observe(SystemClaimEvent.class,"system.claim",e -> Map.of("systemId",Long.toString(e.getSystem().getDBId()),
            "faction",e.getFaction()==null ? "0" : Integer.toString(e.getFaction().getIdFaction())));
        observe(BuyTradeEvent.class,"trade.buy",e -> Map.of("buyerId",Long.toString(e.getBuyer().getEntityDBId()),
            "sellerId",Long.toString(e.getSeller().getEntityDBId()),"total",Integer.toString(e.getTotalCost()),"delivery",Integer.toString(e.getDeliveryCost())));
        observe(SellTradeEvent.class,"trade.sell",e -> Map.of("buyerId",Long.toString(e.getBuyer().getEntityDBId()),
            "sellerId",Long.toString(e.getSeller().getEntityDBId()),"total",Integer.toString(e.getTotalCost()),"delivery",Integer.toString(e.getDeliveryCost())));
        observe(FleetCacheEvent.class,"fleet.load",e -> Map.of("fleetId",Long.toString(e.getFleet().dbid)));
        observe(FleetUnCacheEvent.class,"fleet.unload",e -> Map.of("fleetId",Long.toString(e.getFleet().dbid)));
        observe(FleetAttackedEvent.class,"fleet.attacked",e -> Map.of("fleetId",Long.toString(e.getFleet().dbid),
            "entityId",Long.toString(e.getMember().entityDbId)));
        observe(SegmentControllerSpawnEvent.class,"entity.spawn",e -> Map.of("entityId",Long.toString(e.getController().getDbId())));
        observe(SegmentControllerFullyLoadedEvent.class,"entity.load",e -> Map.of("entityId",Long.toString(e.getController().getDbId())));
        observe(SegmentControllerUnloadEvent.class,"entity.unload",e -> Map.of("entityId",Long.toString(e.getController().getDbId())));
        observe(SegmentControllerOverheatEvent.class,"entity.overheat",e -> Map.of("entityId",Long.toString(e.getEntity().getDbId())));
        observe(SegmentControllerChangeFactionEvent.class,"entity.faction",e -> Map.of("runtimeId",Integer.toString(e.getEntity().getId()),
            "from",Integer.toString(e.getOldFaction()),"to",Integer.toString(e.getNewFaction())));
        observe(SectorUnloadEvent.class,"sector.unload",e -> Map.of("sectorId",Long.toString(e.getSector().getDBId())));
        observe(PlayerDamageEvent.class,"player.damage",e -> Map.of("playerId",Long.toString(e.getPlayer().getDbId()),
            "amount",Float.toString(e.getDamage())));
        observe(PlayerInventoryTooFullToPickupFreeItemEvent.class,"inventory.full",e -> Map.of(
            "playerId",Long.toString(e.getPlayer().getDbId()),"item",Short.toString(e.getItem().getType()),"count",Integer.toString(e.getItem().getCount())));
        // StarMade 0.304.7 passes the slot index to the API field named count.
        observe(InventoryPutMetaItemEvent.class,"inventory.putMeta",e -> Map.of(
            "item",Short.toString(e.getTypeId()),"slot",Integer.toString(e.getCount())));
        observe(PlayerRequestMetaBlueprintEvent.class,"blueprint.request",e -> Map.of("playerId",Long.toString(e.getState().getDbId())));
        observe(BlockPublicPermissionEvent.class,"block.access",e -> Map.of("entityId",Long.toString(e.getSegmentController().getDbId()),
            "owner",Integer.toString(e.getOwningFactionId()),"visitor",Integer.toString(e.getAccessingFactionId()),
            "allowed",Boolean.toString(e.getPermission())));
        observe(ShipyardEnterStateEvent.class,"shipyard.state",e -> Map.of(
            "entityId",Long.toString(e.getEnteredState().getEntityState().getSegmentController().getDbId()),
            "state",e.getEnteredState().getClass().getSimpleName()));
        observe(SystemsRebootingEvent.class,"entity.reboot",e -> Map.of("entityId",Long.toString(e.segmentController.getDbId()),
            "fast",Boolean.toString(e.fast)));
        observe(ShipJumpEngageEvent.class,"entity.jump",e -> {
            var destination=e.getNewSector();
            return Map.of("entityId",Long.toString(e.getController().getDbId()),"x",Integer.toString(destination.x),
                "y",Integer.toString(destination.y),"z",Integer.toString(destination.z));
        });
        observe(NPCDiplomacyActionEvent.class,"npc.action",e -> Map.of("diplomacyId",Long.toString(e.getEntity().getDbId()),
            "points",Integer.toString(e.getEntity().getPoints())));
        observe(NPCExecuteDiplomacyReactionEvent.class,"npc.reaction",e -> Map.of("diplomacyId",Long.toString(e.getEntity().getDbId()),
            "index",Integer.toString(e.getReaction().index)));
        observe(SectorGenerateEvent.class,"sector.generate",e -> Map.of("sectorId",Long.toString(e.getSector().getDBId()),
            "systemId",Long.toString(e.getSystem().getDBId()),"type",e.getType().name()));
        observe(PlanetCreateEvent.class,"planet.create",e -> Map.of("sectorId",Long.toString(e.getSector().getDBId()),
            "type",e.getPlanetType().name()));
        observe(WorldSaveEvent.class,"world.save",e -> Map.of("phase",e.condition.name()));
    }

    /** Count high-volume block callbacks without allocating an event per block. */
    private final Map<Long,long[]> blocks = new HashMap<>();

    /** Bound the number of entity counters between samples and signal overflow. */
    void block(long id, int slot) {
        synchronized (blocks) {
            if (blocks.size() >= LIMIT && !blocks.containsKey(id)) id = -1;
            blocks.computeIfAbsent(id, ignored -> new long[2])[slot]++;
        }
    }

    /** Flush one event per changed structure outside the hot callbacks. */
    private void flushBlocks() {
        synchronized (blocks) {
            blocks.forEach((id,totals) -> record("entity.blocks",Map.of("entityId",id.toString(),
                "added",Long.toString(totals[0]),"removed",Long.toString(totals[1]))));
            blocks.clear();
        }
    }

    /** Use the active fast callbacks in the current StarLoader build. */
    private void observeBlocks() {
        boolean edits=Boolean.getBoolean("starmadedb.edits");
        if (edits) {
            observe(SegmentControllerControlMapConnectionAddEvent.class,"logic.connect",e -> Map.of(
                "entityId",Long.toString(e.getControlElementMap().getSegmentController().getDbId()),
                "from",Long.toString(e.getFrom()),"to",Long.toString(e.getTo()),"item",Short.toString(e.getControlledType())));
            observe(SegmentControllerControlMapConnectionRemoveEvent.class,"logic.disconnect",e -> Map.of(
                "entityId",Long.toString(e.getControlElementMap().getSegmentController().getDbId()),
                "from",Long.toString(e.getFrom()),"to",Long.toString(e.getTo()),"item",Short.toString(e.getControlledType())));
        }
        SegmentPieceAddListener plus = (entity,type,o,x,y,z,segment,update,index,server) -> {
            if (!server || !dedicated()) return;
            block(entity.getDbId(),0);
            if (edits) record("block.add",Map.of("entityId",Long.toString(entity.getDbId()),
                "item",Short.toString(type),"index",Long.toString(index),"orientation",Byte.toString(o)));
        };
        SegmentPieceRemoveListener minus = (type,size,x,y,z,o,segment,preserve,server) -> {
            if (!server || !dedicated()) return;
            long id=segment.getSegmentController().getDbId();
            block(id,1);
            if (edits) record("block.remove",Map.of("entityId",Long.toString(id),
                "item",Short.toString(type),"index",Long.toString(segment.getAbsoluteIndex(x,y,z)),"orientation",Byte.toString(o)));
        };
        FastListenerCommon.segmentPieceAddListeners.add(plus);
        FastListenerCommon.segmentPieceRemoveListeners.add(minus);
        removals.add(() -> FastListenerCommon.segmentPieceAddListeners.remove(plus));
        removals.add(() -> FastListenerCommon.segmentPieceRemoveListeners.remove(minus));
    }

    /** StarMade also reports unused inputs. Match output objects by identity, even when item types coincide. */
    private static boolean isOutput(Object recipe, Object resource) throws ReflectiveOperationException {
        for (var product : (Object[])recipe.getClass().getMethod("getRecipeProduct").invoke(recipe)) {
            for (var output : (Object[])product.getClass().getMethod("getOutputResource").invoke(product)) {
                if (output == resource) return true;
            }
        }
        return false;
    }

    /** Observe the two-method factory API without mutating production. */
    private void observeIndustry() {
        var type=FactoryManufactureListener.class;
        var listener=(FactoryManufactureListener)Proxy.newProxyInstance(type.getClassLoader(),new Class<?>[]{type},
            (self,method,args)->{
                String name=method.getName();
                if (name.equals("equals")) return self==args[0];
                if (name.equals("hashCode")) return System.identityHashCode(self);
                if (name.equals("toString")) return "StarMade DB factory observer";
                // This callback can veto production. A passive observer must always allow it.
                if (name.equals("onPreManufacture")) return true;
                if (!dedicated()) return null;
                try {
                    if (!isOutput(args[0],args[3])) return null;
                    var inventory=args[1];
                    var holder=inventory.getClass().getMethod("getInventoryHolder").invoke(inventory);
                    var id=holder.getClass().getMethod("getId").invoke(holder);
                    var index=inventory.getClass().getMethod("getParameterIndex").invoke(inventory);
                    var item=args[3].getClass().getField("type").getShort(args[3]);
                    record("factory.output",Map.of("runtimeId",id.toString(),"inventory",index.toString(),
                        "item",Short.toString(item),"count",args[4].toString()));
                } catch (ReflectiveOperationException | RuntimeException missing) {
                    record("factory.output",Map.of("incomplete","true"));
                }
                return null;
            });
        FastListenerCommon.factoryManufactureListeners.add(listener);
        removals.add(()->FastListenerCommon.factoryManufactureListeners.remove(listener));
    }

    /** Require both a dedicated launch and a dedicated runtime with no client startup. */
    private static boolean dedicated() {
        return SMModLoader.runningAsServer && GameCommon.isDedicatedServer() && !ModStarter.justStartedClient;
    }

    /** Obtain a positive reactor timer when the local game API exposes it. */
    static Long remaining(Object root) {
        try {
            var manager=root.getClass().getMethod("getManagerContainer").invoke(root);
            var addon=manager.getClass().getMethod("getStealthAddOn").invoke(manager);
            long time=(Long)addon.getClass().getMethod("getTimeLeftMs").invoke(addon);
            return time>0 ? time : null;
        } catch (ReflectiveOperationException | RuntimeException unavailable) {
            return null;
        }
    }

    /** Compare only consecutive observations of the same loaded instance. */
    private void transitions(Map<Long,Map<String,Object>> previous,Map<Long,Map<String,Object>> current) {
        current.forEach((id,state)->{
            var old=previous.get(id);
            if (old==null || !old.get("runtime").equals(state.get("runtime"))) return;
            if (!old.get("jam").equals(state.get("jam")))
                record("entity.jamming",Map.of("entityId",id.toString(),"active",state.get("jam").toString()));
            if (!old.get("cloak").equals(state.get("cloak")))
                record("entity.cloaking",Map.of("entityId",id.toString(),"active",state.get("cloak").toString()));
        });
    }

    /** Resolve a pilot or passenger on the tick. Never retain a previous ship across transfers. */
    static Map<String,Object> carrier(PlayerState player) {
        try {
            int sector=player.getCurrentSectorId();
            if (sector<0) return null;
            var controlled=player.getFirstControlledTransformableWOExc();
            SegmentController part;
            if (controlled instanceof SegmentController) part=(SegmentController)controlled;
            else {
                var character=player.getAssingedPlayerCharacter();
                if (character==null) return null;
                var gravity=character.getGravity();
                if (!gravity.isGravityOn() || !(gravity.source instanceof SegmentController)) return null;
                part=(SegmentController)gravity.source;
            }
            // getRoot() recursively skips intermediate structures. Check each link by identity.
            var seen=Collections.newSetFromMap(new IdentityHashMap<SegmentController,Boolean>());
            while (part!=null && seen.add(part) && part.isFullyLoaded() && part.getSectorId()==sector) {
                var rails=part.railController;
                if (rails.previous!=null) {
                    if (!rails.isDockedAndExecuted()) return null;
                    part=rails.previous.rail.getSegmentController();
                    continue;
                }
                var docking=part.getDockingController();
                if (docking.isDocked()) {
                    part=docking.getDockedOn().to.getSegment().getSegmentController();
                    continue;
                }
                if (!(part instanceof Ship)) return null;
                long id=part.getDbId();
                if (id<0) return null;
                var result=new HashMap<String,Object>();
                result.put("id",Long.toString(id));
                result.put("sectors",jumpRange((Ship)part));
                return result;
            }
        } catch (RuntimeException transition) {
            // A disappearing control or docking link invalidates only this observation.
        }
        return null;
    }

    /** Read nominal distance independently of readiness and preserve the ID on equipment failure. */
    private static Integer jumpRange(Ship ship) {
        try {
            var manager=ship.getManagerContainer();
            if (ship.isUsingPowerReactors()) {
                int sectors=manager.getJumpAddOn().getDistance();
                return sectors<0 ? null : sectors;
            }
            return manager.getJumpDrive().getCollectionManagers().isEmpty()
                ? 0 : JumpDriveElementManager.BASE_DISTANCE_SECTORS;
        } catch (RuntimeException unavailable) {
            return null;
        }
    }

    /** Schedule opt-in collection on StarLoader's server tick, never on a background thread. */
    @Override public void onServerCreated(ServerInitializeEvent event) {
        if (writer==null || !dedicated() || !Boolean.getBoolean("starmadedb.live") || sampler != null) return;
        var server = event.getServerState();
        String world = Path.of(server.ENTITY_DATABASE_PATH).getFileName().toString();
        synchronized (history) {
            archiveWorld=Boolean.getBoolean("starmadedb.archive") ? world : null;
        }
        observeActivity();
        observeBlocks();
        if (Boolean.getBoolean("starmadedb.industry")) observeIndustry();
        boolean inventories=Boolean.getBoolean("starmadedb.inventory");
        sampler = new StarRunnable() {
            /** Monotonic time of the previous successful sample. */
            private long lastSample;
            /** Known ship states in the preceding complete sample, independent of fleet membership. */
            private Map<Long,Map<String,Object>> prior=Map.of();
            /** Previous list sizes, excluding all account identifiers and command text. */
            private Map<String,String> previousLists=Map.of();
            /** Capture loaded resources only. A transient failure invalidates the entire view. */
            @Override public void run() {
                if (sampler != this || !dedicated()) return;
                try {
                    flushBlocks();
                    var rows = new ArrayList<Object>();
                    var observed=new HashMap<Long,Map<String,Object>>();
                    var universe = server.getUniverse();
                    for (var sector : universe.getSectorSet()) {
                        if (sector.getDBId() < 0) continue;
                        var p = sector.pos;
                        add(rows, Map.of("kind","sector","id",Long.toString(sector.getDBId()),
                            "sector",List.of(p.x,p.y,p.z),"active",sector.isActive(),"protection",sector.getProtectionMode()));
                    }
                    for (var entity : server.getSegmentControllersByName().values()) {
                        if (entity.getDbId() < 0 || entity.getRemoteTransformable() == null) continue;
                        var sector = universe.getSector(entity.getSectorId());
                        if (sector == null) continue;
                        var p = sector.pos;
                        var local = entity.getWorldTransform().origin;
                        if (!Float.isFinite(local.x) || !Float.isFinite(local.y) || !Float.isFinite(local.z)) continue;
                        var health = entity.getHpController();
                        var properties = new HashMap<String,Object>();
                        properties.put("blocks",entity.getTotalElements());
                        properties.put("overheating",entity.isCoreOverheating());
                        if (health != null) {
                            properties.put("hp",Long.toString(health.getHp()));
                            properties.put("maxHp",Long.toString(health.getMaxHp()));
                        }
                        if ("SHIP".equals(entity.getType().name())) {
                            var stealth=new HashMap<String,Object>();
                            Boolean jam=null, cloak=null, inherited=null;
                            Long duration=null;
                            String source=null;
                            try {
                                var root=entity.railController.getRoot();
                                if (!entity.isFullyLoaded() || !root.isFullyLoaded()) throw new IllegalStateException("Ship loading");
                                boolean reactor=root.isUsingPowerReactors();
                                boolean jamming=entity.isJammingFor(null);
                                boolean cloaked=entity.isCloakedFor(null);
                                // Legacy docking can combine effects from different parents.
                                if (reactor || !entity.isDocked()) {
                                    inherited=root!=entity;
                                    if (root.getDbId()>=0) source=Long.toString(root.getDbId());
                                }
                                if (reactor && (jamming || cloaked)) duration=remaining(root);
                                jam=jamming;
                                cloak=cloaked;
                                observed.put(entity.getDbId(),Map.of("runtime",entity.getId(),"jam",jam,"cloak",cloak));
                            } catch (RuntimeException unavailable) {
                                // A partially initialized ship must not imply a deactivation.
                                inherited=null;
                                source=null;
                            }
                            stealth.put("jam",jam);
                            stealth.put("cloak",cloak);
                            stealth.put("remainingMs",duration);
                            stealth.put("inherited",inherited);
                            stealth.put("sourceEntityId",source);
                            properties.put("stealth",stealth);
                        }
                        add(rows, Map.of("kind","entity","status",properties,"id",Long.toString(entity.getDbId()),
                            "uid",entity.getUniqueIdentifier(),"entityType",entity.getType().dbTypeId,
                            "sector",List.of(p.x,p.y,p.z),"position",List.of(local.x,local.y,local.z),
                            "faction",entity.getFactionId(),"runtimeId",entity.getId(),"docked",entity.railController.isDockedAndExecuted()));
                    }
                    for (var player : server.getPlayerStatesByName().values()) {
                        if (player.getDbId() < 0) continue;
                        var p = player.getCurrentSector();
                        online.put(player.getName(),Long.toString(player.getDbId()));
                        var row=new HashMap<String,Object>(Map.of("kind","player","id",Long.toString(player.getDbId()),
                            "sector",List.of(p.x,p.y,p.z),"faction",player.getFactionId(),
                            "health",player.getHealth(),"credits",Long.toString(player.getCredits()),
                            "kills",player.getKills(),"deaths",player.getDeaths(),"ping",player.getPing()));
                        row.put("carrier",carrier(player));
                        row.put("access",Map.of("rank",player.getFactionRights(),"permissions",Long.toString(player.getFactionPermission()),
                            "admin",player.isAdmin(),"creative",player.isCreativeModeEnabled(),"godMode",player.isGodMode()));
                        if (inventories) {
                            var totals=new TreeMap<String,Long>();
                            for (var slot : player.getInventory().getMap().values()) {
                                var stacks=slot.isMultiSlot() ? slot.getSubSlots() : List.of(slot);
                                for (var stack : stacks) totals.merge(Short.toString(stack.getType()),(long)stack.count(),Long::sum);
                            }
                            var inventory=new TreeMap<String,String>();
                            totals.forEach((type,count)->inventory.put(type,count.toString()));
                            row.put("inventory",inventory);
                        }
                        add(rows,row);
                    }
                    for (var fleet : server.getFleetManager().fleetCache.values()) {
                        var members = new ArrayList<String>();
                        for (var member : fleet.getMembers()) members.add(Long.toString(member.entityDbId));
                        var target = fleet.getCurrentMoveTarget();
                        Map<String,Object> row = new HashMap<>();
                        row.put("kind","fleet");
                        row.put("id",Long.toString(fleet.dbid));
                        row.put("members",members);
                        var command = fleet.getCurrentCommand();
                        row.put("command",command == null ? null : command.getCommandType().name());
                        row.put("target",target == null ? null : List.of(target.x,target.y,target.z));
                        add(rows,row);
                    }
                    for (var faction : server.getFactionManager().getFactionCollection()) {
                        var p = faction.getHomeSector();
                        var roles=new ArrayList<String>();
                        for (var role : faction.getRoles().getRoles()) roles.add(Long.toString(role.role));
                        add(rows, Map.of("kind","faction","roles",roles,"id",Integer.toString(faction.getIdFaction()),
                            "sector",List.of(p.x,p.y,p.z),"memberCount",faction.getMembersUID().size(),
                            "homeId",Long.toString(faction.getHomebaseDbID()),"npc",faction.isNPC(),"open",faction.isOpenToJoin()));
                    }
                    var lists=Map.of("admins",Integer.toString(server.getAdmins().size()),
                        "blockedNames",Integer.toString(server.getBlackListedNames().size()),
                        "blockedAccounts",Integer.toString(server.getBlackListedAccounts().size()),
                        "blockedIps",Integer.toString(server.getBlackListedIps().size()),
                        "allowedNames",Integer.toString(server.getWhiteListedNames().size()),
                        "allowedAccounts",Integer.toString(server.getWhiteListedAccounts().size()),
                        "allowedIps",Integer.toString(server.getWhiteListedIps().size()));
                    if (!lists.equals(previousLists)) {
                        record("admin.lists",lists);
                        previousLists=lists;
                    }
                    var runtime=Runtime.getRuntime();
                    long now=System.nanoTime();
                    long committed=runtime.totalMemory();
                    add(rows,Map.of("kind","server","id","0","heapCommitted",committed,
                        "heapUsed",Math.max(0,committed-runtime.freeMemory()),"heapMax",runtime.maxMemory(),
                        "uptimeMs",java.lang.management.ManagementFactory.getRuntimeMXBean().getUptime(),
                        "sampleIntervalMs",lastSample==0 ? 0L : TimeUnit.NANOSECONDS.toMillis(now-lastSample),
                        "shutdownSeconds",server.getTimedShutdownSeconds()));
                    transitions(prior,observed);
                    prior=observed;
                    lastSample=now;
                    latest.set(Map.of("version",1,"world",world,"epoch",epoch,"seq",++sequence,
                        "at",System.currentTimeMillis(),"state","ready","rows",rows,"events",events()));
                } catch (RuntimeException unavailable) {
                    prior=Map.of();
                    latest.set(Map.of("state","unavailable"));
                }
            }
        };
        sampler.runTimer(this, Math.max(1,Integer.getInteger("starmadedb.ticks",19)));
    }

    /** Publish only complete private files by atomic replacement. */
    private void replace(String name, byte[] data) throws IOException {
        Path temp = Files.createTempFile(directory, "signals", ".tmp");
        try {
            Files.write(temp, data);
            Files.move(temp, directory.resolve(name), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(temp);
        }
    }

    /** Register a constant-time listener and retain its exact removal handle. */
    private <T extends Event> void track(Class<T> type, int slot, Predicate<T> accept) {
        Listener<T> listener = new Listener<T>() {
            /** Ignore client-side and already cancelled activity. */
            public void onEvent(T event) {
                if (dedicated() && event.isServer() && !event.isCanceled() && accept.test(event)) counts.incrementAndGet(slot);
            }
        };
        StarLoader.registerListener(type, this, listener);
        removals.add(() -> StarLoader.unregisterListener(type, listener));
    }

    /** Subscribe once. The server thread never waits for disk writes. */
    @Override public void onEnable() {
        if (!dedicated() || writer != null) return;
        epoch = UUID.randomUUID().toString();
        sequence = 0;
        synchronized (history) {
            cursor = 0;
            history.clear();
            window=null;
            encodedWindow=null;
            windowJson=null;
            pending.clear();
            dropped=0;
            archiveWorld=null;
            retry=null;
            archivedAt=System.nanoTime();
        }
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

    /** Bound complete UTF-8 frames, including the cached event array, before atomic replacement. */
    byte[] encode(Map<String,Object> frame) {
        try {
            Object events=frame.get("events");
            if (events==null) {
                byte[] data=json.toJson(frame).getBytes(UTF_8);
                if (data.length<=8388608) return data;
            } else {
                if (events!=encodedWindow) {
                    windowJson=json.toJson(events).getBytes(UTF_8);
                    encodedWindow=events;
                }
                var state=new HashMap<>(frame);
                state.remove("events");
                byte[] prefix=json.toJson(state).getBytes(UTF_8);
                byte[] key=(state.isEmpty() ? "\"events\":" : ",\"events\":").getBytes(UTF_8);
                long size=(long)prefix.length+key.length+windowJson.length;
                if (size<=8388608) {
                    byte[] data=Arrays.copyOf(prefix,(int)size);
                    int offset=prefix.length-1;
                    System.arraycopy(key,0,data,offset,key.length);
                    System.arraycopy(windowJson,0,data,offset+key.length,windowJson.length);
                    data[data.length-1]='}';
                    return data;
                }
            }
        } catch (IllegalArgumentException invalid) {
            return "{\"state\":\"invalid\"}".getBytes(UTF_8);
        }
        return "{\"state\":\"overflow\"}".getBytes(UTF_8);
    }

    /** Persist a detached queue without holding the callback lock during file IO. */
    private void archive() throws IOException {
        synchronized (history) {
            if (retry==null) {
                if (pending.isEmpty()) return;
                if (writer!=null && pending.size()<1024 && System.nanoTime()-archivedAt<10_000_000_000L) return;
                retry=Map.of("version",1,"world",archiveWorld,"epoch",epoch,"events",List.copyOf(pending),
                    "dropped",dropped,"end",cursor);
                pending.clear();
                dropped=0;
            }
        }
        replace("events-"+epoch+"-"+retry.get("end")+".json",json.toJson(retry).getBytes(UTF_8));
        retry=null;
        archivedAt=System.nanoTime();
    }

    /** Replace a bounded snapshot atomically and retry transient IO errors next tick. */
    synchronized void publish() {
        if (!dedicated()) return;
        String data = "v1 " + epoch + " " + counts;
        var frame = latest.get();
        synchronized (history) {
            if (data.equals(previous) && frame == null && pending.isEmpty() && retry==null) return;
        }
        try {
            Files.createDirectories(directory);
            if (!data.equals(previous)) {
                replace("signals",data.getBytes(UTF_8));
                previous = data;
            }
            if (frame != null) {
                replace("world.json",encode(frame));
                latest.compareAndSet(frame,null);
            }
            failed = false;
        } catch (IOException failure) {
            if (!failed) System.err.println("StarMade DB Signals could not publish local state: " + failure.getClass().getSimpleName());
            failed = true;
        }
        try {
            archive();
            archiveFailed=false;
        } catch (IOException failure) {
            if (!archiveFailed) System.err.println("StarMade DB Signals archive unavailable: "+failure.getClass().getSimpleName());
            archiveFailed=true;
        }
    }

    /** Throttle archive outage reports independently of live delivery. */
    private boolean archiveFailed;

    /** Stop listening and flush the last dirty counters. */
    @Override public void onDisable() {
        if (writer == null) return;
        removals.forEach(Runnable::run);
        removals.clear();
        if (sampler != null) {
            sampler.cancel();
            online.clear();
            flushBlocks();
            sampler = null;
            latest.set(Map.of("state","stopped"));
        }
        writer.shutdownNow();
        synchronized (this) {
            writer = null;
            // Drain the pending queue after any earlier failed chunk has been retried.
            publish();
            publish();
        }
    }
}
