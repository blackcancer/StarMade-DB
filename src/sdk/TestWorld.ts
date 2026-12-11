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
    'CREATE MEMORY TABLE PLAYERS (ID BIGINT PRIMARY KEY, NAME VARCHAR(512) NOT NULL, STARMADE_NAME VARCHAR(512) NOT NULL, FACTION INTEGER NOT NULL, PERMISSION BIGINT NOT NULL)',
    'CREATE MEMORY TABLE ENTITIES (ID BIGINT PRIMARY KEY, UID VARCHAR(128) NOT NULL, X INTEGER NOT NULL, Y INTEGER NOT NULL, Z INTEGER NOT NULL, TYPE TINYINT NOT NULL, NAME VARCHAR(64), FACTION INTEGER)',
    'CREATE MEMORY TABLE FLEETS (ID BIGINT PRIMARY KEY, FLAGSHIP_ID BIGINT NOT NULL REFERENCES ENTITIES(ID), NAME VARCHAR(128), OWNER VARCHAR(128), COMMAND VARBINARY(1024), SAVED_REMOTES VARBINARY(1024), COMBINED_TARGETING BOOLEAN, MESSAGE_LOG VARCHAR(4096))',
    'CREATE MEMORY TABLE FLEET_MEMBERS (ID BIGINT PRIMARY KEY, FLEET_ID BIGINT NOT NULL REFERENCES FLEETS(ID), ENTITY_ID BIGINT NOT NULL REFERENCES ENTITIES(ID), LIST_INDEX INTEGER NOT NULL, DOCKED_TO BIGINT NOT NULL, FACTION INTEGER NOT NULL, CARGO_CAPACITY DOUBLE DEFAULT 0 NOT NULL, UNIQUE(FLEET_ID, ENTITY_ID))'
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
        return { config, close, seedFleet: ids => seedFleet(config, ids) };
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
