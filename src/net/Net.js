/*
 * Browser-side room networking: room join/leave, latency compensation,
 * input reliability (resend until acked), and disconnect/reconnect.
 *
 * The room server is the WebSocket endpoint on the host machine; the page
 * talks to it directly.  See server/server.mjs.
 */
import { clamp } from "../core/Utils.js";

export class Net {
  constructor(opts = {}) {
    this.url = opts.url || "ws://127.0.0.1:8124/ws";
    this.room = opts.room || "iron";
    this.name = opts.name || "玩家";
    this.vehicle = opts.vehicle || "t34-85";
    this.onJoined = opts.onJoined || (() => {});
    this.onPeers = opts.onPeers || (() => {});
    this.onEvent = opts.onEvent || (() => {});
    this.onStatus = opts.onStatus || (() => {});
    this.onState = opts.onState || (() => {});

    this.ws = null;
    this.wantConnected = false;
    this.localId = 0;
    this.tick = 0;
    this.tickRate = 30;
    this.snapRate = 20;
    this.peers = new Map();
    this.connected = false;

    // Latency compensation.
    this.rtt = 0;
    this.rttSamples = [];
    this.serverOffset = 0;       // serverMs - localMs
    this.snaps = [];             // {tick, time, players}
    this.interpDelay = 0.15;     // extra buffer (seconds)
    this.rewindMs = 0;           // half RTT applied to the render time

    // Input reliability.
    this.seq = 0;
    this.pendingInputs = [];     // {seq, sentAt, tries, data}
    this.inputInterval = 0.033;
    this.inputAcc = 0;

    // Ping interval.
    this._pingTimer = null;
    this._reconnectTimer = null;
    this._statusText = "未连接";
  }

  connect() {
    this.wantConnected = true;
    this._openSocket();
  }

  disconnect() {
    this.wantConnected = false;
    clearTimeout(this._reconnectTimer);
    clearInterval(this._pingTimer);
    try { this.ws?.close(); } catch {}
    this.ws = null;
    this.connected = false;
    this._setStatus("未连接");
  }

  _setStatus(text) {
    this._statusText = text;
    this.onStatus(text);
  }

  _openSocket() {
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) return;
    const url = `${this.url}?room=${encodeURIComponent(this.room)}&name=${encodeURIComponent(this.name)}&vehicle=${encodeURIComponent(this.vehicle)}`;
    this._setStatus("连接中…");
    let ws;
    try { ws = new WebSocket(url); } catch (e) { this._setStatus("地址无效"); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this._setStatus("已连接");
      this._startPing();
    };
    ws.onmessage = (ev) => {
      const data = ev.data;
      if (typeof data === "string") { this._onMessage(data); return; }
      // Blob or ArrayBuffer
      if (data instanceof Blob) { data.text().then((text) => this._onMessage(text)); return; }
      try { this._onMessage(new TextDecoder().decode(data)); } catch {}
    };
    ws.onclose = () => {
      this.connected = false;
      clearInterval(this._pingTimer);
      this._setStatus("连接断开，重连中…");
      if (this.wantConnected) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = setTimeout(() => this._openSocket(), 1500);
      }
    };
    ws.onerror = () => {};
  }

  _startPing() {
    clearInterval(this._pingTimer);
    const ping = () => {
      if (this.ws?.readyState === 1) {
        this.ws.send(JSON.stringify({ type: "PING", t0: performance.now() }));
      }
    };
    ping();
    this._pingTimer = setInterval(ping, 1000);
  }

  _onMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    switch (msg.type) {
      case "WELCOME": {
        this.localId = msg.id;
        this.tick = msg.tick;
        this.tickRate = msg.tickRate || 30;
        this.snapRate = msg.snapRate || 20;
        this.peers = new Map();
        for (const p of msg.peers || []) this.peers.set(p.id, p);
        this.snaps = [];
        this.onJoined(msg);
        this.onPeers([...this.peers.values()]);
        this._setStatus(`已加入房间 ${msg.room}`);
        break;
      }
      case "JOINED": {
        this.peers.set(msg.id, { id: msg.id, name: msg.name, vehicle: msg.vehicle });
        this.onPeers([...this.peers.values()]);
        break;
      }
      case "LEFT": {
        this.peers.delete(msg.id);
        this.onPeers([...this.peers.values()]);
        break;
      }
      case "STATE": {
        this._ingestState(msg);
        break;
      }
      case "ACK": {
        this._ack(msg.seq);
        break;
      }
      case "PONG": {
        this._onPong(msg);
        break;
      }
      case "EVENT": {
        this.onEvent(msg);
        break;
      }
    }
  }

  /* ---------------------- latency compensation ------------------------ */
  _onPong(msg) {
    const now = performance.now();
    const rtt = Math.max(0, now - msg.t0);
    this.rtt = rtt;
    this.rttSamples.push(rtt);
    if (this.rttSamples.length > 20) this.rttSamples.shift();
    // smoothed RTT
    let sum = 0;
    for (const s of this.rttSamples) sum += s;
    this.rttSmooth = sum / this.rttSamples.length;
    this.rewindMs = this.rttSmooth / 2;
    // server clock offset: msg.t1 is server ms when responding
    this.serverOffset = (msg.t1 - now) + rtt / 2;
    this.onLatency?.(this.rttSmooth || rtt);
  }

  _ingestState(msg) {
    this.tick = msg.tick;
    this.snaps.push({ tick: msg.tick, time: msg.time, players: msg.players });
    if (this.snaps.length > 80) this.snaps.shift();
    this.onState(msg);
  }

  /**
   * Interpolated world at (now - rewind - interpDelay): the server state
   * rewound by half an RTT so distant players are drawn where they were when
   * our shots/inputs were actually created.
   */
  sampleWorld(nowMs = performance.now()) {
    const snaps = this.snaps;
    if (!snaps.length) return null;
    const renderTime = nowMs - this.rewindMs - this.interpDelay * 1000;
    let a = snaps[snaps.length - 1];
    let b = a;
    for (let i = snaps.length - 1; i > 0; i--) {
      if (snaps[i - 1].time <= renderTime) { a = snaps[i - 1]; b = snaps[i]; break; }
    }
    const span = b.time - a.time;
    const t = span > 0 ? clamp((renderTime - a.time) / span, 0, 1) : 1;
    const map = new Map();
    const ids = new Set();
    for (const p of a.players) ids.add(p.id);
    for (const p of b.players) ids.add(p.id);
    for (const id of ids) {
      const pa = a.players.find(p => p.id === id) || b.players.find(p => p.id === id);
      const pb = b.players.find(p => p.id === id) || pa;
      map.set(id, {
        id,
        x: pa.x + (pb.x - pa.x) * t,
        y: pa.y + (pb.y - pa.y) * t,
        z: pa.z + (pb.z - pa.z) * t,
        yaw: pa.yaw + ((pb.yaw - pa.yaw + Math.PI * 3) % (Math.PI * 2) - Math.PI) * t,
        speed: pa.speed + (pb.speed - pa.speed) * t,
        alive: pb.alive, hp: pb.hp, vehicle: pb.vehicle, team: pb.team,
        name: pb.name || pa.name
      });
    }
    return [...map.values()];
  }

  /** Rewound server-time in ms for hit validation / shot alignment. */
  rewindNow(nowMs = performance.now()) {
    return nowMs - this.rewindMs;
  }

  /* ------------------------ input reliability ------------------------- */
  sendInput(keys, yaw, pitch, dt = 0.016) {
    this.inputAcc += dt;
    if (this.inputAcc < this.inputInterval) return;
    this.inputAcc = Math.min(this.inputAcc, this.inputInterval);
    const seq = (this.seq = (this.seq + 1) & 0xffff);
    const bits =
      (keys.w ? 1 : 0) | (keys.s ? 2 : 0) | (keys.a ? 4 : 0) | (keys.d ? 8 : 0);
    const msg = JSON.stringify({
      type: "INPUT", seq, bits,
      yaw: Math.round(yaw * 1000), pitch: Math.round(pitch * 1000)
    });
    this._sendInput(seq, msg);
  }

  _sendInput(seq, msg) {
    if (this.ws?.readyState !== 1) return;
    this.ws.send(msg);
    this.pendingInputs.push({ seq, msg, sentAt: performance.now(), tries: 0 });
  }

  /** Retransmit unacked inputs (丢包重发) — call from the game loop. */
  pump(nowMs = performance.now()) {
    if (this.ws?.readyState !== 1) {
      this.pendingInputs.length = 0;
      return;
    }
    for (let i = this.pendingInputs.length - 1; i >= 0; i--) {
      const it = this.pendingInputs[i];
      const age = nowMs - it.sentAt;
      if (age > 120 + it.tries * 120) {
        if (it.tries >= 6) { this.pendingInputs.splice(i, 1); continue; }
        it.tries++;
        it.sentAt = nowMs;
        this.ws.send(it.msg);
      }
    }
  }

  _ack(seq) {
    // Everything up to seq is confirmed; drop them from the resend queue.
    for (let i = this.pendingInputs.length - 1; i >= 0; i--) {
      if (this.pendingInputs[i].seq <= seq) this.pendingInputs.splice(i, 1);
    }
  }

  sendEvent(kind, data) {
    if (this.ws?.readyState !== 1) return;
    this.ws.send(JSON.stringify({ type: "EVENT", kind, data }));
  }
}
