# Magic & Beast — Design Document

## 1. Vision

An isometric action MMORPG with **click-to-kill, loot-driven combat**, **ability-based hero kits on QWER**, and a **persistent social world** of parties, guilds, raids and ranked PvP. It is fast to pick up, plays in short sessions on phones and long sessions on PC, and shares one server and one world across every platform.

The inspirations named in the brief shaped the mechanics only. Every name, character, place and piece of art in the game is original.

| Pillar | What it means in the game |
|---|---|
| Visceral ARPG combat | Server-authoritative real-time combat, crits, floating numbers, telegraphed boss attacks |
| Loot hunger | Common → Magic → Rare → Legendary items with random affixes, item level scaling |
| Readable hero kits | 4 classes × 4 skills (projectile, AoE, dash, blink, buff, heal, summon, cone, strike) |
| Social MMO loop | Parties, guilds, chat channels, raids that need coordination |
| Competitive PvP | Open-world PvP zone, ranked 1v1/2v2 arena (Elo), automatic tournaments |

## 2. World

| Zone | Type | Levels | Notes |
|---|---|---|---|
| **Haven's Rest** | Sanctuary hub | — | Merchant, Battlemaster (arena), Registrar (guilds), Gatewarden (raid). No combat. Fast regen. |
| **Whispering Wilds** | Open PvE | 1–12 | 12 monster camps of rising difficulty, elite Runebound Golem |
| **Ashen Frontier** | Open PvP + PvE | 12+ | Strangers can attack each other. Party and guild members are allies. Honor for kills. Better loot. |
| **Ember Sanctum** | Raid instance | 10+ | Party-scoped instance with trash packs and the boss **Vorgath, the Ember Wyrm** |
| **Proving Grounds** | Arena instance | — | Created per match, destroyed afterwards |

Zones connect through portals. Terrain obstacles come from a seeded PRNG, so client and server build identical layouts without sending map data.

## 3. Classes

| Class | Role | Primary | Q | W | E | R |
|---|---|---|---|---|---|---|
| Arcanist | Ranged caster | INT | Firebolt | Frost Nova (slow) | Blink | Meteor (delayed AoE, stun) |
| Beastcaller | Ranged hunter / summoner | AGI | Spirit Wolf (pet) | Thorn Volley (5 arrows) | Mending Roots (group heal + HoT) | Primal Roar (group +30% dmg) |
| Vanguard | Melee tank | STR | Cleave (cone) | Charge (dash + stun) | Shield Wall (−50% dmg) | War Cry (taunt + group armor) |
| Shadowstalker | Melee assassin | AGI | Shadowstep (blink, next hit crits) | Venom Strike (DoT) | Fan of Knives | Vanish (stealth, +40% speed) |

Vanguards generate double threat, so they can hold aggro.

## 4. Progression & items

- Levels 1–30. The XP curve is `80·L^1.6 + 40·L`. XP scales down for monsters below your level, which discourages farming low-level mobs.
- Each level grants **5 attribute points** to spend on STR / INT / AGI / VIT, plus automatic growth per class.
- Derived stats: life, mana, regen, weapon damage × primary stat, armor (mitigation `armor / (armor + 60 + 12·attackerLevel)`), crit, attack speed, move speed, life steal, cooldown reduction.
- Items: 7 equipment slots and a 24-slot bag. Rarity sets the affix count (0 / 1–2 / 3–4 / 5–6). Affixes scale with item level. Weapons are class-restricted. Legendary items have unique names.
- Economy: gold from kills, a merchant who buys loot and sells potions, a 5% gold loss on PvE death, and a guild founding cost.

## 5. Social systems

- **Chat:** say (zone), world, party, guild, whisper and reply, plus slash commands (`/help`).
- **Party:** up to 5 players with invite, accept, kick, promote and leave. Members share XP (with a group bonus) and gold. A party enters the raid together and members never hurt each other.
- **Guild:** found for 100 gold with a unique name and tag. Ranks are leader, officer and member. Officers invite. The leader promotes, demotes or transfers leadership. Guilds have a message of the day and guild chat. The tag shows over members' heads and members are allies in PvP. If the leader leaves, leadership passes on; if the last member leaves, the guild disbands.

## 6. PvE & raid

- Monster AI: idle wander, an aggro radius, a threat table, social aggro (pull one and the whole camp comes), and a leash with full reset. Ranged casters use projectiles. Elites telegraph a ground slam.
- **Vorgath** mechanics:
  - **Flame Breath:** a line of telegraphed fire.
  - **Meteor Rain:** circles under every player.
  - **Brood Call:** adds spawn at 66% and 33% life.
  - **Inferno Pulse:** a large AoE below 33%.
  - **Enrage:** after 4 minutes.
  - **Reset:** a wipe or an empty instance resets the boss and despawns its adds.
- Boss loot is personal: everyone present gets 2 rare/legendary drops only they can pick up, plus the **Wyrmslayer** title.

## 7. PvP

- **Open world:** in the Ashen Frontier, stealthed enemies are hidden from hostile clients by the server. Damage dealt to players is reduced by 40% so fights last longer. Kills earn honor.
- **Arena:** 1v1 and 2v2 matchmaking pairs the longest-waiting player with the closest ratings. 2v2 teams are balanced as (highest + lowest) vs (middle two). The match runs a 5 s countdown with players frozen, then a 3-minute fight decided by elimination or, on timeout, by remaining life. Ranked results update Elo rating, wins/losses, honor and gold, and show on a top-10 ladder.
- **Tournaments:** signups open on a schedule. The tournament is a single-elimination 1v1 bracket with random seeding and byes. Each bout waits until both players are free. Disconnecting forfeits. The champion receives gold, honor and the **Champion** title. Bracket progress is broadcast live.

## 8. Technical architecture

```
 client (Three.js, TS)  ── JSON over WebSocket ──▶  server (Node, TS)
   render / interpolate                               Game: sessions, routing, instances
   input → intents                                    Zone: 20 Hz authoritative sim
   HUD / panels                                       Party / Guild / Arena / Tourney managers
            ▲                                         Store: persistence (JSON file → swappable)
            └──────────── shared/ (rules, data, protocol) ────────────┘
```

- **Authoritative server.** Clients send intents (`move`, `attack`, `cast`, `pickup` and so on). The server validates everything, including cooldowns, mana, range clamping, hostility, ownership, vendor location and level requirements.
- **Simulation:** fixed 20 Hz ticks. Snapshots go out at 10 Hz with interest management (48-unit radius; bosses, portals and party members are always included). Per-viewer filtering hides stealthed enemies and other players' protected loot.
- **Client:** exponential-smoothing interpolation, screen-space entity picking (works for mouse and touch), DOM overlay for nameplates and combat text, and models built procedurally from primitives, so there is no asset pipeline.
- **Security:** scrypt-hashed passwords, per-session token-bucket rate limiting, 8 KB message cap, input sanitisation, and single login per account.
- **Persistence:** accounts, characters and guilds go to `DATA_DIR/db.json`, written atomically every 5 s and on shutdown. The `Store` API is small, so moving to PostgreSQL is a contained change.
- **Tests:** unit tests cover rules, loot, Elo and world generation. Integration tests run real WebSocket bot clients through every feature: accounts, combat, skills, leveling, items, death, portals, parties, chat, PvP, guilds, 1v1/2v2 arena, tournaments, raids, boss reset and persistence.

## 9. Platform strategy

| Platform | Approach | Status |
|---|---|---|
| Web (desktop & mobile browsers) | Vite build served by the game server; PWA manifest (installable, fullscreen landscape) | **Done** |
| Windows / macOS / Linux | Wrap `client/dist` with **Tauri**; the login screen has a server URL field for remote servers | Planned |
| iOS / Android | Wrap `client/dist` with **Capacitor**; touch controls (joystick, auto-aim skill buttons) and lower-spec rendering already exist | Planned |

The client already detects coarse pointers and switches to touch controls, disables shadows and antialiasing, and caps pixel ratio on mobile.

## 10. Roadmap

1. **Scale:** shard zones across processes, Redis pub/sub for cross-shard chat, guild and party, Postgres storage, and binary delta snapshots.
2. **Content:** more zones (levels 20–30), a second raid, skill trees or runes, crafting, a stash and trading, an auction house, and quests.
3. **PvP:** battlegrounds (objective-based 5v5), seasons with rating rewards, spectator mode for tournaments.
4. **Feel:** audio, particle VFX, client-side prediction for the local player, animation blending, art pass.
5. **Ops:** native packaging with Tauri and Capacitor, CI, a Docker image, admin tools, anti-cheat telemetry.
