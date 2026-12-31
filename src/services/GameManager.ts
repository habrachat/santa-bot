import GameStore from './GameStore.ts';
import { getRandomItem, formatCreatureDisplay, formatInventory } from '../utils/helpers.ts';
import { Creature } from '../models/Creature.ts';
import { Item, UserProfile } from '../models/UserProfile.ts';
import { I18nManager } from './I18nManager.ts';
import { config, GAME_CONFIG } from '../config.ts';
import items from '../data/items.ts';
import SSHChatBot from '../lib/SSHChatBot.ts';
import creatures from '../data/creatures.ts';
import { CreatureBase } from '../models/CreatureBase.ts';

const EVENT_LIFETIME = 120_000;
const CHALLENGE_LIFETIME = 60_000;

export default class GameManager {
  bot: SSHChatBot;
  i18n = new I18nManager(GAME_CONFIG.LOCALE);
  store = new GameStore();
  userProfiles = this.store.profiles;
  activity = 0;
  spawnActivity = 0;
  activeCatchEvent: { creature: CreatureBase, expiresAt: number } | null;
  activeCollectEvent: { collectable: Item | { coins: number }, expiresAt: number } | null;

  commands: { [key: string]: (nickname: string, ...attrs: string[]) => void } = {
    catch: this.handleCatchEvent,
    collect: this.handleCollectEvent,
    profile: this.showProfile,
    choose: this.chooseCreature,
    santa: this.showHelp,
    battle: this.handleBattleRequest,
    accept: this.handleBattleAccept,
    decline: this.handleBattleDecline,
    use: this.useItem
  };

  constructor(bot: SSHChatBot) {
    this.bot = bot;
    this.activeCatchEvent = null;
    this.activeCollectEvent = null;
    for (const { kind, value, expiresAt } of this.store.events()) {
      if (!Number.isSafeInteger(expiresAt) || expiresAt < 0)
        throw new Error('Invalid event deadline');
      if (kind === 'catch') {
        const creature = creatures.find(c => c.id === value);
        if (!creature) throw new Error('Unknown catch event');
        this.activeCatchEvent = { creature, expiresAt };
      } else if (kind === 'collect') {
        const collectable = typeof value === 'number' && value > 0 ? { coins: value } : items.find(i => i.name === value);
        if (!collectable) throw new Error('Unknown collect event');
        this.activeCollectEvent = { collectable, expiresAt };
      } else throw new Error('Unknown event type');
    }
  }

  resume() {
    this.announce('catch');
    this.announce('collect');
    for (const [opponent, profile] of Object.entries(this.userProfiles))
      for (const [challenger, expiresAt] of profile.challenges)
        if (expiresAt === 0) this.announceChallenge(challenger, opponent);
  }

  getOrCreateProfile(nickname: string) {
    if (!this.userProfiles[nickname]) {
      this.userProfiles[nickname] = new UserProfile();
    }
    return this.userProfiles[nickname];
  }

  handleMessage(nickname: string, message: string) {
    this.activity++;
    
    if (message.startsWith(GAME_CONFIG.COMMAND_PREFIX)) {
      const [command, argument = ''] = message.slice(GAME_CONFIG.COMMAND_PREFIX.length).trim().split(/\s+(.+)/);
      if (Object.hasOwn(this.commands, command)) {
        console.log(`Resolving command "${command}" for ${nickname}`);
        if (this.bot.busy && command !== 'catch' && command !== 'collect') return this.bot.reportBusy();
        this.commands[command].call(this, nickname, argument);
        return;
      }
    }
  }

  updateActivity() {
    this.activity = Math.max(0, this.activity - 1);
    if (this.activity < GAME_CONFIG.MIN_ACTIVITY_THRESHOLD)
      return;

    if (Math.random() < GAME_CONFIG.ACTIVITY_DECAY_CHANCE) {
      this.activity = Math.round(this.activity / GAME_CONFIG.ACTIVITY_DECAY_FACTOR);
    }
  }

  private expireEvents() {
    const now = Date.now();
    if (this.activeCatchEvent?.expiresAt && this.activeCatchEvent.expiresAt <= now) this.activeCatchEvent = null;
    if (this.activeCollectEvent?.expiresAt && this.activeCollectEvent.expiresAt <= now) this.activeCollectEvent = null;
  }

  spawnRandomEvent() {
    this.expireEvents();
    if (this.bot.busy || this.activity < GAME_CONFIG.MIN_ACTIVITY_THRESHOLD)
      return;

    if (Math.random() < Math.min(0.9, this.spawnActivity * 0.1)) {
      this.spawnActivity--;
      return;
    }
    if (Math.random() < GAME_CONFIG.CATCH_EVENT_WEIGHT) {
      if (this.activeCatchEvent) return;
      this.announceCatchEvent();
    } else {
      if (this.activeCollectEvent) return;
      this.announceCollectEvent();
    }
    this.spawnActivity++;
  }

  announceCatchEvent() {
    const creature = getRandomItem(creatures);
    this.store.saveEvent('catch', creature.id);
    this.activeCatchEvent = { creature, expiresAt: 0 };
    this.announce('catch');
  }

  announceCollectEvent() {
    const coins = Math.floor(Math.random() * (GAME_CONFIG.MAX_COINS_DROP - GAME_CONFIG.MIN_COINS_DROP + 1)) + GAME_CONFIG.MIN_COINS_DROP;
    const collectable = Math.random() < 0.5 ? getRandomItem(items) : { coins };
    this.store.saveEvent('collect', 'coins' in collectable ? coins : collectable.name);
    this.activeCollectEvent = { collectable, expiresAt: 0 };
    this.announce('collect');
  }

  private announce(kind: 'catch' | 'collect') {
    const event = kind === 'catch' ? this.activeCatchEvent : this.activeCollectEvent;
    if (event?.expiresAt !== 0) return;
    const text = 'creature' in event
      ? this.i18n.t('events.wild_creature_appears', { name: event.creature.name })
      : this.i18n.t('events.item_appears');
    this.bot.send(text, () => {
      const deadline = Date.now() + EVENT_LIFETIME;
      this.store.activateEvent(kind, deadline);
      event.expiresAt = deadline;
    });
  }

  handleCatchEvent(nickname: string) {
    this.expireEvents();
    if (this.activeCatchEvent && this.activeCatchEvent.expiresAt !== 0) {
      const profile = this.getOrCreateProfile(nickname);

      const { creature } = this.activeCatchEvent;
      profile.addCreature(new Creature(creature));
      this.store.save([nickname], 'catch');
      this.activeCatchEvent = null;

      this.bot.send(this.i18n.t('events.catch_success', {
        player: nickname,
        creature: creature.name
      }));
    }
  }

  handleCollectEvent(nickname: string) {
    this.expireEvents();
    if (this.activeCollectEvent && this.activeCollectEvent.expiresAt !== 0) {
      const profile = this.getOrCreateProfile(nickname);
      const collectable = this.activeCollectEvent.collectable;

      let message;
      if ('coins' in collectable) {
        profile.addCoins(collectable.coins);
        message = this.i18n.t('events.collect_coins', {
          player: nickname,
          amount: collectable.coins
        });
      } else {
        profile.addItem(collectable.name);
        message = this.i18n.t('events.collect_item', {
          player: nickname,
          item: collectable.name
        });
      }

      this.store.save([nickname], 'collect');
      this.activeCollectEvent = null;
      this.bot.send(message);
    }
  }

  useItem(nickname: string, itemName: string) {
    if (!itemName || !itemName.length) {
      this.bot.send(this.i18n.t('items.usage'));
      return;
    }

    const profile = this.userProfiles[nickname];
    const item = items.find(i => i.name.toLowerCase() === itemName.trim().replace(/\s+/g, ' ').toLowerCase());

    if (!item || !profile?.hasItem(item.name)) {
      this.bot.send(this.i18n.t('items.no_item', {
        player: nickname,
        item: item?.name || itemName
      }));
      return;
    }

    const creature = profile.getActiveCreature();
    if (!creature) {
      this.bot.send(this.i18n.t('items.no_creatures', {
        player: nickname
      }));
      return;
    }

    creature.refillEnergy();
    const messages: string[] = [];
    if (item.effect(creature, text => messages.push(text))) {
      profile.removeItem(item.name);
      this.store.save([nickname]);
      for (const text of messages) this.bot.send(text);
      this.bot.send(this.i18n.t('items.use_success', {
        player: nickname,
        item: item.name,
        creature: creature.name
      }));
    } else {
      this.bot.send(this.i18n.t('items.use_fail', {
        item: itemName
      }));
    }
  }

  handleBattleRequest(challenger: string, opponent: string) {
    if (!opponent) {
      this.bot.send(this.i18n.t('battles.usage'));
      return;
    }
    if (opponent === config.username || opponent === challenger) {
      this.bot.send(this.i18n.t('battles.invalid_opponent'));
      return;
    }
    const challengerProfile = this.userProfiles[challenger];
    const opponentProfile = this.userProfiles[opponent];

    if (!challengerProfile?.getActiveCreature() || !opponentProfile?.getActiveCreature()) {
      this.bot.send(this.i18n.t('battles.no_creatures', {
        player: challenger
      }));
      return;
    }

    const deadline = opponentProfile.challenges.get(challenger);
    if (deadline !== undefined && (!deadline || deadline > Date.now())) {
      this.bot.send(this.i18n.t('battles.pending', { opponent }));
      return;
    }
    opponentProfile.challenges.set(challenger, 0);
    this.store.save([opponent]);
    this.announceChallenge(challenger, opponent);
  }

  private announceChallenge(challenger: string, opponent: string) {
    this.bot.send(this.i18n.t('battles.challenge', {
      challenger,
      opponent
    }), () => {
      this.userProfiles[opponent].challenges.set(challenger, Date.now() + CHALLENGE_LIFETIME);
      this.store.save([opponent]);
    });
  }

  private selectChallenge(nickname: string, input: string) {
    const challenges = this.userProfiles[nickname]?.challenges;
    const names: string[] = [];
    for (const [name, deadline] of challenges ?? []) {
      if (deadline > Date.now()) names.push(name);
      else if (deadline) challenges?.delete(name);
    }
    if (!names.length) {
      this.bot.send(this.i18n.t('battles.no_battles', { player: nickname }));
      return;
    }
    if (names.includes(input)) return input;
    this.bot.send(this.i18n.t('battles.choose', { names: names.join(', ') }));
  }

  handleBattleAccept(nickname: string, input: string) {
    const challenger = this.selectChallenge(nickname, input);
    if (!challenger) return;
    const opponentProfile = this.userProfiles[nickname];
    const challengerProfile = this.userProfiles[challenger];

    const challengerCreature = challengerProfile?.getActiveCreature();
    const opponentCreature = opponentProfile.getActiveCreature();

    if (!challengerCreature || !opponentCreature) {
      this.bot.send(this.i18n.t('battles.no_creatures', {
        player: nickname
      }));
      return;
    }

    challengerCreature.refillEnergy();
    opponentCreature.refillEnergy();

    if (challengerCreature.energy <= 0 || opponentCreature.energy <= 0) {
      this.bot.send(this.i18n.t('battles.no_energy', {
        player: nickname
      }));
      return;
    }

    const challengerScore = challengerCreature.calculateBattleScore(opponentCreature);
    const opponentScore = opponentCreature.calculateBattleScore(challengerCreature);

    const won = challengerScore === opponentScore ? Math.random() < 0.5 : challengerScore > opponentScore;
    const winner = won ? challenger : nickname;
    const loser = won ? nickname : challenger;
    const winnerProfile = this.getOrCreateProfile(winner);
    const loserProfile = this.getOrCreateProfile(loser);

    challengerCreature.energy--;
    opponentCreature.energy--;
    opponentProfile.challenges.delete(challenger);
    const reward = this.handlePostBattleRewards(winner, loser, winnerProfile, loserProfile);
    this.store.save([winner, loser]);

    this.bot.send(this.i18n.t('battles.victory', {
      winner,
      winnerCreature: winnerProfile.getActiveCreature().name,
      loser,
      loserCreature: loserProfile.getActiveCreature().name
    }));
    if (reward) this.bot.send(reward);
  }

  handleBattleDecline(nickname: string, input: string) {
    const challenger = this.selectChallenge(nickname, input);
    if (!challenger) return;
    this.userProfiles[nickname].challenges.delete(challenger);
    this.store.save([nickname]);
    this.bot.send(this.i18n.t('battles.declined', { player: nickname, challenger }));
  }

  handlePostBattleRewards(winner: string, loser: string, winnerProfile: UserProfile, loserProfile: UserProfile) {
    const stolenItem = Object.keys(loserProfile.items)[0];
    if (stolenItem) {
      loserProfile.removeItem(stolenItem);
      winnerProfile.addItem(stolenItem);
      return this.i18n.t('battles.item_stolen', {
        winner,
        item: stolenItem,
        loser
      });
    }

    else if (loserProfile.coins > 0) {
      const amount = Math.min(
        loserProfile.coins,
        1 + Math.floor(Math.random() * GAME_CONFIG.MAX_COINS_DROP)
      );
      loserProfile.removeCoins(amount);
      winnerProfile.addCoins(amount);
      return this.i18n.t('battles.coins_stolen', {
        winner,
        amount,
        loser
      });
    }
  }

  showProfile(nickname: string) {
    const profile = this.userProfiles[nickname] ?? new UserProfile();
    profile.creatures.forEach(c => c.refillEnergy());

    const text = [
      this.i18n.t('profile.header', { player: nickname }),
      this.i18n.t('profile.creatures', {
        creatures: profile.creatures.map((c, i) => (i + 1) + '. ' + formatCreatureDisplay(c, profile.creatures.length > 1 && profile.activeCreatureIndex === i)).join(', ')
      }),
      this.i18n.t('profile.inventory', {
        inventory: formatInventory(profile)
      })
    ].join(' ');

    // ssh-chat rejects lines over 1024 bytes. Keep each entry intact.
    let line = '';
    for (const entry of text.split(', ')) {
      if (Buffer.byteLength(line + ', ' + entry) > 1024) {
        if (line) this.bot.send(line);
        line = '';
      }
      line = line ? line + ', ' + entry : entry;
    }
    this.bot.send(line);
  }

  chooseCreature(nickname: string, index: string) {
    const i = /^\d+$/.test(index) ? Number(index) : 0;
    const profile = this.userProfiles[nickname];
    if (!i || !profile?.creatures[i - 1]) {
      this.bot.send(this.i18n.t('profile.creature_not_found'));
      return;
    }
    const creature = profile.creatures[i - 1];
    profile.activeCreatureIndex = i - 1;
    this.store.save([nickname]);
    this.bot.send(this.i18n.t('profile.creature_selected', { creature: creature.name }));
  }

  showHelp() {
    this.bot.send(this.i18n.t('help.available_commands'));
  }
}