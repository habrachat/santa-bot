import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import creatures from '../data/creatures.ts';
import { UserProfile } from '../models/UserProfile.ts';

const SCHEMA_VERSION = 1;

function checkFields(value: object, allowed: string[], path: string) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`Unknown field: ${path}.${key}`);
  }
}

function expireChallenges(profile: UserProfile, now: number) {
  for (const [player, deadline] of profile.challenges) {
    if (deadline && deadline <= now) profile.challenges.delete(player);
  }
}

export default class GameStore {
  private db: DatabaseSync;
  profiles: Record<string, UserProfile> = Object.create(null);

  constructor() {
    const path = './data/game.sqlite';
    const importProfiles = process.argv.includes('--import-profiles');
    const newGame = process.argv.includes('--new-game');
    if (importProfiles && newGame) throw new Error('Choose either --import-profiles or --new-game');
    if (!importProfiles && !newGame && !existsSync(path))
      throw new Error('Missing data/game.sqlite. Restore the database or initialize with --import-profiles or --new-game');

    this.db = new DatabaseSync(path);
    try {
      // Only one bot may own the in-memory game state.
      this.db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE');
      const version = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
      if (version === 0) {
        if (this.db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
          throw new Error('Unrecognized game database');
        if (!importProfiles && !newGame)
          throw new Error('Empty game database. Restore it or use --import-profiles or --new-game');
        this.db.exec(`
          CREATE TABLE profiles (name TEXT PRIMARY KEY, data TEXT NOT NULL);
          CREATE TABLE events (kind TEXT PRIMARY KEY, value ANY NOT NULL, expiresAt INTEGER NOT NULL) STRICT;
          PRAGMA user_version = ${SCHEMA_VERSION};
        `);
        if (importProfiles) this.importProfiles();
      } else if (version === SCHEMA_VERSION) {
        if (importProfiles || newGame) throw new Error('Game database already initialized. Run npm start');
        const now = Date.now();
        this.db.prepare('DELETE FROM events WHERE expiresAt > 0 AND expiresAt <= ?').run(now);
        const rows = this.db.prepare('SELECT name, data FROM profiles').all() as { name: string, data: string }[];
        for (const { name, data } of rows) {
          const profile = UserProfile.fromJSON(JSON.parse(data));
          this.profiles[name] = profile;
          expireChallenges(profile, now);
        }
      } else {
        throw new Error(`Unsupported database version: ${version}`);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private importProfiles() {
    const source = readFileSync('./data/profiles.json', 'utf8');
    const profiles = JSON.parse(source);
    if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles))
      throw new Error('Invalid profiles.json');
    // JSON.parse silently keeps the last value for duplicate keys.
    const duplicate = this.db.prepare(
      'SELECT fullkey FROM json_tree(?) GROUP BY parent, key HAVING count(*) > 1 LIMIT 1'
    ).get(source) as { fullkey: string } | undefined;
    if (duplicate) throw new Error('Duplicate key in profiles.json: ' + duplicate.fullkey);

    const insert = this.db.prepare('INSERT INTO profiles VALUES (?, ?)');
    for (const name of Object.keys(profiles)) {
      try {
        if (!name.trim() || profiles[name]?.version !== 2)
          throw new Error('Expected a named version 2 profile');
        const data = profiles[name];
        checkFields(data, ['version', 'coins', 'items', 'creatures', 'activeCreatureIndex'], name);
        const migrated = [];
        for (const [i, creature] of data.creatures.entries()) {
          const path = `${name}.creatures[${i}]`;
          checkFields(creature, ['name', 'stage', 'energy', 'modifiers'], path);
          if (creature.modifiers !== undefined)
            checkFields(creature.modifiers, ['attack', 'defense', 'speed'], path + '.modifiers');
          const base = creatures.find(c => c.name === creature.name);
          if (!base) throw new Error('Unknown creature: ' + creature.name);
          migrated.push({
            id: base.id,
            stage: creature.stage,
            energy: creature.energy,
            lastRefill: Date.now(),
            modifiers: creature.modifiers ?? { attack: 0, defense: 0, speed: 0 }
          });
        }
        const profile = UserProfile.fromJSON({
          ...data, version: 3, creatures: migrated, activeCreatureIndex: data.activeCreatureIndex ?? 0, challenges: []
        });
        insert.run(name, JSON.stringify(profile));
        this.profiles[name] = profile;
      } catch (cause) {
        throw new Error(`Cannot import profile ${name}`, { cause });
      }
    }
  }

  events() {
    return this.db.prepare('SELECT kind, value, expiresAt FROM events').all() as { kind: string, value: string | number, expiresAt: number }[];
  }

  // Zero means pending.
  saveEvent(kind: 'catch' | 'collect', value: string | number) {
    this.db.prepare('INSERT OR REPLACE INTO events VALUES (?, ?, 0)').run(kind, value);
  }

  activateEvent(kind: 'catch' | 'collect', expiresAt: number) {
    this.db.prepare('UPDATE events SET expiresAt = ? WHERE kind = ?').run(expiresAt, kind);
  }

  save(names: string[], claimed?: 'catch' | 'collect') {
    try {
      this.db.exec('BEGIN');
      const put = this.db.prepare('INSERT OR REPLACE INTO profiles VALUES (?, ?)');
      const now = Date.now();
      for (const name of names) {
        const profile = this.profiles[name];
        expireChallenges(profile, now);
        put.run(name, JSON.stringify(profile));
      }
      if (claimed) this.db.prepare('DELETE FROM events WHERE kind = ?').run(claimed);
      this.db.exec('COMMIT');
    } catch (error) {
      // SQLite may have already rolled back the transaction on a write error.
      if (!('isTransaction' in this.db) || this.db.isTransaction) this.db.exec('ROLLBACK');
      const get = this.db.prepare('SELECT data FROM profiles WHERE name = ?');
      for (const name of names) {
        const row = get.get(name) as { data: string } | undefined;
        if (row) this.profiles[name] = UserProfile.fromJSON(JSON.parse(row.data));
        else delete this.profiles[name];
      }
      throw error;
    }
  }

  close() {
    this.db.close();
  }
}
