import { GAME_CONFIG } from "../config.ts";
import creatures from "../data/creatures.ts";
import { CreatureBase, Stats } from "./CreatureBase.ts";

export class Creature {
  stage: number;
  base: CreatureBase;
  energy: number;
  modifiers: Stats;

  private _lastRefill;

  get currentEvolution() {
    return this.base.evolutions.find(e => e.stage === this.stage) || this.base.evolutions[0];
  }

  get name(): string {
    return this.currentEvolution.name;
  }

  get stats(): Readonly<Stats> {
    const stats = { ...this.currentEvolution.stats };
    stats.attack += this.modifiers.attack;
    stats.defense += this.modifiers.defense;
    stats.speed += this.modifiers.speed;
    return stats;
  }

  constructor(base: CreatureBase, stage?: number) {
    this.stage = stage || 1;
    this.base = Object.freeze(base);
    this.energy = 0;
    this.modifiers = { attack: 0, defense: 0, speed: 0 };
    this._lastRefill = Date.now();
  }
  
  evolve(evolutionName?: string): Creature {
    const next = this.base.evolutions.find(e => evolutionName ? e.name === evolutionName : e.stage === this.stage + 1);
    if (next)
      this.stage = next.stage;
    return this;
  }

  calculateBattleScore(opponent: Creature): number {
    const attackScore = this.stats.attack - opponent.stats.defense;
    const defenseScore = this.stats.defense - opponent.stats.attack;
    const speedScore = this.stats.speed - opponent.stats.speed;

    const randomize = (base: number) => base * (1 + (Math.random() * 0.2 - 0.1));

    const totalScore = randomize(attackScore * 2) + randomize(defenseScore) + randomize(speedScore * 0.5);

    return Math.max(0, totalScore);
  }

  refillEnergy() {
    const diff = Date.now() - this._lastRefill;
    if (diff < GAME_CONFIG.ENERGY_REFILL_INTERVAL)
      return;
    const ticks = Math.floor(diff / GAME_CONFIG.ENERGY_REFILL_INTERVAL);
    this._lastRefill += ticks * GAME_CONFIG.ENERGY_REFILL_INTERVAL;
    const max = GAME_CONFIG.MAX_ENERGY_PER_STAGE * this.stage;
    if (this.energy < max)
      this.energy = Math.min(max, this.energy + ticks);
  }

  toJSON() {
    return {
      stage: this.stage,
      id: this.base.id,
      lastRefill: this._lastRefill,
      energy: this.energy,
      modifiers: this.modifiers
    };
  }

  static fromJSON(data: ReturnType<Creature['toJSON']>): Creature {
    const base = creatures.find(c => c.id === data.id);
    if (!base || !base.evolutions.some(e => e.stage === data.stage))
      throw new Error(`Unknown creature or stage: ${data.id} (${data.stage})`);
    const creature = new Creature(base, data.stage);
    if (!Number.isSafeInteger(data.energy) || data.energy < 0)
      throw new Error('Invalid energy');
    if (!Number.isSafeInteger(data.lastRefill) || data.lastRefill < 0)
      throw new Error('Invalid refill time');
    const { attack, defense, speed } = data.modifiers;
    if (![attack, defense, speed].every(Number.isSafeInteger))
      throw new Error('Invalid creature modifiers');
    creature.energy = data.energy;
    creature._lastRefill = data.lastRefill;
    creature.modifiers = { attack, defense, speed };
    return creature;
  }

  clone(): Creature {
    const creature = new Creature(this.base, this.stage);
    creature.modifiers = { ...this.modifiers };
    return creature;
  }
}