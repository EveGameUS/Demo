Magic & Beast

Magic & Beast is an Action Fantasy MMORPG game for Windows, MacOS, Linux, Web, iOS, Android

The game is inspired by Diablo 2, Dota 2, World of Warcraft.

Features:
Arena
PvP
PvE
Raids
Guild
Tournaments

---

## Quick start

Requires Node.js 20+.

```bash
npm install
npm run dev        # game server on :8080 + Vite client on http://localhost:5173
```

Open http://localhost:5173 in several browser windows to play multiplayer.

Production (single process serving client + WebSocket on one port):

```bash
npm run build      # builds client/dist
npm start          # http://localhost:8080  (env: PORT, DATA_DIR, TOURNEY_INTERVAL, TOURNEY_SIGNUP)
```

Other scripts: `npm test` (unit + multiplayer integration tests), `npm run typecheck`.

## Controls

| Action | Desktop | Touch |
|---|---|---|
| Move / attack / loot / talk | Left-click (hold to keep walking), arrow keys | Left stick, tap |
| Skills | Q W E R aimed at the cursor (right-click = Q) | Skill buttons (auto-aim) |
| Potion | 1 / Space | 🧪 |
| Panels | C character · I bag · P party · G guild · K PvP · H help | Top menu |
| Chat | Enter, `/help` for commands | — |

## Project layout

```
shared/   game rules & data shared by client and server (classes, skills, items, zones, formulas, protocol)
server/   authoritative Node.js game server (WebSocket, 20 Hz simulation, persistence)
client/   Three.js + TypeScript web client (procedural low-poly art, HUD, touch controls, PWA)
docs/     game design & technical design
```

See [docs/DESIGN.md](docs/DESIGN.md) for the full design.
