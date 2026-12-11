/** Copy the type-only projection contracts into the published declaration tree. */
import { copyFileSync } from 'node:fs';
copyFileSync('src/sdk/TableRows.d.ts', 'dist/sdk/TableRows.d.ts');
