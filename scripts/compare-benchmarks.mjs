/** Compare raw samples from the same benchmark harness on a single runner. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workloads = new Map([
    ['startup', undefined],
    ['entity_cached', 100],
    ['entity_uncached', 100],
    ['entity_lookup_190', 7],
    ['reserve_release', 100],
    ['transaction_empty', 30],
    ['full_scan_20k', 9],
    ['stream_first_1k', 9],
    ['concurrent_reads_4', 7],
    ['transaction_write_250', 9],
    ['allocate_100_ids', 5],
    ['reserve_100_ids', 5],
    ['schema_cold', 5],
    ['schema_warm', 50],
    ['schema_report_json', 9],
]);

/** Median of sorted observations, including even-length runs. */
function median(values) {
    return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
}

/** Parse JSON lines, rejecting incomplete samples or duplicate operation names. */
function read(path) {
    const data = new Map();
    for (const line of readFileSync(path, 'utf8').trim().split('\n')) {
        const {operation, count, samplesMs, p50, p95} = JSON.parse(line);
        assert.ok(operation && !data.has(operation), 'Missing or repeated operation');
        assert.ok(Number.isFinite(p50) && p50 > 0, 'Invalid median');
        assert.ok(workloads.has(operation), 'Unknown workload');
        assert.equal(count, workloads.get(operation), 'Unexpected sample count');
        let mad;
        if (operation !== 'startup') {
            assert.ok(count > 0 && samplesMs?.length === count && samplesMs.every(v => Number.isFinite(v) && v >= 0));
            const sorted = [...samplesMs].sort((a, b) => a - b);
            assert.equal(p50, median(sorted), 'Median mismatch');
            assert.equal(p95, sorted[Math.ceil(count * .95) - 1], 'P95 mismatch');
            mad = median(sorted.map(v => Math.abs(v - p50)).sort((a, b) => a - b));
        } else {
            assert.equal(samplesMs, undefined);
            assert.equal(p95, undefined);
        }
        data.set(operation, {p50, p95, count, mad});
    }
    return data;
}

const [base, candidate] = process.argv.slice(2).map(read);
assert.deepEqual([...base.keys()].sort(), [...candidate.keys()].sort(), 'Workload mismatch');
assert.equal(base.size, workloads.size, 'Incomplete benchmark');
console.log('| Operation | Samples | Base p50 / p95 / MAD ms | Candidate p50 / p95 / MAD ms | Median ratio |');
console.log('|---|---:|---:|---:|---:|');
const format = r => [r.p50, r.p95, r.mad].map(v => v?.toFixed(4) ?? '—').join(' / ');
for (const [operation, before] of base) {
    const after = candidate.get(operation);
    assert.equal(before.count, after.count);
    console.log(`| ${operation} | ${before.count ?? 1} | ${format(before)} | ${format(after)} | ${(before.p50 / after.p50).toFixed(2)}× |`);
}
