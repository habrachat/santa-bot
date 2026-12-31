import fs from 'fs';

interface Config {
  ssh: {
    host: string,
    port: number,
    username: string,
    privateKeyPath: string,
    rtl?: number,
  },
  game: {
    LOCALE: string,
    COMMAND_PREFIX: string,
    EVENT_INTERVAL: number,
    CATCH_EVENT_WEIGHT: number,
    MIN_COINS_DROP: number,
    MAX_COINS_DROP: number,
    MIN_ACTIVITY_THRESHOLD: number,
    ACTIVITY_DECAY_CHANCE: number,
    ACTIVITY_DECAY_FACTOR: number,
    MAX_ENERGY_PER_STAGE: number,
    ENERGY_REFILL_INTERVAL: number
  }
}

const combined = JSON.parse(fs.readFileSync('./data/config.json', 'utf-8')) as Config;

function invalid(field: string, expected: string): never {
  throw new Error(`Invalid ${field} in data/config.json: expected ${expected}`);
}

for (const section of ['ssh', 'game'] as const) {
  const value = combined?.[section];
  if (!value || typeof value !== 'object' || Array.isArray(value))
    invalid(section, 'an object');
}

export const config = combined.ssh;

export const GAME_CONFIG = combined.game;

for (const key of ['host', 'privateKeyPath'] as const) {
  if (typeof config[key] !== 'string' || !config[key].trim())
    invalid(`ssh.${key}`, 'a non-empty string');
}
if (typeof config.username !== 'string' || !/^[\w.+][\w.+-]{0,15}$/.test(config.username))
  invalid('ssh.username', '1-16 ASCII letters, digits or _.+- with no leading hyphen');
if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)
  invalid('ssh.port', 'an integer from 1 to 65535');
if (config.rtl !== undefined && (!Number.isSafeInteger(config.rtl) || config.rtl < 0))
  invalid('ssh.rtl', 'a non-negative integer');

const game = GAME_CONFIG;
for (const key of ['COMMAND_PREFIX', 'LOCALE'] as const) {
  if (typeof game[key] !== 'string' || !game[key].trim())
    invalid(`game.${key}`, 'a non-empty string');
}
for (const key of ['EVENT_INTERVAL', 'ENERGY_REFILL_INTERVAL', 'MAX_ENERGY_PER_STAGE',
  'MIN_COINS_DROP', 'MAX_COINS_DROP', 'ACTIVITY_DECAY_FACTOR'] as const) {
  if (!Number.isSafeInteger(game[key]) || game[key] <= 0)
    invalid(`game.${key}`, 'a positive integer');
}
if (!Number.isSafeInteger(game.MIN_ACTIVITY_THRESHOLD) || game.MIN_ACTIVITY_THRESHOLD < 0)
  invalid('game.MIN_ACTIVITY_THRESHOLD', 'a non-negative integer');
if (game.MIN_COINS_DROP > game.MAX_COINS_DROP)
  invalid('game.MIN_COINS_DROP', 'a value no greater than game.MAX_COINS_DROP');
for (const key of ['CATCH_EVENT_WEIGHT', 'ACTIVITY_DECAY_CHANCE'] as const) {
  if (!Number.isFinite(game[key]) || game[key] < 0 || game[key] > 1)
    invalid(`game.${key}`, 'a number between 0 and 1 inclusive');
}
