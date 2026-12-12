/** Copy the type-only projection contracts into the published declaration tree. */
import { copyFileSync, mkdirSync } from 'node:fs';
mkdirSync('dist/sdk', { recursive: true });
copyFileSync('src/sdk/TableRows.d.ts', 'dist/sdk/TableRows.d.ts');
