package net.initsysrev.db;

import org.schema.game.common.controller.Ship;
import org.schema.game.common.controller.SegmentController;
import org.schema.game.common.controller.rails.RailRelation;
import org.schema.game.common.data.SegmentPiece;
import org.schema.game.common.data.player.PlayerState;

import api.listener.events.Event;
import api.listener.events.controller.fleet.FleetCacheEvent;
import api.listener.events.entity.SegmentControllerChangeFactionEvent;
import api.listener.events.player.PlayerChangeSectorEvent;
import api.listener.events.world.WorldSaveEvent;
import api.listener.events.world.sector.SectorUnloadEvent;
import api.mod.ModSkeleton;
import api.mod.ModStarter;
import api.SMModLoader;
import api.mod.StarLoader;
import api.listener.events.controller.ServerInitializeEvent;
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
import api.utils.StarRunnable;
import api.listener.fastevents.FastListenerCommon;
import api.listener.fastevents.FactoryManufactureListener;
import api.listener.events.block.SegmentPieceAddEvent;
import static org.mockito.Mockito.*;
import java.util.*;
import java.io.File;
import java.nio.file.*;

/** Exercise the installed StarLoader API in an isolated working directory. */
public final class VerifySignals {
    /** Build a recipe array using the concrete component type supplied by StarLoader. */
    private static Object singletonArray(Class<?> type,Object item) {
        Object array=java.lang.reflect.Array.newInstance(type,1);
        java.lang.reflect.Array.set(array,0,item);
        return array;
    }

    /** Inspect the exact bytes published on disk. */
    private static String decoded(Signals mod,Map<String,Object> frame) {
        return new String(mod.encode(frame),java.nio.charset.StandardCharsets.UTF_8);
    }

    /** Reuse unchanged windows, preserve detached samples and invalidate on eviction. */
    private static void verifyWindow() throws Exception {
        var mod=new Signals();
        var events=Signals.class.getDeclaredMethod("events");
        events.setAccessible(true);
        var first=events.invoke(mod);
        assert first==events.invoke(mod);
        mod.record("sample",Map.of("value","雪\"<>"));
        var one=events.invoke(mod);
        assert one==events.invoke(mod);
        assert first!=one;
        var frame=Map.<String,Object>of("events",one,"rows",List.of(),"seq",1);
        var encoded=decoded(mod,frame);
        var parser=new com.google.gson.JsonParser();
        assert parser.parse(encoded).equals(parser.parse(new com.google.gson.Gson().toJson(frame)));
        assert encoded.equals(decoded(mod,frame));
        for(int i=0;i<1024;i++)mod.record("sample",Map.of("n",Integer.toString(i)));
        var full=events.invoke(mod);
        var data=decoded(mod,Map.of("events",full));
        var entries=parser.parse(data).getAsJsonObject().getAsJsonArray("events");
        assert entries.size()==1024 && entries.get(0).getAsJsonObject().get("id").getAsLong()==2;
        assert entries.get(1023).getAsJsonObject().get("id").getAsLong()==1025;
        assert decoded(mod,frame).equals(encoded);
        assert decoded(mod,Map.of("events",first)).equals("{\"events\":[]}");
        assert decoded(mod,Map.of("events",one,"text","雪".repeat(3000000))).contains("overflow");
    }

    /** Check event filtering, actual output, recovery and unregistering. */
    public static void main(String[] args) throws Exception {
        verifyWindow();
        ModSkeleton skeleton = ModSkeleton.fromJarFile(new File(args[0]), true);
        assert skeleton.isServerMod() && !skeleton.isClientMod();
        assert skeleton.getSmdResourceId() > 0;
        Signals mod = new Signals();
        mod.setSkeleton(skeleton);
        skeleton.setRealMod(mod);
        Path dir = Paths.get("moddata","StarMadeDB");
        verifyServerOnly(mod,dir);
        Files.createDirectories(dir.getParent());
        Files.writeString(dir,"blocked");
        mod.onDisable();
        StarLoader.enableMod(skeleton);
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
            Thread.sleep(250);
            mod.onDisable();
            assert !Files.exists(dir.resolve("world.json"));
            mod.onEnable();
            live(mod,args[1]);
        } finally { mod.onDisable(); }
        assert StarLoader.getListeners(PlayerChangeSectorEvent.class).isEmpty();
    }
    /** Force every client startup path even with the optional features enabled. */
    private static void verifyServerOnly(Signals mod,Path dir) throws Exception {
        System.setProperty("starmadedb.live","true");
        System.setProperty("starmadedb.archive","true");
        System.setProperty("starmadedb.edits","true");
        System.setProperty("starmadedb.industry","true");
        for (int flags=0; flags<16; flags++) {
            SMModLoader.runningAsServer=(flags&1)!=0;
            ModStarter.justStartedServer=(flags&2)!=0;
            ModStarter.justStartedSinglePlayer=(flags&4)!=0;
            ModStarter.justStartedClient=(flags&8)!=0;
            if (flags==3) continue;
            StarLoader.enableMod(mod.getSkeleton());
            assert StarLoader.getListeners(PlayerChangeSectorEvent.class)==null:flags;
            mod.onServerCreated(null);
            assert StarLoader.getListeners(PlayerDeathEvent.class)==null:flags;
            assert FastListenerCommon.factoryManufactureListeners.isEmpty();
            assert FastListenerCommon.segmentPieceAddListeners.isEmpty();
            assert FastListenerCommon.segmentPieceRemoveListeners.isEmpty();
            assert Thread.getAllStackTraces().keySet().stream().noneMatch(t->t.getName().equals("StarMade-DB signals"));
            mod.onDisable();
            assert !Files.exists(dir):flags;
        }
        SMModLoader.runningAsServer=true;
        ModStarter.justStartedServer=true;
        ModStarter.justStartedSinglePlayer=false;
        ModStarter.justStartedClient=false;
        mod.onServerCreated(null);
        assert !Files.exists(dir);
        System.clearProperty("starmadedb.archive");
        System.clearProperty("starmadedb.live");
        System.clearProperty("starmadedb.edits");
        System.clearProperty("starmadedb.industry");
    }

    /** Exercise mixed docking, gravity, disconnected equipment and recovery on real game types. */
    private static void verifyCarrier(PlayerState player) throws Exception {
        var root=mock(Ship.class,RETURNS_DEEP_STUBS);
        var shuttle=mock(Ship.class,RETURNS_DEEP_STUBS);
        var station=mock(SegmentController.class,RETURNS_DEEP_STUBS);
        for(var part:List.of(root,shuttle,station)){
            field(part,"railController",mock(part.getClass().getField("railController").getType()));
            when(part.getSectorId()).thenReturn(4);
            when(part.isFullyLoaded()).thenReturn(true);
        }
        when(player.getCurrentSectorId()).thenReturn(4);
        when(player.getFirstControlledTransformableWOExc()).thenReturn(station);
        assert Signals.carrier(player)==null;
        var legacy=station.getDockingController();
        when(legacy.isDocked()).thenReturn(true);
        var link=legacy.getDockedOn();
        field(link,"to",mock(link.getClass().getField("to").getType(),RETURNS_DEEP_STUBS));
        when(link.to.getSegment().getSegmentController()).thenReturn(root);
        var rail=mock(RailRelation.class);
        field(rail,"rail",mock(SegmentPiece.class));
        shuttle.railController.previous=rail;
        when(rail.rail.getSegmentController()).thenReturn(station);
        when(player.getFirstControlledTransformableWOExc()).thenReturn(null);
        var gravity=player.getAssingedPlayerCharacter().getGravity();
        when(gravity.isGravityOn()).thenReturn(true);
        gravity.source=shuttle;
        when(root.getDbId()).thenReturn(9007199254740993L);
        when(root.isUsingPowerReactors()).thenReturn(true);
        when(root.getManagerContainer().getJumpAddOn().getDistance()).thenReturn(27,-1)
            .thenThrow(new IllegalStateException()).thenReturn(27);
        assert Signals.carrier(player)==null;
        when(shuttle.railController.isDockedAndExecuted()).thenReturn(true);
        var expected=Map.of("id","9007199254740993","sectors",27);
        assert expected.equals(Signals.carrier(player));
        var unknown=new java.util.HashMap<String,Object>(expected);
        unknown.put("sectors",null);
        assert unknown.equals(Signals.carrier(player));
        assert unknown.equals(Signals.carrier(player));
        assert expected.equals(Signals.carrier(player));
        when(root.isUsingPowerReactors()).thenReturn(false);
        when(root.getManagerContainer().getJumpDrive().getCollectionManagers().isEmpty()).thenReturn(true,false);
        assert Signals.carrier(player).get("sectors").equals(0);
        assert (int)Signals.carrier(player).get("sectors")>0;
        when(root.isUsingPowerReactors()).thenReturn(true);
        when(link.to.getSegment().getSegmentController()).thenReturn(shuttle,root);
        assert Signals.carrier(player)==null;
        when(station.isFullyLoaded()).thenReturn(false,true);
        assert Signals.carrier(player)==null;
        when(rail.rail.getSegmentController()).thenReturn(null,station);
        assert Signals.carrier(player)==null;
        when(root.getSectorId()).thenReturn(2,4);
        assert Signals.carrier(player)==null;
        when(root.getDbId()).thenReturn(-1L,9007199254740993L);
        assert Signals.carrier(player)==null;
        gravity.source=null;
        assert Signals.carrier(player)==null;
        when(gravity.isGravityOn()).thenReturn(false);
        assert Signals.carrier(player)==null;
        when(player.getAssingedPlayerCharacter()).thenReturn(null);
        assert Signals.carrier(player)==null;
        when(player.getFirstControlledTransformableWOExc()).thenThrow(new IllegalStateException()).thenReturn(root);
        assert Signals.carrier(player)==null;
        when(player.getCurrentSectorId()).thenReturn(-1,4);
        assert Signals.carrier(player)==null;
        assert expected.equals(Signals.carrier(player));
    }

    /** Create a detached real API fixture, including final fields on server containers. */
    private static void field(Object target,String name,Object value) throws Exception {
        var f=target.getClass().getField(name);
        f.setAccessible(true);
        f.set(target,value);

    }

    /** Dispatch a server event through StarLoader. */
    private static void send(Event e) {
        if (mockingDetails(e).isMock()) when(e.isServer()).thenReturn(true);
        StarLoader.fireEvent(e,true);
    }

    /** Optional timer path used by reactor-powered ships. */
    public interface TimedShip {
        TimedShip getManagerContainer();
        TimedShip getStealthAddOn();
        long getTimeLeftMs();
    }

    /** Drive the StarLoader scheduler without launching a game or reading a world. */
    private static void live(Signals mod,String script) throws Exception {
        ModStarter.justStartedSinglePlayer=true;
        System.setProperty("starmadedb.live","true");
        mod.onServerCreated(null);
        assert FastListenerCommon.segmentPieceAddListeners.isEmpty();
        ModStarter.justStartedSinglePlayer=false;
        System.clearProperty("starmadedb.live");
        mod.onServerCreated(null);
        System.setProperty("starmadedb.live","true");
        System.setProperty("starmadedb.ticks","1");
        var init=mock(ServerInitializeEvent.class,RETURNS_DEEP_STUBS);
        var server=init.getServerState();
        server.ENTITY_DATABASE_PATH="server-database/demo/";
        var universe=server.getUniverse();
        var sector=universe.getSector(4);
        var player=server.getPlayerStatesByName().get("fixture");
        verifyCarrier(player);
        var point=player.getCurrentSector();
        point.x=7;
        point.y=-2;
        point.z=1;
        sector.pos=point;
        when(sector.getDBId()).thenReturn(4L);
        when(universe.getSectorSet()).thenReturn(List.of(sector));
        var ship=server.getSegmentControllersByName().get("one");
        var kinds=ship.getClass().getMethod("getType").getReturnType().getEnumConstants();
        var shipKind=Arrays.stream(kinds).filter(k->((Enum<?>)k).name().equals("SHIP")).findFirst().orElseThrow();
        doReturn(shipKind).when(ship).getType();
        when(ship.getDbId()).thenReturn(9007199254740993L);
        when(ship.getSectorId()).thenReturn(4);
        when(ship.isFullyLoaded()).thenReturn(true);
        when(ship.getUniqueIdentifier()).thenReturn("ENTITY_SHIP_fixture");
        when(ship.getFactionId()).thenReturn(7);
        when(ship.getId()).thenReturn(22);
        field(ship,"railController",mock(ship.getClass().getField("railController").getType()));
        when(ship.railController.getRoot()).thenReturn(ship);
        field(ship.getWorldTransform(),"origin",new javax.vecmath.Vector3f(1,2,3));
        when(server.getSegmentControllersByName().values()).thenReturn(List.of(ship));
        when(player.getDbId()).thenReturn(3L);
        when(player.getName()).thenReturn("fixture");
        when(player.getCredits()).thenReturn(9007199254740995L);
        when(player.getDeaths()).thenReturn(3);
        when(player.getPing()).thenReturn(42);
        when(ship.getTotalElements()).thenReturn(77);
        when(ship.getHpController().getHp()).thenReturn(51L);
        when(server.getPlayerStatesByName().values()).thenReturn(List.of(player));
        var manager=server.getFleetManager();
        var fleet=manager.getByFleetDbId(8L);
        fleet.dbid=8;
        var member=fleet.getMembers().get(0);
        member.entityDbId=9007199254740993L;
        when(fleet.getMembers()).thenReturn(List.of(member));
        when(fleet.getCurrentMoveTarget()).thenReturn(point);
        var command=fleet.getCurrentCommand();
        doReturn(command.getClass().getMethod("getCommandType").getReturnType().getEnumConstants()[0]).when(command).getCommandType();
        field(manager,"fleetCache",new it.unimi.dsi.fastutil.longs.Long2ObjectOpenHashMap<>(Map.of(8L,fleet)));
        var faction=server.getFactionManager().getFaction(7);
        when(faction.getIdFaction()).thenReturn(7);
        when(faction.getHomeSector()).thenReturn(point);
        when(server.getFactionManager().getFactionCollection()).thenReturn(List.of(faction));
        when(player.isAdmin()).thenReturn(true);
        when(player.getFactionRights()).thenReturn((byte)3);
        when(player.getFactionPermission()).thenReturn(9007199254740995L);
        var inventory=player.getInventory();
        var primary=inventory.getSlot(1);
        var multi=inventory.getSlot(2);
        var extra=inventory.getSlot(3);
        when(primary.getType()).thenReturn((short)42);
        when(primary.count()).thenReturn(200);
        when(multi.isMultiSlot()).thenReturn(true);
        when(extra.getType()).thenReturn((short)55);
        when(extra.count()).thenReturn(4);
        when(multi.getSubSlots()).thenReturn(List.of(primary,extra));
        when(inventory.getMap().values().iterator()).thenAnswer(call -> {
            var slots=List.of(primary,multi).iterator();
            var iterator=mock(it.unimi.dsi.fastutil.objects.ObjectBidirectionalIterator.class);
            when(iterator.hasNext()).thenAnswer(ignore -> slots.hasNext());
            when(iterator.next()).thenAnswer(ignore -> slots.next());
            return iterator;
        });
        var roles=faction.getRoles();
        var roleType=roles.getClass().getMethod("getRoles").getReturnType().getComponentType();
        var role=mock(roleType);
        field(role,"role",9007199254740993L);
        var list=java.lang.reflect.Array.newInstance(roleType,1);
        java.lang.reflect.Array.set(list,0,role);
        doReturn(list).when(roles).getRoles();
        when(server.getAdmins().size()).thenReturn(2);
        when(server.getBlackListedNames().size()).thenReturn(4);
        System.setProperty("starmadedb.archive","true");
        System.setProperty("starmadedb.inventory","true");
        System.setProperty("starmadedb.edits","true");
        System.setProperty("starmadedb.industry","true");
        mod.onServerCreated(init);
        mod.onServerCreated(init);
        var join=new PlayerJoinWorldEvent(null,player);
        StarLoader.fireEvent(join,false);
        join.setCanceled(true);
        send(join);
        send(new PlayerJoinWorldEvent(null,player));
        send(new PlayerDeathEvent(player,null));
        send(mock(PlayerSpawnEvent.class,RETURNS_DEEP_STUBS));
        send(new PlayerChangeSectorEvent(player,1,4));
        send(new PlayerJoinFactionEvent(0,7,player));
        send(new PlayerLeaveFactionEvent(faction,"fixture"));
        send(new PlayerPickupFreeItemEvent(player,mock(PlayerPickupFreeItemEvent.class,RETURNS_DEEP_STUBS).getItem(),Event.Condition.POST));
        send(new PlayerLeaveWorldEvent("fixture",7,point));
        send(new FactionCreateEvent(faction,player));
        var relations=FactionRelationChangeEvent.class.getMethod("getOldRelation").getReturnType().getEnumConstants();
        var relation=mock(FactionRelationChangeEvent.class);
        when(relation.getFrom()).thenReturn(faction);
        when(relation.getTo()).thenReturn(faction);
        doReturn(relations[0]).when(relation).getOldRelation();
        doReturn(relations[1]).when(relation).getNewRelation();
        send(relation);
        var claim=mock(SystemClaimEvent.class,RETURNS_DEEP_STUBS);
        send(claim);
        when(claim.getFaction()).thenReturn(null);
        send(claim);
        send(mock(BuyTradeEvent.class,RETURNS_DEEP_STUBS));
        send(mock(SellTradeEvent.class,RETURNS_DEEP_STUBS));
        send(new FleetCacheEvent(manager,fleet));
        send(new FleetUnCacheEvent(manager,fleet));
        var attack=mock(FleetAttackedEvent.class);
        when(attack.getMember()).thenReturn(member);
        when(attack.getFleet()).thenReturn(fleet);
        send(attack);
        send(new SegmentControllerSpawnEvent(point,ship));
        send(new SegmentControllerFullyLoadedEvent(ship));
        send(mock(SegmentControllerUnloadEvent.class,RETURNS_DEEP_STUBS));
        send(mock(SegmentControllerOverheatEvent.class,RETURNS_DEEP_STUBS));
        send(new SegmentControllerChangeFactionEvent(ship,7,8));
        send(new SectorUnloadEvent(new it.unimi.dsi.fastutil.objects.ObjectArrayList<>(),sector));
        send(new WorldSaveEvent(false,false,null,Event.Condition.POST));
        send(new PlayerDamageEvent(4.5f,null,null,player));
        send(mock(PlayerInventoryTooFullToPickupFreeItemEvent.class,RETURNS_DEEP_STUBS));
        send(new InventoryPutMetaItemEvent(3,null,(short)17,null));
        send(new PlayerRequestMetaBlueprintEvent(player,false,false,"private-design"));
        send(new BlockPublicPermissionEvent(ship,point,33,false));
        send(mock(ShipyardEnterStateEvent.class,RETURNS_DEEP_STUBS));
        send(new SystemsRebootingEvent(ship,null,true));
        send(new ShipJumpEngageEvent(ship,point,point));
        send(mock(NPCDiplomacyActionEvent.class,RETURNS_DEEP_STUBS));
        send(mock(NPCExecuteDiplomacyReactionEvent.class,RETURNS_DEEP_STUBS));
        var generated=mock(SectorGenerateEvent.class,RETURNS_DEEP_STUBS);
        doReturn(SectorGenerateEvent.class.getMethod("getType").getReturnType().getEnumConstants()[0]).when(generated).getType();
        send(generated);
        var planet=mock(PlanetCreateEvent.class,RETURNS_DEEP_STUBS);
        doReturn(PlanetCreateEvent.class.getMethod("getPlanetType").getReturnType().getEnumConstants()[0]).when(planet).getPlanetType();
        send(planet);
        send(new PlayerDeathEvent(null,null));
        var segment=mock(SegmentPieceAddEvent.class,RETURNS_DEEP_STUBS).getSegment();
        when(segment.getSegmentController()).thenReturn(ship);
        when(segment.getAbsoluteIndex((byte)0,(byte)0,(byte)0)).thenReturn(123L);
        var listener=FastListenerCommon.factoryManufactureListeners.get(0);
        assert listener.equals(listener) && !listener.equals(mod);
        assert listener.hashCode()==System.identityHashCode(listener);
        assert listener.toString().equals("StarMade DB factory observer");
        assert listener.onPreManufacture(null,inventory,null);
        var produce=Arrays.stream(FactoryManufactureListener.class.getMethods())
            .filter(m->m.getName().equals("onProduceItem")).findFirst().orElseThrow();
        var types=produce.getParameterTypes();
        var recipe=mock(types[0]);
        var products=types[0].getMethod("getRecipeProduct");
        var productType=products.getReturnType().getComponentType();
        var product=mock(productType);
        var resource=types[3].getConstructor(int.class,short.class);
        var output=resource.newInstance(9,(short)42);
        doReturn(singletonArray(productType,product)).when(recipe);
        products.invoke(recipe);
        doReturn(singletonArray(types[3],resource.newInstance(2,(short)41))).when(product);
        productType.getMethod("getInputResource").invoke(product);
        doReturn(singletonArray(types[3],output)).when(product);
        productType.getMethod("getOutputResource").invoke(product);
        var producer=mock(types[2]);
        doReturn(3).when(producer);
        types[2].getMethod("getFactoryCapability").invoke(producer);
        doReturn(recipe).when(producer);
        types[2].getMethod("getCurrentRecipe").invoke(producer);
        when(inventory.getOverallQuantity((short)41)).thenReturn(11);
        when(inventory.getParameterIndex()).thenReturn(9007199254740993L);
        when(inventory.getInventoryHolder().getId()).thenReturn(22);
        // Exercise both callback paths in the installed game engine.
        String factoryPackage=types[2].getPackageName();
        var engine=Class.forName(factoryPackage.substring(0,factoryPackage.lastIndexOf('.'))+".FactoryAddOn");
        var manufacture=Arrays.stream(engine.getMethods()).filter(m->m.getName().equals("produce")).findFirst().orElseThrow();
        manufacture.invoke(null,recipe,0,inventory,producer,new it.unimi.dsi.fastutil.ints.IntOpenHashSet(),null);
        verify(inventory).incExistingOrNextFreeSlot((short)41,5);
        verify(inventory).incExistingOrNextFreeSlot((short)42,27);
        // A separate input object with the same item type is still not an output.
        produce.invoke(listener,recipe,inventory,producer,resource.newInstance(9,(short)42),9,null);
        produce.invoke(listener,null,null,null,null,1,null);
        send(mock(SegmentControllerControlMapConnectionAddEvent.class,RETURNS_DEEP_STUBS));
        send(mock(SegmentControllerControlMapConnectionRemoveEvent.class,RETURNS_DEEP_STUBS));
        byte b=0;
        for(boolean side : List.of(false,true)){
            for(int i=0;i<50;i++)FastListenerCommon.segmentPieceAddListeners.get(0).onAdd(ship,(short)2,b,b,b,b,segment,true,1L,side);
            FastListenerCommon.segmentPieceRemoveListeners.get(0).onBlockRemove((short)2,1,b,b,b,b,segment,false,side);
        }
        var path=Path.of("moddata","StarMadeDB","world.json");
        StarRunnable.tickAll(false);
        sample();
        mod.publish();
        assert Files.readString(path).contains("\"jam\":false");
        assert Files.readString(path).contains("\"sampleIntervalMs\":0");
        when(ship.isCloakedFor(null)).thenReturn(true);
        when(ship.isJammingFor(null)).thenReturn(true);
        sample();
        mod.publish();
        for(int i=0;i<100 && !Files.exists(path);i++)Thread.sleep(25);
        assert Files.readString(path).contains("ENTITY_SHIP_fixture"):Files.readString(path);
        assert !Files.readString(path).contains("\"fixture\"");
        Process consumer=new ProcessBuilder("node",script,"live").inheritIO().start();
        assert consumer.waitFor()==0;
        ModStarter.justStartedClient=true;
        produce.invoke(listener,recipe,inventory,producer,output,99,null);
        var before=Files.readString(path);
        String session=new com.google.gson.JsonParser().parse(before).getAsJsonObject().get("epoch").getAsString();
        var counts=Files.readString(path.resolveSibling("signals"));
        send(new PlayerChangeSectorEvent(player,111,222));
        FastListenerCommon.segmentPieceAddListeners.get(0).onAdd(ship,(short)2,b,b,b,b,segment,true,1L,true);
        FastListenerCommon.segmentPieceRemoveListeners.get(0).onBlockRemove((short)2,1,b,b,b,b,segment,false,true);
        sample();
        mod.publish();
        assert Files.readString(path).equals(before);
        ModStarter.justStartedClient=false;
        mod.publish();
        assert counts.equals(Files.readString(path.resolveSibling("signals")));
        when(ship.isCloakedFor(null)).thenReturn(false);
        sample();
        when(ship.isJammingFor(null)).thenReturn(false);
        sample();
        sample();
        var timer=mock(TimedShip.class,RETURNS_DEEP_STUBS);
        when(timer.getManagerContainer().getStealthAddOn().getTimeLeftMs()).thenReturn(900L,-1L);
        assert Signals.remaining(timer)==900L;
        assert Signals.remaining(timer)==null;
        assert Signals.remaining(new Object())==null;
        when(ship.isDocked()).thenReturn(true);
        sample();
        mod.publish();
        assert Files.readString(path).contains("\"inherited\":null");
        var parent=mock(ShipJumpEngageEvent.class,RETURNS_DEEP_STUBS).getController();
        when(parent.isFullyLoaded()).thenReturn(true);
        when(parent.getDbId()).thenReturn(33L);
        when(parent.isUsingPowerReactors()).thenReturn(true);
        when(ship.railController.getRoot()).thenReturn(parent);
        sample();
        mod.publish();
        assert Files.readString(path).contains("\"sourceEntityId\":\"33\"");
        assert Files.readString(path).contains("\"inherited\":true");
        when(parent.getDbId()).thenReturn(-1L);
        when(ship.getId()).thenReturn(23);
        when(ship.isJammingFor(null)).thenReturn(true);
        sample();
        mod.publish();
        assert Files.readString(path).contains("\"sourceEntityId\":null");
        when(ship.isFullyLoaded()).thenReturn(false);
        sample();
        when(ship.isFullyLoaded()).thenReturn(true);
        when(parent.isFullyLoaded()).thenReturn(false);
        sample();
        when(parent.isFullyLoaded()).thenReturn(true);
        when(ship.railController.getRoot()).thenReturn(null);
        sample();
        mod.publish();
        assert Files.readString(path).contains("\"jam\":null");
        assert Files.readString(path).contains("\"cloak\":null");
        when(ship.railController.getRoot()).thenReturn(parent);
        when(ship.isJammingFor(null)).thenReturn(false);
        when(ship.isCloakedFor(null)).thenReturn(true);
        sample();
        mod.publish();
        assert Files.readString(path).contains("\"cloak\":true");
        var station=Arrays.stream(kinds).filter(k->!((Enum<?>)k).name().equals("SHIP")).findFirst().orElseThrow();
        doReturn(station).when(ship).getType();
        sample();
        mod.publish();
        assert !Files.readString(path).contains("\"stealth\"");
        doReturn(shipKind).when(ship).getType();
        when(server.getBlackListedNames().size()).thenReturn(5);
        when(ship.getDbId()).thenReturn(-1L);
        when(player.getDbId()).thenReturn(-1L);
        when(fleet.getCurrentMoveTarget()).thenReturn(null);
        when(fleet.getCurrentCommand()).thenReturn(null);
        when(sector.getDBId()).thenReturn(-1L);
        sample();
        when(ship.getDbId()).thenReturn(99L);
        var remote=ship.getRemoteTransformable();
        when(ship.getRemoteTransformable()).thenReturn(null);
        sample();
        var other=ship;
        when(ship.getRemoteTransformable()).thenReturn(remote);
        when(ship.getSectorId()).thenReturn(0);
        when(server.getSegmentControllersByName().values()).thenReturn(List.of(other));
        when(universe.getSector(0)).thenReturn(null);
        sample();
        when(universe.getSector(0)).thenReturn(sector);
        var pos=new javax.vecmath.Vector3f(Float.NaN,0,0);
        field(other.getWorldTransform(),"origin",pos);
        sample();
        pos.set(0,Float.NaN,0);
        sample();
        pos.set(0,0,Float.NaN);
        sample();
        pos.set(0,0,0);
        when(other.getHpController()).thenReturn(null);
        sample();
        for(int i=0;i<1025;i++)send(new PlayerDeathEvent(player,null));
        sample();
        Thread.sleep(300);
        assert Files.readString(path).contains("\"target\":null");
        assert !Files.readString(path).contains("player.join");
        when(universe.getSectorSet()).thenThrow(new IllegalStateException());
        sample();
        Thread.sleep(300);
        assert Files.readString(path).contains("unavailable");
        try {
            Signals.add(java.util.Collections.nCopies(Signals.LIMIT,""),"");
            throw new AssertionError();
        } catch(IllegalStateException expected) { assert expected.getMessage().contains("large"); }

        assert decoded(mod,Map.of("value",Double.NaN)).contains("invalid");
        assert decoded(mod,Map.of("value","x".repeat(8388608))).contains("overflow");
        StarRunnable.tickAll(false);
        mod.onDisable();
        StarRunnable.tickAll(false);
        assert Files.readString(path).contains("stopped");
        assert StarLoader.getListeners(PlayerDeathEvent.class).isEmpty();
        assert FastListenerCommon.segmentPieceAddListeners.isEmpty();
        assert FastListenerCommon.segmentPieceRemoveListeners.isEmpty();
        assert FastListenerCommon.factoryManufactureListeners.isEmpty();
        var dir=path.getParent();
        var saved=archive(dir);
        assert saved.contains("player.join") && saved.contains("entity.blocks");
        assert saved.contains("admin.lists") && saved.contains("\"blockedNames\":\"5\"");
        assert saved.split("player.death",-1).length==1028;
        assert !saved.contains("fixture");
        assert !saved.contains("fromRuntimeId\":\"111");
        assert saved.split("entity.blocks",-1).length==2;
        Process replay=new ProcessBuilder("node",script,"replay",session).inheritIO().start();
        assert replay.waitFor()==0;
        System.clearProperty("starmadedb.archive");
        System.clearProperty("starmadedb.edits");
        System.clearProperty("starmadedb.industry");
        System.clearProperty("starmadedb.inventory");
        doReturn(List.of(sector)).when(universe).getSectorSet();
        when(player.getDbId()).thenReturn(3L);
        mod.onEnable();
        mod.onServerCreated(init);
        assert StarLoader.getListeners(SegmentControllerControlMapConnectionAddEvent.class).isEmpty();
        assert FastListenerCommon.factoryManufactureListeners.isEmpty();
        FastListenerCommon.segmentPieceAddListeners.get(0).onAdd(ship,(short)2,b,b,b,b,segment,true,1L,true);
        FastListenerCommon.segmentPieceRemoveListeners.get(0).onBlockRemove((short)2,1,b,b,b,b,segment,false,true);
        for(int i=0;i<4;i++) sample();
        Thread.sleep(300);
        String defaults=Files.readString(path);
        assert defaults.contains("entity.blocks") && defaults.contains("credits"):defaults;
        assert !defaults.contains("inventory") && !defaults.contains("block.add") && !defaults.contains("block.remove");
        mod.onDisable();
        assert archive(dir).equals(saved);
        // Exercise the per-structure cap separately from the archive retention test.
        var counters=new Signals();
        for(int i=0;i<=Signals.LIMIT;i++) counters.block(i,0);
        counters.block(1,1);

        // A blocked directory must not stop callbacks or lose the chunk being retried.
        System.setProperty("starmadedb.archive","true");
        mod.onEnable();
        mod.onServerCreated(init);
        var moved=dir.resolveSibling("retained");
        synchronized (mod) {
            var clock=Signals.class.getDeclaredField("archivedAt");
            clock.setAccessible(true);
            clock.setLong(mod,System.nanoTime());
            mod.record("test.interval",Map.of());
            mod.publish();
            assert archive(dir).equals(saved);
            clock.setLong(mod,System.nanoTime()-11_000_000_000L);
            mod.publish();
            assert archive(dir).contains("test.interval");
            saved=archive(dir);
            Files.move(dir,moved);
            Files.writeString(dir,"blocked");
            for(int i=1;i<=8195;i++) mod.record("test.burst",Map.of("n",Integer.toString(i)));
        }
        mod.publish();
        mod.publish();
        mod.record("test.final",Map.of());
        mod.block(314,0);
        Files.delete(dir);
        mod.onDisable();
        var recovered=archive(dir);
        assert recovered.contains("\"dropped\":3") && recovered.contains("test.final");
        assert recovered.contains("\"entityId\":\"314\"");
        assert recovered.split("test.burst",-1).length==8193;
        assert archive(moved).equals(saved);
    }

    /** Gather detached archive chunks, including the final shutdown flush. */
    private static String archive(Path dir) throws Exception {
        StringBuilder text=new StringBuilder();
        try(var files=Files.newDirectoryStream(dir,"events-*.json")){
            for(var file:files) text.append(Files.readString(file));
        }
        return text.toString();
    }

    /** Trigger one sample with the test frequency. */
    private static void sample() {
        StarRunnable.tickAll(false);
        StarRunnable.tickAll(false);
    }
}
