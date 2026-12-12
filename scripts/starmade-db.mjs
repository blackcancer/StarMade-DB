#!/usr/bin/env node
import { doctor } from '../dist/sdk/Doctor.js';

const args = process.argv.slice(2);
let status;
if (args[0] === 'doctor' && args.length === 3 && args.slice(1).every(arg => arg && !arg.startsWith('--'))) {
    const checks = await doctor(args[1], args[2]);
    console.log(JSON.stringify(checks, null, 2));
    status = checks.some(check => check.required && !check.ok) ? 1 : 0;
} else {
    try {
        const { runCLI } = await import('../dist/sdk/cli.js');
        status = await runCLI(args);
    } catch (error) {
        console.error('SDK unavailable. Run starmade-db doctor <directory> <world> for diagnostics.');
        status = 1;
    }
}
process.stdout.write('', () => { process.stderr.write('', () => process.exit(status)); });
