/** @fileoverview Read local StarLoader snapshots and derive filtered, resumable views. */
import {readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {ConfigurationError} from '../core/errors.js';
import {regular,subscribe,type ChangeSubscription} from './Changes.js';

/** Sector coordinates or local position, in X/Y/Z order. */
export type LiveVector = readonly [number,number,number];

/** Effective server-side ship effects at the frame timestamp, independent of observer sensors. */
export interface ShipStealthStatus {
    /** Whether the ship is jamming. Null means the observation failed. */
    readonly jam:boolean|null;
    /** Whether the ship is cloaked. Null means the observation failed. */
    readonly cloak:boolean|null;
    /** Positive remaining reactor duration at sampling time, or null when unavailable. */
    readonly remainingMs:number|null;
    /** Whether the effective source is another structure, or null for ambiguous docking. */
    readonly inherited:boolean|null;
    /** Decimal database ID of the resolved source, or null when unavailable. */
    readonly sourceEntityId:string|null;
}

/**
 * Private observation of a player's root ship at the frame timestamp.
 * Older companions omit carrier. Null means no ship could be confirmed.
 */
export interface PlayerCarrier {
    /** Nonnegative ship database ID in the current world, without precision loss. */
    readonly id:string;
    /** Nominal jump distance in sectors. Null means unknown. Zero is a measured value. */
    readonly sectors:number|null;
}

/** Exact decimal database identifier within the specified row kind. */
interface Identity {
    /** Scoped by world and kind. */
    id:string;
}

/** State visible to the server at a sampling tick. */
export type LiveRow = Identity & (
    | {kind:'server';id:'0';heapUsed:number;heapCommitted:number;heapMax:number;uptimeMs:number;sampleIntervalMs:number;shutdownSeconds:number}
    | {kind:'entity';sector:LiveVector;position:LiveVector;faction:number;entityType:number;runtimeId:number;uid:string;docked:boolean;status:{blocks:number;overheating:boolean;hp?:string;maxHp?:string;stealth?:ShipStealthStatus}}
    | {kind:'player';carrier?:PlayerCarrier|null;sector:LiveVector;faction:number;health:number;credits:string;kills:number;deaths:number;ping:number;access?:{admin:boolean;creative:boolean;godMode:boolean;rank:number;permissions:string};inventory?:Readonly<Record<string,string>>}
    | {kind:'sector';sector:LiveVector;active:boolean;protection:number}
    | {kind:'fleet';members:readonly string[];command:string|null;target:LiveVector|null}
    | {kind:'faction';sector:LiveVector;memberCount:number;homeId:string;npc:boolean;open:boolean;roles?:readonly string[]}
);

/** A server lifetime and the corresponding monotonic sample number. */
export interface LiveRevision {
    /** World directory name reported by StarMade. */
    world:string;
    /** Random identifier generated for this tracking session. */
    epoch:string;
    /** Sample number within the epoch. */
    seq:number;
    /** Server sample time in Unix milliseconds. */
    at:number;
}

/** Full authoritative replacement of the currently tracked subset. */
export interface LiveSnapshot extends LiveRevision {
    /** All matching rows, including unchanged rows. */
    rows:readonly LiveRow[];
}

/** Changes to the selected view. A leave can mean unload or loss of filter membership. */
export type LiveChange =
    | {type:'enter';after:LiveRow}
    | {type:'leave';before:LiveRow}
    | {type:'update';before:LiveRow;after:LiveRow};

/** Reset the view on snapshot, invalidate it on gap, otherwise apply one delta. */
export type LiveEvent =
    | ({type:'snapshot'} & LiveSnapshot)
    | ({type:'delta';changes:readonly LiveChange[]} & LiveRevision)
    | {type:'gap'};

/** Local trusted installation, world guard and optional view filters. */
export interface LiveOptions {
    /** Installation containing the moddata directory. */
    starmadeDir:string;
    /** Refuse data belonging to a different world. */
    worldName:string;
    /** Select one or more resource kinds. */
    kinds?:readonly LiveRow['kind'][];
    /** Select exact decimal database keys within those kinds. */
    ids?:readonly string[];
    /** Filter by current sector, faction home or fleet target. */
    sector?:LiveVector;
    /** Polling period from 20 to 5000 ms, default 250 ms. */
    intervalMs?:number;
    /** Expire stalled samples after this many milliseconds, default 15000. */
    staleMs?:number;
}

/** Reject corrupt, partial or stale data without echoing private input. */
function check(valid:unknown):asserts valid {
    if(!valid) throw new ConfigurationError('Invalid or unavailable StarLoader world view');
}

/** Match a canonical signed decimal identifier. */
function identifier(value:unknown){
    return typeof value==='string' && /^-?(?:0|[1-9]\d{0,18})$/.test(value);
}

/** Check a position or an integer sector vector. */
function vector(value:unknown,component:(n:number)=>boolean){
    return Array.isArray(value) && value.length===3 && value.every(component);
}

/** Accept legacy rows and unresolved carriers while enforcing Java long and int bounds. */
function validCarrier(value:any):boolean {
    return value===undefined || value===null ||
        (typeof value.id==='string' && /^(?:0|[1-9]\d{0,18})$/.test(value.id) &&
        BigInt(value.id)<=9223372036854775807n &&
        (value.sectors===null || (Number.isInteger(value.sectors) && value.sectors>=0 && value.sectors<=2147483647)));
}

/** Older producers omit the field. Never coerce unknown observations to false. */
function validStealth(value:any):boolean {
    return value===undefined || (value!==null &&
        [value.jam,value.cloak,value.inherited].every(flag=>flag===null || typeof flag==='boolean') &&
        (value.remainingMs===null || (Number.isSafeInteger(value.remainingMs) && value.remainingMs>0)) &&
        (value.sourceEntityId===null || identifier(value.sourceEntityId)));
}

/** Validate each kind before exposing it as a typed row. */
function validRow(row:any):row is LiveRow {
    if(!identifier(row?.id)) return false;
    if(row.kind==='server') return row.id==='0' && Number.isSafeInteger(row.shutdownSeconds) &&
        [row.heapUsed,row.heapCommitted,row.heapMax,row.uptimeMs,row.sampleIntervalMs].every(n=>Number.isSafeInteger(n) && n>=0);
    if(row.kind==='fleet') return (row.command===null || typeof row.command==='string') && Array.isArray(row.members) && row.members.every(identifier) &&
        (row.target===null || vector(row.target,Number.isSafeInteger));
    if(!vector(row.sector,Number.isSafeInteger)) return false;
    switch(row.kind){
        case 'sector': return typeof row.active==='boolean' && Number.isSafeInteger(row.protection);
        case 'player': return validCarrier(row.carrier) && Number.isSafeInteger(row.faction) && Number.isFinite(row.health) && identifier(row.credits) &&
            [row.kills,row.deaths,row.ping].every(Number.isSafeInteger) &&
            (row.access===undefined || (Number.isSafeInteger(row.access?.rank) && identifier(row.access.permissions) &&
                [row.access.admin,row.access.creative,row.access.godMode].every(flag=>typeof flag==='boolean'))) &&
            (row.inventory===undefined || (row.inventory!==null && typeof row.inventory==='object' && !Array.isArray(row.inventory) &&
                Object.entries(row.inventory).every(([item,count])=>identifier(item) && identifier(count))));
        case 'entity': return Number.isSafeInteger(row.status?.blocks) && typeof row.status.overheating==='boolean' && validStealth(row.status.stealth) &&
            (row.status.hp===undefined ? row.status.maxHp===undefined : identifier(row.status.hp) && identifier(row.status.maxHp)) &&
            Number.isSafeInteger(row.faction) && Number.isSafeInteger(row.entityType) &&
            vector(row.position,Number.isFinite) && Number.isSafeInteger(row.runtimeId) && typeof row.uid==='string' && typeof row.docked==='boolean';
        case 'faction': return typeof row.npc==='boolean' && typeof row.open==='boolean' && identifier(row.homeId) && Number.isSafeInteger(row.memberCount) && row.memberCount>=0 &&
            (row.roles===undefined || (Array.isArray(row.roles) && row.roles.every(identifier)));
        default: return false;
    }
}

/** Stable key shared by duplicate checks and membership diffs. */
function key(row:LiveRow){
    return row.kind+'/'+row.id;
}

/** Validate event ordering, scalar values and identifiers in either transport. */
function checkEvents(events:ServerActivity[]){
    let last=0;
    for(const item of events){
        check(Number.isSafeInteger(item?.id) && item.id>0 && (!last || item.id===last+1) &&
            Number.isSafeInteger(item.at) && typeof item.topic==='string' && /^[a-z]+[.][a-zA-Z]+$/.test(item.topic) &&
            item.fields && typeof item.fields==='object' && !Array.isArray(item.fields) &&
            Object.values(item.fields).every(value=>typeof value==='string'));
        last=item.id;
    }
}

/** Parse a local frame without leaking private content through parser errors. */
function parseFrame(data:string){
    try{return JSON.parse(data);}catch{throw new ConfigurationError('Malformed StarLoader world view');}
}

/** Validate a subscription once and keep independent filters for its lifetime. */
function reader({starmadeDir,worldName,kinds,ids,sector,staleMs=15000}:LiveOptions){
    check(starmadeDir && worldName && Number.isSafeInteger(staleMs) && staleMs>0);
    check(!kinds || kinds.every(kind=>['entity','sector','player','fleet','faction','server'].includes(kind)));
    check(!ids || ids.every(identifier));
    check(!sector || vector(sector,Number.isSafeInteger));
    const selected=new Set(kinds), keys=new Set(ids), location=sector?.join(',');
    const path=resolve(starmadeDir,'moddata','StarMadeDB','world.json');
    let revision='', sampled=0;
    return async()=>{
        const {file,stats}=await regular(path);
        try{
            check(stats.size<=8388608n && Math.abs(Date.now()-Number(stats.mtimeMs))<=staleMs);
            const current=[stats.ino,stats.mtimeNs,stats.size].join('/');
            if(revision===current){
                check(Math.abs(Date.now()-sampled)<=staleMs);
                return;
            }
            const data=await file.readFile('utf8');
            const frame=parseFrame(data);
            check(frame?.version===1 && frame.state==='ready' && frame.world===worldName &&
                typeof frame.epoch==='string' && frame.epoch.length>0 && Number.isSafeInteger(frame.seq) && frame.seq>0 &&
                Number.isSafeInteger(frame.at) && Math.abs(Date.now()-frame.at)<=staleMs &&
                Array.isArray(frame.rows) && frame.rows.length<=32768);
            const seen=new Set<string>(),rows:LiveRow[]=[];
            for(const row of frame.rows){
                check(validRow(row) && !seen.has(key(row)));
                seen.add(key(row));
                if(selected.size && !selected.has(row.kind)) continue;
                if(keys.size && !keys.has(row.id)) continue;
                const point=row.kind==='fleet'?row.target:row.kind==='server'?undefined:row.sector;
                if(location && point?.join(',')!==location) continue;
                rows.push(row);
            }
            const events:ServerActivity[]=frame.events;
            check(Array.isArray(events) && events.length<=1024);
            checkEvents(events);
            sampled=frame.at;
            revision=current;
            return {snapshot:{world:worldName,epoch:frame.epoch,seq:frame.seq,at:frame.at,rows} as LiveSnapshot,events};
        }finally{await file.close();}
    };
}

/** Read one complete sample or reject if the companion is missing, stale or incompatible. */
export async function readLiveWorld(options:LiveOptions):Promise<LiveSnapshot>{
    return (await reader(options)())!.snapshot;
}

/** Compute membership and value changes for consecutive complete samples. */
function diff(previous:LiveSnapshot,current:LiveSnapshot):LiveChange[]{
    const pending=new Map(previous.rows.map(row=>[key(row),row]));
    const changes:LiveChange[]=[];
    for(const after of current.rows){
        const before=pending.get(key(after));
        pending.delete(key(after));
        if(!before) changes.push({type:'enter',after});
        else if(!isDeepStrictEqual(before,after)) changes.push({type:'update',before,after});
    }
    for(const before of pending.values()) changes.push({type:'leave',before});
    return changes;
}

/** Start with a snapshot, coalesce outages, and rebase on skipped samples or server restart. */
export async function watchLiveWorld(options:LiveOptions,listener:(event:LiveEvent)=>void|Promise<void>):Promise<ChangeSubscription>{
    const {intervalMs=250}=options;
    check(Number.isInteger(intervalMs) && intervalMs>=20 && intervalMs<=5000 && typeof listener==='function');
    const config=structuredClone(options);
    let read=reader(config);
    let previous:LiveSnapshot|undefined;
    return subscribe<LiveEvent>(intervalMs,listener,async()=>{
        const current=(await read())?.snapshot;
        if(!current) return [];
        const before=previous;
        previous=current;
        if(!before || current.epoch!==before.epoch || current.seq!==before.seq+1)
            return [{type:'snapshot',...structuredClone(current)}];
        const changes=diff(before,current);
        const {world,epoch,seq,at}=current;
        return changes.length ? [{type:'delta',world,epoch,seq,at,changes:structuredClone(changes)}] : [];
    },()=>{
        previous=undefined;
        read=reader(config);
        return {type:'gap'};
    });
}

/** One advisory StarLoader callback. Field names are topic-specific and values are strings. */
export interface ServerActivity {
    /** Consecutive event number in the current epoch. */
    id:number;
    /** Callback time in Unix milliseconds. */
    at:number;
    /** Dotted event name, including future extension topics. */
    topic:string;
    /** Exact IDs, enum names or other scalar attributes. */
    fields:Readonly<Record<string,string>>;
}

/** Durable consumer checkpoint, independent of the sampling sequence. */
export interface ActivityCursor {
    /** Name of the server database. */
    world:string;
    /** Session identifier, changed on restart. */
    epoch:string;
    /** Last processed event, zero for an empty log. */
    id:number;
}

/** Event replay and filtering configuration. */
export interface ActivityOptions extends Pick<LiveOptions,'starmadeDir'|'worldName'|'intervalMs'|'staleMs'> {
    /** Resume immediately after this checkpoint. Omit to receive all retained events. */
    after?:ActivityCursor;
    /** Exact topic allowlist. Omit to subscribe to all topics. */
    topics?:readonly string[];
}

/** A reset requires reconciliation. A gap means the producer is currently unavailable. */
export type ActivityBatch =
    | {type:'gap'}
    | {type:'events'|'reset';cursor:ActivityCursor;events:readonly ServerActivity[]};

/** Replay the retained window and continue following callbacks, including short-lived events. */
export async function watchServerEvents(options:ActivityOptions,listener:(batch:ActivityBatch)=>void|Promise<void>):Promise<ChangeSubscription>{
    const {intervalMs=250,after,topics,worldName}=options;
    check(Number.isInteger(intervalMs) && intervalMs>=20 && intervalMs<=5000 && typeof listener==='function');
    check(!after || (after.world===worldName && typeof after.epoch==='string' && Number.isSafeInteger(after.id) && after.id>=0));
    check(!topics || (Array.isArray(topics) && topics.every(topic=>typeof topic==='string')));
    const selected=new Set(topics);
    const config=structuredClone(options);
    let read=reader(config);
    let cursor=structuredClone(after);
    return subscribe<ActivityBatch>(intervalMs,listener,async()=>{
        const frame=await read();
        if(!frame) return [];
        const {events,snapshot:{epoch,world}}=frame;
        const id=events.at(-1)?.id??0;
        const start=cursor?.id??0;
        const reset=start<id-events.length || (cursor && (cursor.epoch!==epoch || start>id));
        if(cursor && !reset && id===start) return [];
        cursor={epoch,world,id};
        const items=events.filter(e=>(reset || e.id>start) && (!selected.size || selected.has(e.topic)));
        return [{type:reset?'reset':'events',cursor:{...cursor},events:items}];
    },()=>{
        read=reader(config);
        return {type:'gap'};
    });
}

/** One saved chunk, scoped to a single world and mod session. */
export interface ArchivedActivity {
    /** Ordered events strictly after the requested checkpoint. */
    events:readonly ServerActivity[];
    /** Event IDs absent between the previous checkpoint and this batch. */
    missing:number;
    /** Producer queue evictions reported for the whole chunk. May overlap missing. */
    dropped:number;
    /** Last event ID in the chunk, suitable for resuming this epoch. */
    end:number;
}

/** Replay complete local chunks present at enumeration time, one at a time in ID order. */
export async function* replayServerEvents({starmadeDir,worldName,epoch,after=0}:
    Pick<LiveOptions,'starmadeDir'|'worldName'> & {epoch:string;after?:number}):AsyncGenerator<ArchivedActivity>{
    check(starmadeDir && worldName && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(epoch) &&
        Number.isSafeInteger(after) && after>=0);
    const dir=resolve(starmadeDir,'moddata','StarMadeDB');
    const prefix='events-'+epoch+'-';
    const ends=(await readdir(dir)).filter(name=>name.startsWith(prefix) && /^[1-9]\d*\.json$/.test(name.slice(prefix.length)))
        .map(name=>Number(name.slice(prefix.length,-5))).sort((a,b)=>a-b);
    let previous=0;
    for(const end of ends){
        check(Number.isSafeInteger(end));
        if(end<=after) continue;
        const {file,stats}=await regular(resolve(dir,prefix+end+'.json'));
        let chunk;
        try{
            check(stats.size<=8388608n);
            chunk=parseFrame(await file.readFile('utf8'));
        }finally{await file.close();}
        check(chunk?.version===1 && chunk.world===worldName && chunk.epoch===epoch && chunk.end===end &&
            Number.isSafeInteger(chunk.dropped) && chunk.dropped>=0 && Array.isArray(chunk.events) &&
            chunk.events.length>0 && chunk.events.length<=8192);
        const events:ServerActivity[]=chunk.events;
        checkEvents(events);
        check(events[0].id>previous && events.at(-1)!.id===end);
        const missing=Math.max(0,events[0].id-after-1);
        yield {events:events.filter(event=>event.id>after),missing,dropped:chunk.dropped,end};
        previous=after=end;
    }
}
