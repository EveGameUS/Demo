// Persistence layer. JSON-file backed for zero-dependency deployment; the interface is small
// so it can be swapped for Postgres/Redis without touching game logic.
import { promises as fs, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes, scrypt as _scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { CharacterData } from '@mb/shared';

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export interface Account { id: string; user: string; salt: string; hash: string; chars: string[]; createdAt: number }
export interface GuildRecord { id: string; name: string; tag: string; leaderId: string; officers: string[]; members: string[]; motd: string; createdAt: number }

interface DB {
  version: number;
  accounts: Record<string, Account>; // by id
  chars: Record<string, CharacterData>; // by id
  guilds: Record<string, GuildRecord>; // by id
}

export const newId = () => randomBytes(8).toString('hex');

export class Store {
  private db: DB = { version: 1, accounts: {}, chars: {}, guilds: {} };
  private dirty = false;
  private saving: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  readonly file: string | null;

  /** @param dir data directory, or null for an in-memory store (tests). */
  constructor(dir: string | null) {
    this.file = dir ? path.join(dir, 'db.json') : null;
    if (this.file && existsSync(this.file)) {
      this.db = JSON.parse(readFileSync(this.file, 'utf8'));
    }
    if (dir) this.timer = setInterval(() => void this.flush(), 5000);
  }

  // ---------- accounts ----------
  findAccountByUser(user: string): Account | undefined {
    const u = user.toLowerCase();
    return Object.values(this.db.accounts).find(a => a.user.toLowerCase() === u);
  }
  async createAccount(user: string, pass: string): Promise<Account> {
    const salt = randomBytes(16);
    const hash = await scrypt(pass, salt, 32);
    const acc: Account = { id: newId(), user, salt: salt.toString('hex'), hash: hash.toString('hex'), chars: [], createdAt: Date.now() };
    this.db.accounts[acc.id] = acc;
    this.touch();
    return acc;
  }
  async verify(acc: Account, pass: string): Promise<boolean> {
    const hash = await scrypt(pass, Buffer.from(acc.salt, 'hex'), 32);
    return timingSafeEqual(hash, Buffer.from(acc.hash, 'hex'));
  }
  account(id: string) { return this.db.accounts[id]; }

  // ---------- characters ----------
  char(id: string): CharacterData | undefined { return this.db.chars[id]; }
  charByName(name: string): CharacterData | undefined {
    const n = name.toLowerCase();
    return Object.values(this.db.chars).find(c => c.name.toLowerCase() === n);
  }
  saveChar(c: CharacterData) { this.db.chars[c.id] = c; this.touch(); }
  deleteChar(id: string) {
    const c = this.db.chars[id];
    if (!c) return;
    delete this.db.chars[id];
    const acc = this.db.accounts[c.accountId];
    if (acc) acc.chars = acc.chars.filter(x => x !== id);
    this.touch();
  }
  allChars(): CharacterData[] { return Object.values(this.db.chars); }

  // ---------- guilds ----------
  guild(id: string): GuildRecord | undefined { return this.db.guilds[id]; }
  guildByName(name: string) { const n = name.toLowerCase(); return Object.values(this.db.guilds).find(g => g.name.toLowerCase() === n); }
  guildByTag(tag: string) { const n = tag.toLowerCase(); return Object.values(this.db.guilds).find(g => g.tag.toLowerCase() === n); }
  saveGuild(g: GuildRecord) { this.db.guilds[g.id] = g; this.touch(); }
  deleteGuild(id: string) { delete this.db.guilds[id]; this.touch(); }

  touch() { this.dirty = true; }

  async flush(): Promise<void> {
    if (!this.file || !this.dirty) return;
    if (this.saving) return this.saving;
    this.dirty = false;
    const data = JSON.stringify(this.db);
    const tmp = this.file + '.tmp';
    this.saving = (async () => {
      await fs.mkdir(path.dirname(this.file!), { recursive: true });
      await fs.writeFile(tmp, data);
      await fs.rename(tmp, this.file!);
    })().finally(() => { this.saving = null; });
    return this.saving;
  }

  async close() {
    if (this.timer) clearInterval(this.timer);
    this.dirty = this.dirty || !!this.file;
    await this.flush();
  }
}
