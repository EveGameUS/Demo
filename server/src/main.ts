import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Store } from './store';
import { Game } from './game';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 8080);
const DATA_DIR = process.env.DATA_DIR ?? path.resolve(here, '../../data');
const STATIC_DIR = process.env.STATIC_DIR ?? path.resolve(here, '../../client/dist');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, online: game.online.size })); return; }
  let file = path.normalize(path.join(STATIC_DIR, decodeURIComponent(url.pathname)));
  if (!file.startsWith(STATIC_DIR)) { res.writeHead(403); res.end(); return; }
  if (!existsSync(file) || statSync(file).isDirectory()) file = path.join(STATIC_DIR, 'index.html');
  if (!existsSync(file)) { res.writeHead(404); res.end('Client not built. Run `npm run build`, or use `npm run dev` for development.'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});

const store = new Store(DATA_DIR);
const tourneyInterval = process.env.TOURNEY_INTERVAL ? Number(process.env.TOURNEY_INTERVAL) : undefined;
const tourneySignup = process.env.TOURNEY_SIGNUP ? Number(process.env.TOURNEY_SIGNUP) : undefined;
const game = new Game(store, { tourney: { ...(tourneyInterval ? { interval: tourneyInterval } : {}), ...(tourneySignup ? { signup: tourneySignup } : {}) } });
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 });
wss.on('connection', ws => game.connect(ws));
game.start();

server.listen(PORT, () => console.log(`Magic & Beast server listening on http://localhost:${PORT} (ws: /ws, data: ${DATA_DIR})`));

async function shutdown() {
  console.log('Shutting down, saving world...');
  game.stop();
  for (const s of [...game.sessions]) game.leaveWorld(s);
  await store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
