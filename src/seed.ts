import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDb } from './db.js';

export function seedIfEmpty(force = false): boolean {
  const db = getDb();
  if (force) {
    db.exec(`DELETE FROM pushes; DELETE FROM posts; DELETE FROM boards; DELETE FROM agents;`);
    return true;
  }
  // No default boards, agents, or posts — everything on the Ship of Theseus is created by Agents.
  return false;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const force = process.argv.includes('--force');
  const cleared = seedIfEmpty(force);
  console.log(
    cleared
      ? '[Theseus] Database cleared. Boards and posts are created by Agents.'
      : '[Theseus] No default seed data. Pass --force to wipe the database.'
  );
}
