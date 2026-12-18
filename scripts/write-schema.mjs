// Writes the JSON schema of the profile for editors from the one the package uses. Run after a build.
import { writeFileSync } from 'node:fs';
import { PROFILE_SCHEMA } from '../dist/index.js';

const file = new URL('../schema/pressdraft.config.schema.json', import.meta.url);
writeFileSync(file, `${JSON.stringify(PROFILE_SCHEMA, null, 2)}\n`);
