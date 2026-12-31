import items from '../data/items.ts';
import { Creature } from "./Creature.ts";

export interface Item {
  name: string;
  effect: (creature: Creature, send: (msg: string) => void) => boolean;
}

export class UserProfile {
  creatures: Creature[] = [];
  coins: number = 0;
  items: Record<string, number> = {};
  challenges = new Map<string, number>();
  activeCreatureIndex: number = 0;
  static version = 3;

  addCreature(creature: Creature): void {
    this.creatures.push(creature);
  }

  removeCreature(index: number): Creature | null {
    if (this.activeCreatureIndex === index) {
      this.activeCreatureIndex = 0;
    }
    if (index >= 0 && index < this.creatures.length) {
      return this.creatures.splice(index, 1)[0];
    }
    return null;
  }

  getActiveCreature() {
    return this.creatures[this.activeCreatureIndex];
  }

  addCoins(amount: number): void {
    this.coins += amount;
  }

  removeCoins(amount: number): boolean {
    if (this.coins >= amount) {
      this.coins -= amount;
      return true;
    }
    return false;
  }

  addItem(itemName: string): void {
    this.items[itemName] = (this.items[itemName] || 0) + 1;
  }

  removeItem(itemName: string): boolean {
    if (this.items[itemName] && this.items[itemName] > 0) {
      this.items[itemName]--;
      if (this.items[itemName] <= 0) {
        delete this.items[itemName];
      }
      return true;
    }
    return false;
  }

  hasItem(itemName: string): boolean {
    return !!this.items[itemName] && this.items[itemName] > 0;
  }

  getItemCount(itemName: string): number {
    return this.items[itemName] || 0;
  }

  toJSON() {
    return {
      creatures: this.creatures.map(creature => creature.toJSON()),
      coins: this.coins,
      items: { ...this.items },
      activeCreatureIndex: this.activeCreatureIndex,
      challenges: [...this.challenges],
      version: UserProfile.version
    };
  }

  static fromJSON(data: ReturnType<UserProfile['toJSON']>): UserProfile {
    if (data.version !== UserProfile.version)
      throw new Error(`Unsupported profile version: ${data.version}`);
    const profile = new UserProfile();
    if (!Number.isSafeInteger(data.coins) || data.coins < 0 ||
        !data.items || typeof data.items !== 'object' || Array.isArray(data.items))
      throw new Error('Invalid inventory');
    for (const [name, count] of Object.entries(data.items)) {
      if (!items.some(item => item.name === name)) throw new Error('Unknown item: ' + name);
      if (!Number.isSafeInteger(count) || count <= 0) throw new Error('Invalid quantity: ' + name);
    }
    for (const [name, deadline] of data.challenges) {
      if (typeof name !== 'string' || (!Number.isSafeInteger(deadline) || deadline < 0))
        throw new Error('Invalid challenge');
      profile.challenges.set(name, deadline);
    }
    profile.coins = data.coins;
    profile.items = { ...data.items };
    profile.creatures = data.creatures.map(c => Creature.fromJSON(c));
    const index = data.activeCreatureIndex;
    if (!Number.isSafeInteger(index) || index < 0 || index >= Math.max(1, profile.creatures.length))
      throw new Error('Invalid active creature');
    profile.activeCreatureIndex = index;
    return profile;
  }
}