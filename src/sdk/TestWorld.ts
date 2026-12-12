/** @fileoverview Disposable, synthetic HSQLDB worlds for SDK integration tests. */
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HSQLManagerConfiguration } from '../core/HSQLManager.js';
import type { TransactionManager } from '../core/modules/transactions/TransactionManager.js';
import { JDBCConnectionFactory } from '../core/modules/connection/JDBCConnectionFactory.js';
import { HSQLManager } from '../core/HSQLManager.js';
import { StarMadeDB } from './StarMadeDB.js';

/** Independent test-world schema. No game data is used. */
const ddl = [
    'CREATE MEMORY TABLE CUSTOM_EXTENSION (ID INTEGER)',
    'CREATE MEMORY TABLE SECTORS (ID BIGINT NOT NULL PRIMARY KEY, X INTEGER, Y INTEGER, Z INTEGER, TYPE INTEGER, NAME VARCHAR(128), PROTECTION INTEGER)',
    'CREATE MEMORY TABLE VISIBILITY (ID BIGINT, X INTEGER, Y INTEGER, Z INTEGER, TIMESTAMP BIGINT, PRIMARY KEY(ID,X,Y,Z))',
    'CREATE MEMORY TABLE NPC_STATS (ID INTEGER, SYS_X INTEGER, SYS_Y INTEGER, SYS_Z INTEGER, FLEET_SPAWNS INTEGER, ENTITY_SPAWNS INTEGER, PRIMARY KEY(ID,SYS_X,SYS_Y,SYS_Z))',
    'CREATE MEMORY TABLE ID_GEN_TABLE (ID VARCHAR(128) PRIMARY KEY, ID_GEN BIGINT NOT NULL)',
    'CREATE MEMORY TABLE PLAYERS (ID BIGINT NOT NULL PRIMARY KEY, NAME VARCHAR(512) NOT NULL, STARMADE_NAME VARCHAR(512) NOT NULL, FACTION INTEGER NOT NULL, PERMISSION BIGINT NOT NULL)',
    'CREATE MEMORY TABLE ENTITIES (ID BIGINT NOT NULL PRIMARY KEY, UID VARCHAR(128) NOT NULL, X INTEGER NOT NULL, Y INTEGER NOT NULL, Z INTEGER NOT NULL, TYPE TINYINT NOT NULL, NAME VARCHAR(64), FACTION INTEGER)',
    'CREATE MEMORY TABLE FLEETS (ID BIGINT NOT NULL PRIMARY KEY, FLAGSHIP_ID BIGINT NOT NULL REFERENCES ENTITIES(ID), NAME VARCHAR(128), OWNER VARCHAR(128), COMMAND VARBINARY(1024), SAVED_REMOTES VARBINARY(1024), COMBINED_TARGETING BOOLEAN, MESSAGE_LOG VARCHAR(4096))',
    'CREATE MEMORY TABLE FLEET_MEMBERS (ID BIGINT NOT NULL PRIMARY KEY, FLEET_ID BIGINT NOT NULL REFERENCES FLEETS(ID), ENTITY_ID BIGINT NOT NULL REFERENCES ENTITIES(ID), LIST_INDEX INTEGER NOT NULL, DOCKED_TO BIGINT NOT NULL, FACTION INTEGER NOT NULL, CARGO_CAPACITY DOUBLE DEFAULT 0 NOT NULL, UNIQUE(FLEET_ID, ENTITY_ID))'
];

/** Stable identifiers in the synthetic fleet fixture. */
export interface FleetFixture {
    /** Fleet ID. */
    fleet: string;
    /** Leading entity ID. */
    flagship: string;
    /** Escort entity ID beyond JavaScript's safe integer range. */
    escort: string;
    /** Controlling player ID. */
    player: string;
    /** Faction number shared by the player and fleet entities. */
    faction: number;
}

/** Disposable world and helper to compose the fleet scenario. */
export interface TestWorld {
    /** Read-only connection configuration by default. */
    config: HSQLManagerConfiguration;
    /** Seed one fleet scenario with stable, caller-selectable identifiers. */
    seedFleet(ids?: Partial<FleetFixture>): Promise<FleetFixture>;
    /** Seed malformed binary cells, large identifiers, a trade station and composite observations. */
    seedDiagnostics():Promise<FleetFixture>;
    /** Remove this directory after all callers have closed their managers. */
    close(): Promise<void>;
}

/** Make a new disposable world. Each call owns a separate directory and database. */
export async function createTestWorld(): Promise<TestWorld> {
    const starmadeDir = await mkdtemp(join(tmpdir(), 'starmade-sdk-'));
    const worldName = 'fixture';
    const base = join(starmadeDir, 'server-database', worldName, 'index');
    const config: HSQLManagerConfiguration = { starmadeDir, worldName,
        logging: { level: 'error', enableConsole: false, enableFile: false } };
    const close = () => rm(starmadeDir, { recursive: true, force: true });
    try {
        await mkdir(base, { recursive: true });
        await writeFile(join(base, '.properties'), 'version=2.3.4\n');
        const factory = new JDBCConnectionFactory();
        try {
            // The UUID-suffixed private directory is the only path where creation is allowed.
            const context = new HSQLManager(config);
            try { await factory.initialize(context); }
            finally { await context.destroy(); }
            const connection = await factory.createConnection({
                url: `jdbc:hsqldb:file:${base}/;shutdown=true`, autoCommit: true, readOnly: false, timeoutMs: 30000
            });
            for (const statement of ddl) await connection.execute(statement);
        } finally { await factory.destroy(); }
        return { config, close, seedFleet: ids => seedFleet(config, ids),seedDiagnostics:()=>seedDiagnostics(config) };
    } catch (error) {
        await close();
        throw error;
    }
}

/** Insert the related fixture rows in one transaction on the disposable world. */
async function seedFleet(config: HSQLManagerConfiguration, overrides: Partial<FleetFixture> = {}): Promise<FleetFixture> {
    const ids = { fleet: '1', flagship: '10', escort: '9007199254740993', player: '1', faction: 17, ...overrides };
    const write = { ...config, connection: { readOnly: false } };
    await StarMadeDB.withDatabase(write, async db => {
        const transactions = db.manager.getModule<TransactionManager>('TransactionManager')!;
        await transactions.executeTransaction(async tx => {
            await tx.execute('INSERT INTO PLAYERS VALUES (?, ?, ?, ?, ?)', [ids.player, 'fixture-player', 'Fixture Player', ids.faction, '0']);
            for (const [id, label] of [[ids.flagship, 'fixture-flagship'], [ids.escort, 'fixture-escort']]) {
                await tx.execute('INSERT INTO ENTITIES VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [id, label, 0, 0, 0, 5, label, ids.faction]);
            }
            await tx.execute('INSERT INTO FLEETS (ID, FLAGSHIP_ID, NAME, OWNER) VALUES (?, ?, ?, ?)', [ids.fleet, ids.flagship, 'Fixture Fleet', 'fixture-player']);
            for (const [index, entity] of [ids.flagship, ids.escort].entries()) {
                await tx.execute('INSERT INTO FLEET_MEMBERS (ID, FLEET_ID, ENTITY_ID, LIST_INDEX, DOCKED_TO, FACTION) VALUES (?, ?, ?, ?, ?, ?)',
                    [entity, ids.fleet, entity, index, '-1', ids.faction]);
            }
        });
    });
    return ids;
}

/** Install a deterministic review scenario in a fresh disposable world. */
async function seedDiagnostics(config:HSQLManagerConfiguration) {
    const ids=await seedFleet(config);
    await StarMadeDB.withDatabase({...config,connection:{readOnly:false}},async db=>{
        await db.manager.getModule<TransactionManager>('TransactionManager')!.executeTransaction(async tx=>{
            await tx.execute('CREATE MEMORY TABLE TRADE_NODES(ID BIGINT PRIMARY KEY,SEC_X INT,SEC_Y INT,SEC_Z INT,STATION_NAME VARCHAR(64),FACTION INT,VOLUME DOUBLE,CAPACITY DOUBLE,CREDITS BIGINT,ITEMS VARBINARY(1024))',[]);
            await tx.execute('INSERT INTO TRADE_NODES VALUES (1,0,0,0,?,17,1,2,?,?)',['Fixture Market',ids.escort,Buffer.of(255)]);
            await tx.execute('UPDATE FLEETS SET COMMAND=? WHERE ID=?',[Buffer.of(255),ids.fleet]);
        });
        await db.atomic(async tx=>{
            await tx.observe(ids.player,[{x:1,y:0,z:0},{x:2,y:0,z:0}],10);
            await tx.observe(ids.player,[{x:3,y:0,z:0}],20);
        });
    });
    return ids;
}
