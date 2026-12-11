import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { DecodeError, FleetCommandObject, Tags, documentRevision, writeTo } from 'starmade-decoder';
import sinon from 'sinon';
import { describeSDKError, StarMadeDB } from '../../src/sdk/StarMadeDB.js';
import * as preview from '../../src/sdk/Preview.js';
import { createTestWorld, type TestWorld } from '../../src/sdk/TestWorld.js';
import { runCLI } from '../../src/sdk/cli.js';

describe('SDK Decoder integration', function () {
    this.timeout(30000);
    const id = '9007199254740995';
    const field = 'FLEETS.COMMAND';
    const idle = FleetCommandObject.create(1n, 'IDLE').toBytes();
    const move = FleetCommandObject.create(1n, 'MOVE_FLEET').toBytes();
    const invalid = Buffer.from([255]);
    let world: TestWorld;

    before(async () => { world = await createTestWorld(); await world.seedFleet({ fleet: id }); });
    after(async () => { await world.close(); });

    it('reports the binary location without the raw error message', () => {
        const failed = preview.tryInspectBinary(field, invalid);
        assert.equal(failed.ok, false);
        if (!failed.ok) {
            assert.equal(failed.diagnostic.field, field);
            assert.equal(failed.diagnostic.path, field);
            assert.equal(failed.diagnostic.offset, 0);
            assert.equal(failed.diagnostic.code, 'E_FORMAT');
            assert.ok(!('message' in failed.diagnostic));
        }
        assert.equal(preview.tryInspectBinary(field, idle, 'current').ok, true);
        assert.throws(() => preview.tryInspectBinary('FLEETS.NAME' as never, idle), /Unsupported binary field/);
        const error = new DecodeError('E_TRUNCATED', 'confidential', { offset: 8, version: 3, format: 'smd3' });
        const described = describeSDKError(error, 'decode');
        assert.equal(described.offset, 8);
        assert.equal(described.version, 3);
        assert.equal(described.format, 'smd3');
        assert.ok(!JSON.stringify(described).includes('confidential'));
    });

    it('compares and swaps exact SQL bytes and safely handles null, stale, and corrupt cells', async () => {
        const writable = { ...world.config, connection: { readOnly: false } };
        await StarMadeDB.withDatabase(writable, async db => {
            const empty = await db.readBinaryCell(field, id);
            assert.equal(empty?.revision, null);
            assert.equal(empty?.inspection, null);
            assert.equal(empty?.bytes, null);
            assert.equal(await db.readBinaryCell(field, '0'), null);
            for (const bad of [9007199254740992, '0 OR 1=1', '-9223372036854775809', 9223372036854775808n, null]) {
                await assert.rejects(() => db.readBinaryCell(field, bad as never), { code: 'VALIDATION_ERROR' });
            }
            await assert.rejects(() => db.readBinaryCell('FLEETS.NAME' as never, id), /Unsupported binary field/);
            await assert.rejects(() => db.prepareBinaryEdit(field, '0', null, idle), { code: 'CONFLICT_ERROR' });
            await assert.rejects(() => db.prepareBinaryEdit(field, id, null, invalid), { code: 'E_FORMAT' });
            await assert.rejects(() => db.prepareBinaryEdit(field, id, null, null as never), { code: 'VALIDATION_ERROR' });
            await assert.rejects(() => db.prepareBinaryEdit(field, id, null, [1] as never), { code: 'VALIDATION_ERROR' });

            const initial = await db.prepareBinaryEdit(field, BigInt(id), null, idle);
            assert.equal(initial.before.revision, null);
            assert.equal(initial.after.revision, documentRevision(idle));
            assert.equal(initial.after.inspection?.ok, true);
            initial.after.bytes!.fill(1);
            const fleets = await db.controller('FLEETS');
            assert.equal((await fleets.findById(id))?.get('COMMAND'), null);
            const query = () => db.queries.executeQuery('SELECT COMMAND FROM FLEETS WHERE ID = ' + id);
            await query();
            assert.equal((await query()).metadata?.fromCache, true);
            await initial.apply();
            assert.deepEqual(Buffer.from((await fleets.findById(id))!.get('COMMAND')), idle);
            assert.equal((await query()).metadata?.fromCache, false);
            await assert.rejects(initial.apply, { code: 'CONFLICT_ERROR' });
            assert.deepEqual((await db.readBinaryCell(field, id))?.bytes, idle);
            await assert.rejects(() => db.prepareBinaryEdit(field, id, null, move), { code: 'CONFLICT_ERROR' });

            const left = await db.prepareBinaryEdit(field, id, documentRevision(idle), move);
            const bytes = FleetCommandObject.create(2n, 'IDLE').toBytes();
            const right = await db.prepareBinaryEdit(field, id, documentRevision(idle), bytes, 'current');
            const outcomes = await Promise.allSettled([left.apply(), right.apply()]);
            assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
            const rejected = outcomes.find(item => item.status === 'rejected') as PromiseRejectedResult;
            assert.equal(rejected.reason.code, 'CONFLICT_ERROR');
            const current = (await db.readBinaryCell(field, id))!;
            assert.ok(current.bytes!.equals(move) || current.bytes!.equals(bytes));

            const unchanged = await db.prepareBinaryEdit(field, id, current.revision, current.bytes!);
            await unchanged.apply();
            const unequalLength = current.bytes!.subarray(0, -1);
            const priorLength = await db.prepareBinaryEdit(field, id, current.revision, idle);
            await db.queries.executeParameterizedQuery('UPDATE FLEETS SET COMMAND = ? WHERE ID = ?', [unequalLength, id]);
            await assert.rejects(priorLength.apply, { code: 'CONFLICT_ERROR' });
            assert.deepEqual((await db.readBinaryCell(field, id))?.bytes, unequalLength);

            const superseded = await db.prepareBinaryEdit(field, id, documentRevision(unequalLength), idle);
            await db.queries.executeParameterizedQuery('UPDATE FLEETS SET COMMAND = ? WHERE ID = ?', [invalid, id]);
            await assert.rejects(superseded.apply, { code: 'CONFLICT_ERROR' });
            const corrupt = await db.readBinaryCell(field, id);
            assert.equal(corrupt?.revision, documentRevision(invalid));
            assert.equal(corrupt?.inspection?.ok, false);
            const repair = await db.prepareBinaryEdit(field, id, corrupt!.revision, idle);
            await repair.apply();
            assert.deepEqual((await db.readBinaryCell(field, id))?.bytes, idle);
        });
        await StarMadeDB.withDatabase(world.config, async db => {
            const plan = await db.prepareBinaryEdit(field, id, documentRevision(idle), move);
            await assert.rejects(plan.apply, { code: 'CONFIGURATION_ERROR' });
        });
        await StarMadeDB.withDatabase({
            ...world.config, connection: { readOnly: false, autoCommit: false }, modules: { enableAdvancedCaching: false }
        }, async db => {
            const plan = await db.prepareBinaryEdit(field, id, documentRevision(idle), move);
            await assert.rejects(plan.apply, { code: 'CONFIGURATION_ERROR' });
        });
        await StarMadeDB.withDatabase({
            ...writable, modules: { enableAdvancedCaching: false }
        }, async db => {
            const plan = await db.prepareBinaryEdit(field, id, documentRevision(idle), move);
            await plan.apply();
            assert.deepEqual((await db.readBinaryCell(field, id))?.bytes, move);
        });
    });

    it('inspects exact entity IDs and caller-selected documents without deriving paths from the row', async () => {
        const tag = writeTo(Tags.int('count', 17));
        await StarMadeDB.withDatabase(world.config, async db => {
            assert.equal(await db.inspectEntity(0), null);
            await assert.rejects(() => db.inspectEntity(true as never), { code: 'VALIDATION_ERROR' });
            const row = await db.inspectEntity(9007199254740993n);
            assert.equal(row?.entity.ID, '9007199254740993');
            assert.equal(row?.entity.UID, 'fixture-escort');
            assert.equal(row?.resource, undefined);
            const selected = await db.inspectEntity('10', { source: tag, options: { format: 'tag' } });
            assert.equal(selected?.resource?.ok, true);
            const failed = await db.inspectEntity('10', { source: join(world.config.starmadeDir, 'absent.tag') });
            assert.equal(failed?.resource?.ok, false);
        });
        const log = sinon.stub(console, 'log');
        const err = sinon.stub(console, 'error');
        const path = [world.config.starmadeDir, world.config.worldName];
        try {
            assert.equal(await runCLI(['entity', ...path, '9007199254740993']), 0);
            assert.equal(JSON.parse(log.lastCall.args[0]).entity.ID, '9007199254740993');
            const file = join(world.config.starmadeDir, 'fixture.tag');
            await writeFile(file, tag);
            assert.equal(await runCLI(['entity', ...path, '10', file]), 0);
            assert.equal(JSON.parse(log.lastCall.args[0]).resource.format, 'tag');
            assert.equal(await runCLI(['entity', ...path, '10', file + '.missing']), 1);
            assert.equal(JSON.parse(err.lastCall.args[0]).diagnostic.code, 'E_IO');
            assert.equal(await runCLI(['entity', ...path, '0']), 0);
            assert.equal(JSON.parse(log.lastCall.args[0]), null);
            await StarMadeDB.withDatabase({ ...world.config, connection: { readOnly: false } }, async db => {
                await db.queries.executeParameterizedQuery('UPDATE FLEETS SET COMMAND = ? WHERE ID = ?', [invalid, id]);
            });
            assert.equal(await runCLI(['binary', ...path, field, id]), 1);
            const result = JSON.parse(err.lastCall.args[0]);
            assert.equal(result.diagnostic.field, field);
            assert.equal(result.revision, documentRevision(invalid));
            assert.ok(!('hex' in result));
        } finally { log.restore(); err.restore(); }
    });
});
