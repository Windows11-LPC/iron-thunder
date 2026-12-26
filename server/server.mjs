/*
 * IRON THUNDER room server.
 *
 *   node server/server.mjs [port]
 *
 * Serves the static site AND the WebSocket room API on the same port, so the
 * host machine (with Radmin VPN) is the only thing friends connect to:
 *   http://<host-radmin-ip>:8124/
 *   ws://<host-radmin-ip>:8124/ws?room=<room>&name=<name>&vehicle=<id>
 *
 * The page itself stays a plain static site; its net layer opens the
 * WebSocket directly (see src/net/Net.js).
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let WebSocketServer;
try {
  ({ WebSocketServer } = require("ws"));
} catch {
  console.error("缺少 ws 依赖，请先在项目目录执行: npm install ws");
  process.exit(1);
}

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.argv[2]) || 8124;
const STATIC_DIR = normalize(process.argv[3] || join(__dirname, ".."));

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg",
  ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
  ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".wasm": "application/wasm",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav"
};

const httpServer = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    let p = decodeURIComponent(url.pathname);
    if (p === "/") p = "/index.html";
    const file = normalize(join(STATIC_DIR, p));
    if (!file.startsWith(STATIC_DIR)) { res.writeHead(403); res.end("forbidden"); return; }
    const info = await stat(file).catch(() => null);
    if (!info || !info.isFile()) { res.writeHead(404); res.end("not found"); return; }
    const data = await readFile(file);
    res.writeHead(200, {
      "Content-Type": MIME[extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-store"
    });
    res.end(data);
  } catch {
    res.writeHead(500); res.end("error");
  }
});

/* ---------------------------------- rooms -------------------------------- */
const TICK_RATE = 30;
const SNAP_RATE = 20;
const SNAP_EVERY = Math.round(TICK_RATE / SNAP_RATE);
const TICK_MS = 1000 / TICK_RATE;
const rooms = new Map();
let nextId = 1;

const MSG = {
  JOIN: 1, WELCOME: 2, STATE: 3, ACK: 4, PING: 5, PONG: 6,
  INPUT: 7, INPUT_ACK: 8, EVENT: 9, LEFT: 10, JOINED: 11
};

function getRoom(key) {
  let room = rooms.get(key);
  if (!room) {
    room = { key, clients: new Map(), tick: 0, timer: null, lastTick: performance.now() };
    rooms.set(key, room);
  }
  return room;
}

function snapshot(room) {
  const players = [];
  for (const c of room.clients.values()) {
    players.push({
      id: c.id, name: c.name, vehicle: c.vehicle,
      x: c.x, y: c.y, z: c.z, yaw: c.yaw, speed: c.speed,
      alive: c.alive, hp: c.hp, team: c.team
    });
  }
  return { tick: room.tick, time: Date.now(), players };
}

function broadcast(room, payload, excludeId = -1) {
  const buf = Buffer.from(JSON.stringify(payload));
  for (const c of room.clients.values()) {
    if (c.id === excludeId) continue;
    if (c.ws.readyState === 1) c.ws.send(buf);
  }
}

function startRoom(room) {
  if (room.timer) return;
  room.lastTick = performance.now();
  room.timer = setInterval(() => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - room.lastTick) / 1000);
    room.lastTick = now;
    room.tick++;
    for (const c of room.clients.values()) step(c, dt, now);
    if (room.tick % SNAP_EVERY === 0) {
      const snap = snapshot(room);
      broadcast(room, { type: "STATE", ...snap });
    }
  }, TICK_MS);
}

/** Authoritative, very small vehicle sketch: kinematic + input history. */
function step(c, dt, now) {
  if (c.acked) {
    // Ack every input we have processed so the client can stop resending.
    safeSend(c.ws, JSON.stringify({ type: "ACK", seq: c.acked }));
    c.acked = 0;
  }
  if (!c.alive) {
    c.respawnIn -= dt;
    if (c.respawnIn <= 0) { c.alive = true; c.hp = 100; }
    return;
  }
  c.lastInputAt = c.lastInputAt || 0;
  if (now - c.lastInputAt > 4000) { c.keys = {}; }
  const k = c.keys;
  const fwd = k.w ? 1 : k.s ? -1 : 0;
  const turn = (k.d ? 1 : 0) - (k.a ? 1 : 0);
  const isAir = c.vehicle === "j16" || c.vehicle === "j20" || c.vehicle === "q5" ||
    c.vehicle === "p51d" || c.vehicle === "bf109f4" || c.vehicle === "su35";
  const maxSpeed = isAir ? 220 : 18;
  c.speed += (fwd * maxSpeed - c.speed) * Math.min(1, dt * (isAir ? 0.8 : 1.8));
  c.yaw += turn * (Math.abs(c.speed) > 1 ? 0.9 : 1.4) * dt;
  c.x += Math.sin(c.yaw) * c.speed * dt;
  c.z += Math.cos(c.yaw) * c.speed * dt;
  if (isAir) {
    c.y += (c.pitch || 0) * c.speed * dt * 0.5;
    c.y = Math.max(20, c.y);
  }
}

function safeSend(ws, text) {
  if (ws.readyState === 1) ws.send(text);
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
httpServer.on("upgrade", (req, socket, head) => {
  if (!req.url.startsWith("/ws")) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws, req));
});

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, "http://localhost");
  const roomKey = (url.searchParams.get("room") || "default").slice(0, 24);
  const name = (url.searchParams.get("name") || "玩家").slice(0, 24);
  const vehicle = (url.searchParams.get("vehicle") || "t34-85").slice(0, 24);
  const room = getRoom(roomKey);
  const client = {
    id: nextId++, ws, name, vehicle,
    x: randomSpawn(), y: 0, z: randomSpawn(), yaw: 0, speed: 0,
    alive: true, hp: 100, team: 0, respawnIn: 0,
    keys: {}, lastInputAt: 0, acked: 0, lastSeq: 0, rtt: 0
  };
  room.clients.set(client.id, client);
  startRoom(room);
  if (vehicle) {
    const air = vehicle === "j16" || vehicle === "j20" || vehicle === "q5";
    client.y = air ? 280 : 2;
  }

  safeSend(ws, JSON.stringify({
    type: "WELCOME",
    id: client.id, room: roomKey,
    tick: room.tick, tickRate: TICK_RATE, snapRate: SNAP_RATE,
    peers: [...room.clients.values()].filter(c => c.id !== client.id).map(c => ({
      id: c.id, name: c.name, vehicle: c.vehicle,
      x: c.x, y: c.y, z: c.z, yaw: c.yaw, speed: c.speed,
      alive: c.alive, hp: c.hp, team: c.team
    }))
  }));
  broadcast(room, { type: "JOINED", id: client.id, name, vehicle }, client.id);

  ws.on("message", (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "INPUT") {
      // Client input: seq (u16), bits (u16), yaw (i16/1000), pitch (i16/1000)
      const seq = msg.seq | 0;
      if (seq > client.lastSeq) {
        client.lastSeq = seq;
        const bits = msg.bits | 0;
        client.keys = { w: !!(bits & 1), a: !!(bits & 2), s: !!(bits & 4), d: !!(bits & 8) };
        client.yaw = (msg.yaw | 0) / 1000;
        client.pitch = (msg.pitch | 0) / 1000;
        client.lastInputAt = performance.now();
      }
      client.acked = Math.max(client.acked, seq);
      safeSend(ws, JSON.stringify({ type: "ACK", seq: client.lastSeq }));
      return;
    }
    if (msg.type === "PING") {
      safeSend(ws, JSON.stringify({ type: "PONG", t0: msg.t0, t1: Date.now() }));
      return;
    }
    if (msg.type === "EVENT") {
      // Player action (shot / killed / nuke); relay to everyone.
      broadcast(room, { type: "EVENT", kind: msg.kind, peer: client.id, data: msg.data || null }, client.id);
      return;
    }
    if (msg.type === "RESPAWN") {
      client.alive = true; client.hp = 100;
      return;
    }
  });

  ws.on("close", () => {
    room.clients.delete(client.id);
    if (room.clients.size === 0) {
      clearInterval(room.timer);
      room.timer = null;
      rooms.delete(room.key);
      return;
    }
    broadcast(room, { type: "LEFT", id: client.id }, client.id);
  });
  ws.on("error", () => {});
});

function randomSpawn() {
  return -40 + Math.floor(Math.random() * 80);
}

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log("IRON THUNDER server running");
  console.log(`  http://<host-ip>:${PORT}/`);
  console.log(`  ws://<host-ip>:${PORT}/ws?room=r1&name=玩家&vehicle=ztz99a`);
  console.log("  Friends (Radmin VPN): open http://<host-radmin-ip>:%d/  then 联机 -> 加入房间".replace("%d", String(PORT)));
});
