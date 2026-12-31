import SSHChatBot from './lib/SSHChatBot.ts';
import { config, GAME_CONFIG } from './config.ts';
import GameManager from './services/GameManager.ts';

class GameBot {
  bot: SSHChatBot;
  gameManager: GameManager;

  constructor() {
    this.bot = new SSHChatBot(config);
    this.gameManager = new GameManager(this.bot);
    this.setupEventHandlers();
    this.startEventLoop();
  }

  setupEventHandlers() {
    this.bot.once('ready', () => this.gameManager.resume());
    this.bot.on('message', (nickname, message) => {
      console.log(`Message from ${nickname}: ${message}`);
      this.gameManager.handleMessage(nickname, message);
    });

    this.bot.on('event', (event) => {
      console.log(`Event: ${event}`);
    });

    this.bot.on('fatal', () => this.handleShutdown(1));
    process.on('SIGTERM', () => this.handleShutdown(0, 'SIGTERM'));
    process.on('SIGINT', () => this.handleShutdown(0, 'SIGINT'));
  }

  handleShutdown(code: number, signal?: string) {
    if (signal) console.log(`${signal} signal received.`);
    this.bot.close();
    this.gameManager.store.close();
    process.exit(code);
  }

  startEventLoop() {
    setInterval(() => {
      if (!this.bot.ready) return;
      this.gameManager.spawnRandomEvent();
      this.gameManager.updateActivity();
    }, GAME_CONFIG.EVENT_INTERVAL);
  }

  start() {
    this.bot.connect();
  }
}

const gameBot = new GameBot();
gameBot.start();
