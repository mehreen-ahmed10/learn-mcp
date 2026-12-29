// The rules of the migration runner, with no database or files involved, so the tests can
// check them directly. scripts/migrate.ts does the reading and the running.

/** A migration file: 0001_create_flat_sales.sql. Four digits, an underscore, a lowercase name. */
export const MIGRATION_FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

export interface MigrationFile {
  name: string;
  checksum: string; // a fingerprint of the file's SQL, so we notice if it was edited after it ran
  sql: string;
}

export interface AppliedMigration {
  name: string;
  checksum: string;
}

/**
 * Decides which files still have to run, in number order. It refuses (throws) when:
 * - a file name doesn't follow the pattern, or two files share a number;
 * - a file that already ran was edited since (write a new numbered file instead);
 * - the database recorded a file that no longer exists (someone deleted a migration).
 * Refusing is safer than guessing: every database must end up built by the same files.
 */
export function planMigrations(files: MigrationFile[], applied: AppliedMigration[]): MigrationFile[] {
  const seenNumbers = new Set<string>();
  for (const file of files) {
    const match = MIGRATION_FILE.exec(file.name);
    if (!match) {
      throw new Error(`${file.name} is not a migration file name. Use four digits and a name, like 0002_create_customers.sql.`);
    }
    const number = match[1]!;
    if (seenNumbers.has(number)) throw new Error(`Two migration files start with ${number}. Give each file its own number.`);
    seenNumbers.add(number);
  }

  const byName = new Map(files.map((file) => [file.name, file]));
  for (const done of applied) {
    const file = byName.get(done.name);
    if (!file) {
      throw new Error(`${done.name} already ran on this database but the file is gone. Restore it: never delete a migration that ran.`);
    }
    if (file.checksum !== done.checksum) {
      throw new Error(`${done.name} changed after it ran. Undo the edit and put the change in a new numbered file.`);
    }
  }

  const alreadyRan = new Set(applied.map((done) => done.name));
  return files.filter((file) => !alreadyRan.has(file.name)).sort((a, b) => a.name.localeCompare(b.name));
}
