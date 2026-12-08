// Grader entry point for Floodlight Derby.
// Copies the playable game and its screenshots to the output directory and
// writes the make.fun dossier describing them. Node 22+, standard library only.
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError } from './vendor/makefun-game.ts';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

try {
  const dossier = buildDossier(here, {
    text_max_bytes: 163840,
    screenshots: { max: 4, max_bytes: 262144 },
    game_max_files: 993,
    game_max_bytes: 50331648,
    game_path_max_bytes: 1000,
  });
  mkdirSync(outDir, { recursive: true });
  cpSync(join(here, 'game'), join(outDir, 'game'), { recursive: true });
  cpSync(join(here, 'screenshots'), join(outDir, 'screenshots'), { recursive: true });
  writeFileSync(join(outDir, 'dossier.json'), dossier);
  console.log(`Floodlight Derby dossier written to ${join(outDir, 'dossier.json')}`);
} catch (err) {
  if (err instanceof DossierError) {
    console.error(`Dossier error${err.limit ? ` (${err.limit})` : ''}: ${err.message}`);
  } else {
    console.error(`Failed to build dossier: ${err instanceof Error ? err.message : String(err)}`);
  }
  process.exit(1);
}
