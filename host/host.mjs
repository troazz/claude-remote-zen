// Native messaging host, spawned by Zen when the extension calls connectNative.
// Relays newline-delimited JSON between MCP servers (Unix socket clients) and the
// extension (length-prefixed JSON on stdio). stdout carries the protocol only.
import net from 'node:net';
import fs from 'node:fs';
import { SOCKET_PATH } from './socket-path.mjs';

const log = (...a) => process.stderr.write(`[zen-claude-host] ${a.join(' ')}\n`);

// --- extension side: stdio framing (uint32 little-endian length + UTF-8 JSON) ---
let inbuf = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  inbuf = Buffer.concat([inbuf, chunk]);
  while (inbuf.length >= 4) {
    const len = inbuf.readUInt32LE(0);
    if (inbuf.length < 4 + len) break;
    const msg = JSON.parse(inbuf.subarray(4, 4 + len).toString('utf8'));
    inbuf = inbuf.subarray(4 + len);
    fromExtension(msg);
  }
});
process.stdin.on('end', shutdown);

function toExtension(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}

// --- MCP side: Unix socket, one JSON object per line ---
const pending = new Map(); // hostId -> { conn, id }
let nextId = 1;

function fromExtension(msg) {
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (!p.conn.destroyed) p.conn.write(JSON.stringify({ ...msg, id: p.id }) + '\n');
}

const server = net.createServer(conn => {
  let buf = '';
  conn.setEncoding('utf8');
  conn.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let req;
      try { req = JSON.parse(line); } catch { continue; }
      const hostId = nextId++;
      pending.set(hostId, { conn, id: req.id });
      toExtension({ id: hostId, tool: req.tool, args: req.args ?? {} });
    }
  });
  conn.on('close', () => { for (const [k, p] of pending) if (p.conn === conn) pending.delete(k); });
  conn.on('error', () => {});
});

// A stale socket from a crashed host would block listen(); this host replaces it.
fs.rmSync(SOCKET_PATH, { force: true });
let ownInode = null;
server.listen(SOCKET_PATH, () => {
  fs.chmodSync(SOCKET_PATH, 0o600);
  ownInode = fs.statSync(SOCKET_PATH).ino;
  log('listening on', SOCKET_PATH);
});

function shutdown() {
  server.close();
  // When the extension reloads, a new host may already own the path: leave its socket alone.
  try { if (fs.statSync(SOCKET_PATH).ino === ownInode) fs.rmSync(SOCKET_PATH); } catch {}
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
