import { spawn, ChildProcess } from 'child_process';
import { EventEmitter, once } from 'events';
import { stripVTControlCharacters } from 'node:util';
import readline from 'readline';

interface SSHChatBotConfig {
  privateKeyPath: string;
  username: string;
  host: string;
  port?: number;
  rtl?: number;
}

class SSHChatBot extends EventEmitter {
  private config: SSHChatBotConfig;
  private sshProcess: ChildProcess | null = null;
  private stopped = false;
  private hadSession = false;
  private state: 'nick' | 'theme' | 'occupied' | 'ready' | 'confirming' = 'nick';
  private timer?: NodeJS.Timeout;
  private asyncEvents: Record<string, EventEmitter> = {};
  private currentInfoBlock: string = '';
  private messageQueue: { text: string, sent?: () => void, query?: boolean }[] = [];
  private nextSend = 0;
  private operator = false;
  private sentAt: number[] = [];

  constructor(config: SSHChatBotConfig) {
    super();
    this.config = config;
  }

  get ready() {
    return this.state === 'ready' || this.state === 'confirming';
  }

  get busy() {
    return this.messageQueue.length >= 24;
  }

  connect(): void {
    if (this.stopped || this.sshProcess) return;
    clearTimeout(this.timer);
    const sshArgs = [
      '-T', '-o', 'SetEnv=TERM=bot', '-o', 'IdentitiesOnly=yes',
      '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=15', '-o', 'ConnectTimeout=10',
      '-i', this.config.privateKeyPath,
      '-p', (this.config.port || 22).toString(),
      `${this.config.username}@${this.config.host}`
    ];

    const ssh = spawn('ssh', sshArgs, { stdio: 'pipe' });
    this.sshProcess = ssh;
    let fatal = false;
    let stderr = '';
    ssh.stderr.on('data', chunk => {
      process.stderr.write(chunk);
      stderr = (stderr + chunk).slice(-4096);
      if (/Identity file .* not accessible|Permission denied|Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|No such identity/i.test(stderr))
        fatal = true;
    });

    ssh.on('error', (err) => {
      console.error('Failed to start SSH process:', err);
      fatal = true;
    });
    ssh.stdin.on('error', error => {
      console.error('SSH write failed:', error);
      ssh.kill();
    });
    ssh.on('close', () => {
      const delay = this.state === 'occupied' ? 30000 : 5000;
      clearTimeout(this.timer);
      this.sshProcess = null;
      this.cancelQueries();
      this.state = 'nick';
      this.operator = false;
      if (this.stopped) return;
      if (fatal) return this.emit('fatal');
      console.warn('SSH disconnected. Retrying in', delay / 1000, 'seconds.');
      this.timer = setTimeout(() => this.connect(), delay);
    });

    this.initStream(ssh);
    this.timer = setTimeout(() => ssh.kill(), 15000);
    // ssh-chat silently assigns GuestN if the requested name is taken.
    ssh.stdin.write('/nick ' + this.config.username + '\r\n');
  }

  close() {
    this.stopped = true;
    this.cancelQueries();
    this.state = 'nick';
    clearTimeout(this.timer);
    this.sshProcess?.kill();
  }

  send(data: string, sent?: () => void): void {
    if (!data || this.stopped) return;
    // Split on code point boundaries and confirm only the last part.
    let part = '';
    let bytes = 0;
    for (const char of data.replace(/[\r\n]/g, ' ')) {
      const size = Buffer.byteLength(char);
      if (bytes + size > 1024) {
        this.messageQueue.push({ text: part });
        part = '… ';
        bytes = Buffer.byteLength(part);
      }
      part += char;
      bytes += size;
    }
    this.messageQueue.push({ text: part, sent });
    this.processMessageQueue();
  }

  reportBusy() {
    const text = 'Много запросов, повторите команду чуть позже.';
    if (!this.messageQueue.some(line => line.text === text)) this.send(text);
  }

  processMessageQueue() {
    const ssh = this.sshProcess;
    if (this.state !== 'ready' || !ssh?.stdin || ssh.killed) return;
    clearTimeout(this.timer);
    while (this.messageQueue.length) {
      const { text, sent } = this.messageQueue[0];
      const now = Date.now();
      if (this.nextSend > now) {
        this.timer = setTimeout(() => this.processMessageQueue(), this.nextSend - now);
        return;
      }
      // ssh-chat allows three lines per three seconds for non-operators.
      if (!this.operator) {
        this.sentAt = this.sentAt.filter(time => now - time < 3100);
        if (this.sentAt.length + (sent ? 2 : 1) > 3) {
          this.timer = setTimeout(() => this.processMessageQueue(), this.sentAt[0] + 3100 - now);
          return;
        }
        this.sentAt.push(now);
        if (sent) this.sentAt.push(now);
      }
      this.nextSend = now + (this.config.rtl ?? 0);
      if (sent) {
        // Bot mode has no public echo. Wait for the next command's response
        // so a rejection of the announcement is processed before activation.
        this.state = 'confirming';
        this.timer = setTimeout(() => ssh.kill(), 15000);
        ssh.stdin.write(text + '\r\n/theme mono\r\n');
        return;
      }
      this.messageQueue.shift();
      ssh.stdin.write(text + '\r\n');
    }
  }

  private async runAsyncEvent<T>(key: string): Promise<T> {
    if (!this.ready) throw new Error('SSH is not connected');
    if (!this.asyncEvents[key]) {
      const ev = new EventEmitter();
      this.asyncEvents[key] = ev;
      this.messageQueue.push({ text: key, query: true, sent: () => {
        this.onInfoBlock(key, this.currentInfoBlock);
        this.currentInfoBlock = '';
      } });
    }
    const result = once(this.asyncEvents[key], 'data');
    this.processMessageQueue();
    const [data] = await result;
    return data;
  }

  private cancelQueries() {
    this.currentInfoBlock = '';
    this.messageQueue = this.messageQueue.filter(message => !message.query);
    for (const ev of Object.values(this.asyncEvents)) ev.emit('error', new Error('SSH disconnected'));
    this.asyncEvents = {};
  }

  async whois(username: string): Promise<{[key: string]: string}> {
    if (!username || /\s/.test(username) || Buffer.byteLength('/whois ' + username) > 1024)
      throw new Error('Invalid SSH username');
    return this.runAsyncEvent<{[key: string]: string}>(`/whois ${username}`);
  }

  async names(): Promise<string[]> {
    return this.runAsyncEvent<string[]>('/names');
  }

  private onInfoBlock(key: string, info: string): void {
    const ev = this.asyncEvents[key];
    delete this.asyncEvents[key];
    if (key === '/names' && /^\d+ connected: /.test(info)) {
      ev.emit('data', info.split(': ', 2)[1].split(', '));
    } else if (key.startsWith('/whois ') && info.startsWith('name: ')) {
      const data: Record<string, string> = {};
      info.split('\n').forEach((line) => {
        const separator = line.indexOf(': ');
        if (separator > 0) data[line.slice(0, separator)] = line.slice(separator + 2);
      });
      ev.emit('data', data);
    } else {
      ev.emit('error', new Error(info || 'Missing SSH response'));
    }
  }

  private initStream(ssh: ChildProcess): void {
    const rl = readline.createInterface({ input: ssh.stdout! });

    rl.on('line', (line: string) => {
      if (this.stopped || ssh.killed || ssh !== this.sshProcess) return;
      if (line.includes('\x1b[K')) {
        line = line.substring(line.lastIndexOf('\x1b[K') + 3);
      }
      line = stripVTControlCharacters(line).replaceAll('\x07', '').trimEnd();

      if (line.startsWith('-> ') || line.startsWith(' > ')) return this.onStatus(line);
      if (!this.ready || line.startsWith('** ')) return;
      if (line.startsWith('[' + this.config.username + '] ')) {
        return;
      }

      if (line.startsWith(' * ')) {
        this.emit('event', line.slice(3));
      } else if (line.startsWith('[PM ')) {
        const match = line.match(/^\[PM from (.+?)\] (.+)/);
        if (match) {
          const [, username, message] = match;
          this.emit('pm', username, message.trim());
        }
      } else if (line.includes(': ')) {
        const separator = line.indexOf(': ');
        const username = line.slice(0, separator).trim();
        if (username) this.emit('message', username, line.slice(separator + 2).trim());
      }
    });
  }

  private onStatus(line: string) {
    if (this.state === 'occupied') return;
    if (this.state === 'nick') {
      if (line === '-> Err: key already exists') {
        console.error('SSH nickname already taken:', this.config.username);
        this.state = 'occupied';
        if (this.hadSession) this.sshProcess?.kill();
        else this.emit('fatal');
      } else if (line === '-> Err: new name is the same as the original') {
        this.state = 'theme';
        this.sshProcess?.stdin?.write('/whois ' + this.config.username + '\r\n/theme mono\r\n');
      }
      return;
    }
    if (this.state === 'confirming' && this.messageQueue[0]?.query) {
      if (line.startsWith('-> name: ') || /^-> \d+ connected: /.test(line) || line.startsWith('-> Err: '))
        this.currentInfoBlock = line.substring(3);
      else if (line.startsWith(' > ') && this.currentInfoBlock)
        this.currentInfoBlock += '\n' + line.substring(3);
    }
    if (line.startsWith('-> Message rejected:')) {
      console.error(line);
      if (this.state === 'confirming') {
        // A late reply must not confirm a rejected announcement.
        this.sshProcess?.kill();
        return;
      }
    }
    if (this.state === 'theme') {
      if (line === ' > room/op: true') this.operator = true;
      if (line !== '-> Set theme: mono') return;
      clearTimeout(this.timer);
      this.state = 'ready';
      this.hadSession = true;
      this.sentAt = Array(3).fill(Date.now()); // /nick, /whois, /theme
      this.emit('ready');
    } else if (this.state === 'confirming' && line === '-> Set theme: mono') {
      clearTimeout(this.timer);
      this.state = 'ready';
      this.messageQueue.shift()?.sent?.();
    } else if (line.startsWith('-> Made op by ')) {
      this.operator = true;
    } else if (line.startsWith('-> Removed op by ') || line.startsWith('-> Message rejected: Rate limiting')) {
      this.operator = false;
      this.sentAt = Array(3).fill(Date.now());
    } else return;
    this.processMessageQueue();
  }
}

export default SSHChatBot;
