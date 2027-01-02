import * as THREE from "three";
import { World } from "../world/World.js";
import { Effects } from "./Effects.js";
import { AudioManager } from "./Audio.js";
import { Input } from "./Input.js";
import { Tank } from "../vehicles/Tank.js";
import { Plane } from "../vehicles/Plane.js";
import { Spaag } from "../vehicles/Spaag.js";
import { Awacs } from "../vehicles/AWACS.js";
import { Projectile } from "../combat/Projectile.js";
import { Missile } from "../combat/Missile.js";
import { Flare } from "../combat/Flare.js";
import { Nuke } from "../combat/Nuke.js";
import { TankAI, AAGun, JetAI } from "../ai/AI.js";
import { getVehicle, BOT_LINEUP, BOT_NAMES, MAP, AWACS_DEF } from "../data/vehicles.js";
import { buildVehicleModel } from "../vehicles/Models.js";
import { applyGraphics } from "./Settings.js";
import { clamp, damp, wrapAngle, randomRange, raySphere, segmentSphere, formatTime } from "./Utils.js";
import { RenderPipeline } from "./RenderPipeline.js";

function dampVec(current, target, lambda, dt) {
  const t = 1 - Math.exp(-lambda * dt);
  current.lerp(target, t);
  return current;
}

export class Game {
  constructor({ canvas, hud, def, onExit, net = null, netVehicle = null, mode = "land" }) {
    this.net = net;
    this.netVehicle = netVehicle;
    // The naval theatre is an aircraft-only mission. A ground vehicle request
    // falls back to the land battle instead of spawning a tank in the sea.
    this.mode = mode === "sea" && def.type === "plane" ? "sea" : "land";
    this.sea = this.mode === "sea";
    this.netPeers = new Map();   // id -> { mesh, name, last }
    this.canvas = canvas;
    this.hud = hud;
    this.def = def;
    this.onExit = onExit;
    this.disposed = false;
    this.ended = false;
    this.paused = false;
    this.started = false;
    this.time = 0;
    this.elapsed = 0;
    this.timeLeft = MAP.timeLimit;
    this.mapBoundary = this.sea ? 7000 : (MAP.boundary ?? MAP.size * 0.44);
    this.projectiles = [];
    this.missiles = [];
    this.nukes = [];
    this.flares = [];
    this.aircraftDebris = [];
    this.vehicles = [];
    this.wrecks = [];
    this.botRecords = [];
    this.aaGuns = [];
    this.stats = { kills: 0, assists: 0, capScore: 0, score: 0, deaths: 0 };
    // Tactical nuke is a score reward; set lower for testing via ?nukecost=N
    const nukeCostParam = Number(new URLSearchParams(location.search).get("nukecost"));
    this.NUKE_COST = Number.isFinite(nukeCostParam) && nukeCostParam > 0 ? nukeCostParam : 1500;
    this.teams = {
      blue: { tickets: this.sea ? 130 : 1000 },
      red: { tickets: this.sea ? 130 : 1000 }
    };
    this.capture = {
      control: 0,
      owner: null,
      blueIn: 0,
      redIn: 0,
      rate: 8.5,
      bleed: 3.2
    };
    this.playerWaiting = false;
    this.playerRespawnTimer = 0;
    this.playerRespawnHold = 0;
    this.deathCinematic = 0;
    this.deathInfo = null;
    this.deathCinematic = 0;
    this.deathOrbitBase = 0;
    this.deathOrbitStart = 0;
    this.deathInfo = null;
    this.fallbackMode = false;
    this.zoom = false;
    this.camYaw = 0;
    this.camPitch = -0.04;
    this.cameraKick = 0;
    this.camLook = new THREE.Vector3();
    this.gunPrediction = null;
    this.aimAssistTarget = null;
    this.lastRamSound = -10;
    this.camInit = false;
    this.stickPitch = 0;
    this.stickRoll = 0;
    this.planeGuide = new THREE.Vector3(0, 0, 1);
    this.planeGuideYaw = 0;
    this.planeGuidePitch = 0;
    this.planeGuideActive = false;
    this.freeLook = false;
    this.freeYaw = Math.PI;
    this.freePitch = 0.25;
    this.freeDist = 36;
    this._arrowTurn = 0;
    this.viewYaw = 0;
    this.lastFrame = performance.now();
    this._tmp = new THREE.Vector3();
    this._tmp2 = new THREE.Vector3();

    this._setupRenderer();
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(64, window.innerWidth / window.innerHeight, 0.1, 14000);
    this.camera.position.set(0, 8, -10);

    this.world = new World(this.scene, { mode: this.mode });
    this.effects = new Effects(this.scene);
    this.audio = new AudioManager();
    try { this.audio.init(); } catch {}
    this.audioReady = false;
    this.hud.handlers = {
      onResume: () => this.resume(),
      onQuit: () => this.quit(),
      onPause: () => this.pause(),
      onFallback: () => this.enterFallback(),
      onToggleAudio: () => this.audio.toggleMute(),
      onRespawn: () => this.requestRespawn()
    };
    this.hud.resetForBattle();
    this.hud.setMode(def, this.mode);
    this.hud.hideOverlays();
    this.hud.show();
    this.hud.setMinimapBackground(this.world.createMinimapBackground(512));
    this.hud.setCamera(this.camera, window.innerWidth, window.innerHeight);

    this.input = new Input(this.canvas);
    this.input.enabled = true;
    this.input.locked = document.pointerLockElement === this.canvas;
    this.input.onLockChange = (locked) => this._onLockChange(locked);
    this._unlockAudio = () => this.audio.unlock();
    window.addEventListener("pointerdown", this._unlockAudio, { passive: true });
    window.addEventListener("keydown", this._unlockAudio, { passive: true });
    this._onKey = (e) => {
      if (e.code === "Enter" && this.playerWaiting) this.requestRespawn();
      if (e.code === "Escape" && this.fallbackMode && !this.paused && !this.ended) {
        e.preventDefault();
        this.pause();
      }
      if (e.code === "KeyB" && this.paused && !this.ended) {
        e.preventDefault();
        this.enterFallback();
      }
      if (e.code === "KeyM" && !e.repeat) {
        const muted = this.audio.toggleMute();
        this.hud.audioBtn.textContent = muted ? "×" : "♪";
        this.hud.audioBtn.classList.toggle("off", muted);
      }
    };
    window.addEventListener("keydown", this._onKey);
    window.addEventListener("resize", () => this._resize());

    this._spawnAA();
    this._spawnBots();
    this._spawnAwacs();
    this._spawnPlayer(true);

    if (document.pointerLockElement === this.canvas) {
      this.paused = false;
      this.hud.showPause(false);
      this._onFirstLock();
    } else {
      this.paused = true;
      this._showEntryOverlay();
    }

    window.__ironGame = this;
    this._raf = requestAnimationFrame((t) => this._loop(t));
  }

  _setupRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: "high-performance",
      stencil: false
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.shadowMap.enabled = true;
    applyGraphics(this.renderer);
    window.addEventListener("iron-settings-changed", () => applyGraphics(this.renderer));
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Display-space post stack (bloom + grade + vignette).  The scene still
    // renders to the canvas with the same ACES/sRGB path as before; the
    // pipeline copies that frame and composites glow/grading on top.
    this.pipeline = new RenderPipeline(this.renderer);
  }

  _resize() {
    if (this.disposed) return;
    const w = window.innerWidth, h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.hud.setCamera(this.camera, w, h);
  }

  /* ------------------------------- spawns ------------------------------ */
  _spawnPlayer(initial = false) {
    if (this.player && this.player.alive) return;
    const def = this.def;
    let position, heading, parked = false;
    if (def.type === "plane") {
      const rw = this.world?.runway;
      if (rw) {
        // Both theatres now start on the ground: a land runway or the carrier
        // deck. The pilot holds the brakes until W spools up the engine.
        const clearance = clamp((def.plane.length || 10) * 0.14, 1.2, 3.2);
        position = new THREE.Vector3(rw.x, this.world.heightAt(rw.x, rw.z) + clearance, rw.z);
        heading = rw.heading ?? 0;
        parked = true;
      } else {
        const s = MAP.airSpawns.blue;
        position = new THREE.Vector3(s.x + randomRange(-8, 8), s.y, s.z + randomRange(-10, 10));
        heading = s.heading;
      }
    } else {
      const s = MAP.spawns.blue;
      position = new THREE.Vector3(s.x - 30 + randomRange(-5, 5), 0, s.z + 8 + randomRange(-4, 4));
      position.y = this.world.heightAt(position.x, position.z);
      heading = 0;
    }
    const playerClass = def.type === "plane" ? Plane : def.type === "spaag" ? Spaag : Tank;
    const options = {
      isPlayer: true,
      position,
      heading,
      name: "你",
      instantReload: true
    };
    if (parked) {
      options.landed = true;
      options.speed = 0;
      options.throttle = 0.05;
      options.landedAt = -10;
    }
    this.player = new playerClass(this, def, "blue", options);
    if (parked) this.player.rearmFlag = true;
    if (def.type === "plane") {
      this.planeGuideYaw = heading;
      this.planeGuidePitch = 0;
      this.planeGuideActive = true;
      this.planeGuide.set(
        Math.sin(heading) * Math.cos(0),
        0,
        Math.cos(heading) * Math.cos(0)
      );
      this.player.setGuideDirection(this.planeGuide);
    }
    this.camInit = false;
    this.freeLook = false;
    this.freePitch = 0.25;
    this.freeDist = 36;
    this.camYaw = heading;
    this.camPitch = -0.04;
    this.stickPitch = 0;
    this.stickRoll = 0;
    this.cameraKick = 0;
    this.playerWaiting = false;
    this.playerRespawnTimer = 0;
    this.playerRespawnHold = 0;
    this.deathCinematic = 0;
    this.deathInfo = null;
    this.deathCinematic = 0;
    this.deathOrbitBase = 0;
    this.deathOrbitStart = 0;
    this.deathInfo = null;
    this.hud.hideDeath();
    this.hud.setMode(def, this.mode);
    this.hud.setWarning(null);
    this.gunPrediction = null;
    this.aimAssistTarget = null;
    this.audio.updateEngine(def.type, 0.4, 0, true);
    if (!initial && this.started) {
      this.hud.message("重新部署", "返回战场", "info", 1800);
    }
  }

  _teamSpawnPosition(team, index, count) {
    const s = MAP.spawns[team];
    const dir = team === "blue" ? 1 : -1;
    const x = s.x + (index - (count - 1) / 2) * 17 + randomRange(-3.5, 3.5);
    const z = s.z - dir * (index % 2) * 13 + randomRange(-4, 4);
    return new THREE.Vector3(x, this.world.heightAt(x, z), z);
  }

  _spawnAwacs() {
    if (this.awacs) return;
    this.awacs = new Awacs(this, AWACS_DEF, "blue", {
      position: new THREE.Vector3(0, 9500, -4000),
      radius: 9000,
      speed: 210
    });
    this.hud.message("空警-500 已升空", "友军导弹可由预警机雷达中继制导", "info", 3400);
  }

  _spawnBots() {
    const names = {
      blue: [...BOT_NAMES.blue],
      red: [...BOT_NAMES.red]
    };
    let blueIndex = 0, redIndex = 0;
    // The carrier battle is purely air-to-air: no tanks, SAMs or AA guns.
    if (!this.sea) {
      for (const team of ["blue", "red"]) {
        const lineup = BOT_LINEUP[team];
        lineup.forEach((entry, i) => {
          const record = {
            team,
            defId: entry.vehicle,
            skill: entry.skill,
            name: names[team][(team === "blue" ? blueIndex++ : redIndex++) % names[team].length],
            index: i,
            count: lineup.length,
            vehicle: null,
            ai: null,
            respawnAt: 0
          };
          this.botRecords.push(record);
          this._spawnBot(record);
        });
      }
    }
    const airBattle = this.sea || ((this.def.type === "plane" || this.def.type === "spaag") && this.def.missileLoadout !== null);
    if (airBattle) {
      // Friendly wingman in both air theatres: sea gets the 2v2 carrier duel,
      // land fighters/SPAAG also get a J-16 so the player is not a lone ace.
      const wingman = {
        team: "blue",
        defId: "j16",
        skill: 0.72,
        name: "僚机-1",
        index: 0,
        count: 1,
        air: true,
        vehicle: null,
        ai: null,
        respawnAt: 0
      };
      this.botRecords.push(wingman);
      this._spawnBot(wingman);
    }
    if (airBattle) {
      for (let i = 0; i < 2; i++) {
        const record = {
          team: "red",
          defId: "su35",
          skill: 0.6 + i * 0.08,
          name: i === 0 ? "侧卫-1" : "侧卫-2",
          index: i,
          count: 2,
          air: true,
          vehicle: null,
          ai: null,
          respawnAt: 0
        };
        this.botRecords.push(record);
        this._spawnBot(record);
      }
    }
  }

  _spawnBot(record) {
    if (this.ended || this.teams[record.team].tickets <= 0) return;
    const def = getVehicle(record.defId);
    if (def.type === "plane") {
      let s, pos;
      if (this.sea) {
        s = record.team === "blue"
          ? { x: -90, y: 180, z: 190, heading: 0 }
          : { x: 280, y: 1500, z: 3200, heading: Math.PI };
        pos = new THREE.Vector3(
          s.x + (record.index - (record.count - 1) / 2) * 42,
          s.y + record.index * 18,
          s.z + record.index * 70
        );
      } else {
        if (record.team === "blue") {
          // Land wingman starts airborne ahead of the blue runway and escorts
          // the player instead of sitting 25 km away with the red CAP.
          s = {
            x: MAP.spawns.blue.x - 70,
            y: 180,
            z: MAP.spawns.blue.z + 235,
            heading: 0
          };
          pos = new THREE.Vector3(
            s.x + (record.index - (record.count - 1) / 2) * 36,
            s.y + record.index * 18,
            s.z + record.index * 50
          );
        } else {
          s = MAP.airSpawns[record.team];
          pos = new THREE.Vector3(
            s.x + (record.index - (record.count - 1) / 2) * 32,
            s.y + record.index * 18,
            s.z
          );
        }
      }
      const plane = new Plane(this, def, record.team, {
        position: pos,
        heading: s.heading,
        name: record.name
      });
      // AI earns its own nuke reward score from the kills it makes.
      plane.nukeScore = plane._nukeScore || 0;
      record.vehicle = plane;
      record.ai = new JetAI(this, plane, record.skill);
      record.respawnAt = 0;
      return;
    }
    const pos = this._teamSpawnPosition(record.team, record.index, record.count);
    const heading = record.team === "blue" ? 0 : Math.PI;
    const tank = new (def.type === "spaag" ? Spaag : Tank)(this, def, record.team, {
      position: pos,
      heading,
      name: record.name,
      instantReload: false
    });
    const ai = new TankAI(this, tank, record.skill);
    record.vehicle = tank;
    record.ai = ai;
    record.respawnAt = 0;
  }

  _spawnAA() {
    if (this.sea) return;
    const positions = [
      [36, 88], [-48, 74], [12, 146], [-30, 44]
    ];
    for (const [x, z] of positions) {
      this.aaGuns.push(new AAGun(this, "red", x, z, Math.PI));
    }
  }

  /* ------------------------------- input ------------------------------- */
  _onLockChange(locked) {
    if (locked) {
      this.fallbackMode = false;
      this.input.allowUnlockedLook = false;
      this.paused = false;
      this.hud.showPause(false);
      this.audio.unlock();
      this._onFirstLock();
    } else if (!this.ended && !this.disposed && !this.fallbackMode) {
      this.paused = true;
      this.input.clear();
      this._showEntryOverlay();
    }
  }

  _onFirstLock() {
    if (this.started) return;
    this.started = true;
    this.audio.unlock();
    if (this.sea) {
      this.hud.message("航母出击", "按住 W 滑跑 · 拉杆离地 · 僚机-1 已升空 · 击落两架敌机", "info", 5600);
    } else if (this.def.type === "plane") {
      const hasWing = this.botRecords.some(r => r.air && r.team === "blue");
      this.hud.message("跑道起飞",
        `按住 W 加满油门滑跑 · 鼠标向上拉杆离地 · ${hasWing ? "僚机-1 已升空 · " : ""}升空后迎敌`,
        "info", 5600);
    } else if (this.def.type === "spaag" && this.botRecords.some(r => r.air && r.team === "blue")) {
      this.hud.message("战斗开始", "占领并控制 A 点 · 僚机-1 已升空", "info", 4600);
    } else {
      this.hud.message("战斗开始", "占领并控制 A 点 · 消耗敌方票数", "info", 3800);
    }
    this.hud.setCamera(this.camera, window.innerWidth, window.innerHeight);
  }

  _showEntryOverlay() {
    this.hud.showPause(true);
    this.hud.helpOverlay.classList.add("hidden");
    const card = this.hud.pauseOverlay.querySelector(".modal");
    if (!this.started) {
      card.querySelector("h2").textContent = "准备进入战场";
      card.querySelector("p").textContent = "点击继续并锁定鼠标；若浏览器拦截鼠标锁定，点击下方“兼容模式进入”，或直接按 B。";
      card.querySelector("#resume-btn").childNodes[0].textContent = "进入战斗 ";
    } else {
      card.querySelector("h2").textContent = "战斗暂停";
      card.querySelector("p").textContent = "鼠标已释放。继续战斗将重新锁定视角；兼容模式下可直接继续，或按 B。";
      card.querySelector("#resume-btn").childNodes[0].textContent = "继续战斗 ";
    }
  }

  resume() {
    this.audio.unlock();
    if (this.fallbackMode) {
      this.paused = false;
      this.hud.showPause(false);
      return;
    }
    this.input.requestLock();
  }

  enterFallback() {
    this.audio.unlock();
    this.fallbackMode = true;
    this.input.allowUnlockedLook = true;
    this.paused = false;
    this.hud.showPause(false);
    this.hud.helpOverlay.classList.add("hidden");
    if (!this.started) this._onFirstLock();
    this.hud.message("兼容模式", "鼠标未锁定：移动鼠标观察，左键开火，Esc 暂停", "warn", 4200);
  }

  pause() {
    if (this.ended || this.disposed) return;
    if (this.input.locked) {
      this.input.exitLock();
    } else {
      this.paused = true;
      this.input.clear();
      this._showEntryOverlay();
    }
  }

  requestRespawn() {
    if (!this.playerWaiting || this.playerRespawnTimer > 0) return;
    this._respawnPlayer();
  }

  /** Draw interpolated remote players from the room server. */
  _updateNetPeers() {
    const net = this.net;
    if (!net) return;
    const sample = net.sampleWorld ? net.sampleWorld() : null;
    if (!sample) return;
    const seen = new Set();
    for (const p of sample) {
      if (p.id === net.localId || !p.alive) continue;
      seen.add(p.id);
      let entry = this.netPeers.get(p.id);
      if (!entry) {
        const def = getVehicle(p.vehicle || "t34-85");
        const model = buildVehicleModel(def);
        const group = new THREE.Group();
        group.add(model);
        this.scene.add(group);
        entry = { mesh: group, name: p.name || ("玩家" + p.id), vehicle: def, target: new THREE.Vector3(p.x, p.y, p.z), yaw: p.yaw || 0 };
        // Smooth start position so the peer doesn't pop from the origin.
        group.position.set(p.x, p.y, p.z);
        entry.mesh.position.set(p.x, p.y, p.z);
        this.netPeers.set(p.id, entry);
      }
      entry.target.set(p.x, p.y, p.z);
      entry.yaw = p.yaw || 0;
      // Interpolate with a little smoothing so 20 Hz snapshots feel smooth.
      const k = 1 - Math.exp(-10 * (1 / 60));
      entry.mesh.position.lerp(entry.target, k);
      entry.mesh.rotation.y = entry.yaw;
      entry.name = p.name || entry.name;
    }
    for (const [id, entry] of this.netPeers) {
      if (!seen.has(id)) {
        this.scene.remove(entry.mesh);
        this.netPeers.delete(id);
      }
    }
  }

  /* ------------------------------- loop -------------------------------- */
  _loop(now) {
    if (this.disposed) return;
    this._raf = requestAnimationFrame((t) => this._loop(t));
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    this.time += dt;

    if (this.net && this.net.connected) {
      this.net.pump(performance.now());
    }
    if (!this.paused && !this.ended) {
      this._update(dt);
    } else if (this.ended) {
      this._updateEnded(dt);
    }

    this.pipeline.render(this.scene, this.camera);
  }

  _update(dt) {
    this.elapsed += dt;
    this.timeLeft = Math.max(0, this.timeLeft - dt);

    this._updatePlayer(dt);
    this.input.endFrame();
    for (const record of this.botRecords) {
      if (record.vehicle?.alive && record.ai) record.ai.update(dt);
    }
    // Wreck physics for destroyed planes (player + bots): they keep falling,
    // spinning, burning and trigger the ground-impact explosion in _updateCrash.
    for (const v of this.vehicles) {
      if (v.def.type === "plane" && !v.alive) {
        v.update(dt, {});
        if (v === this.player) this._updateCamera(dt);
      }
    }
    this._resolveVehicleCollisions(dt);
    for (const aa of this.aaGuns) aa.update(dt);
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      if (!p.dead) p.update(dt);
    }
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i];
      if (!m.dead) m.update(dt);
    }
    for (let i = this.nukes.length - 1; i >= 0; i--) {
      const n = this.nukes[i];
      if (n.dead) { this.nukes.splice(i, 1); continue; }
      n.update(dt);
    }
    for (let i = this.flares.length - 1; i >= 0; i--) {
      const f = this.flares[i];
      if (f.dead) { this.flares.splice(i, 1); continue; }
      f.update(dt);
    }
    this._updateCapture(dt);
    this._updateRespawns(dt);
    this._updateResupply(dt);
    this._updateMissileWarning(dt);
    this._updatePlaneRearm(dt);
    this.hud.setNukeFlash?.(this.effects.nukeFlash);
    this._updateNukePrompt();
    this._updateCleanup();
    if (this.player) this.world.follow(this.player.position.x, this.player.position.z);
    this.world.update(dt);
    this.effects.update(dt, this.camera);
    this._updateAircraftDebris(dt);
    this._updateNetPeers();
    this.hud.update(this, dt);

    this._checkBattleEnd();
  }

  _updateEnded(dt) {
    this.world.update(dt);
    this.effects.update(dt, this.camera);
    // Slow cinematic orbit over the battlefield.
    if (this.player) {
      const c = this.player.getCenter(this._tmp);
      const a = this.time * 0.06;
      this.camera.position.set(c.x + Math.sin(a) * 26, c.y + 16, c.z + Math.cos(a) * 26);
      this.camera.lookAt(c);
    }
  }

  _updatePlayer(dt) {
    const p = this.player;
    if (!p) return;

    if (this.playerWaiting) {
      if (this.deathCinematic > 0) {
        // The orbit clock starts on impact, not at missile detonation.
        if (!p.crashImpactDone) return;
        this.deathCinematic = Math.max(0, this.deathCinematic - dt);
        if (this.deathCinematic <= 0) {
          this.hud.showDeath(this.deathInfo || { killer: "战场", score: this.stats.score });
          this.hud.updateRespawn(this.playerRespawnTimer, 5, false);
          this.hud.message("重新部署", "按 Enter 或等待倒计时结束", "info", 2000);
        }
        return;
      }
      this.playerRespawnTimer = Math.max(0, this.playerRespawnTimer - dt);
      if (this.playerRespawnTimer <= 0) {
        this._respawnPlayer();
      } else {
        this.hud.updateRespawn(this.playerRespawnTimer, 5, false);
      }
      if (p.def.type !== "plane") this._updateCamera(dt);
      return;
    }

    if (!p.alive) {
      this._updateCamera(dt);
      return;
    }

    const input = this.input;
    const mouse = input.consumeMouseDelta();
    const isPlane = p.def.type === "plane";

    if (isPlane) {
      // Ctrl+F: free orbit camera + keyboard flight (mouse orbits the plane).
      const ctrlNow = input.key("ControlLeft") || input.key("ControlRight");
      if (ctrlNow && input.pressed("KeyF")) this.toggleFreeLook();

      if (!this.planeGuideActive) {
        const f = p.forward(new THREE.Vector3());
        this.planeGuideYaw = Math.atan2(f.x, f.z);
        this.planeGuidePitch = p.pitchAngle;
        this.planeGuideActive = true;
      }
      if (this.freeLook) {
        // Mouse orbits the camera around the aircraft; the plane is flown by
        // the keyboard, so the two never fight.
        this.freeYaw = wrapAngle(this.freeYaw - mouse.x * 0.0026);
        this.freePitch = clamp(this.freePitch - mouse.y * 0.0022, -0.5, 1.4);
        const wh = input.consumeWheel();
        if (wh) this.freeDist = clamp(this.freeDist * (wh > 0 ? 0.9 : 1.1), 11, 150);
      } else if (input.locked || input.allowUnlockedLook) {
        // Yaw/elevation accumulation.  Past +90 deg the elevation keeps
        // increasing (sin stops growing, cos turns negative), so the guide
        // direction flips to the other side of vertical and the aircraft
        // pitches OVER THE TOP in a vertical loop — it must not be steered
        // around the camera axes (that made it circle around the vertical
        // axis instead of flipping over).  Only wrap at +/-180 deg, where the
        // spherical parametrisation repeats the same direction.
        this.planeGuideYaw = wrapAngle(this.planeGuideYaw - mouse.x * 0.0022);
        this.planeGuidePitch -= mouse.y * 0.0022;
        if (this.planeGuidePitch > Math.PI) this.planeGuidePitch -= Math.PI * 2;
        else if (this.planeGuidePitch < -Math.PI) this.planeGuidePitch += Math.PI * 2;
      }
      // Arrow keys: keyboard flight.  ←/→ turn (yaw via the guide), ↑/↓ pitch.
      // Always active; in free-look mode it is the only way to steer the plane.
      const arrowTurn = (input.key("ArrowLeft") ? 1 : 0) - (input.key("ArrowRight") ? 1 : 0);
      const arrowPitch = (input.key("ArrowUp") ? 1 : 0) - (input.key("ArrowDown") ? 1 : 0);
      if (arrowTurn) this.planeGuideYaw = wrapAngle(this.planeGuideYaw + arrowTurn * 1.25 * dt);
      if (arrowPitch) {
        this.planeGuidePitch = clamp(this.planeGuidePitch + arrowPitch * 0.95 * dt, -Math.PI + 0.03, Math.PI - 0.03);
      }
      this._arrowTurn = arrowTurn;
      // A / D is the roll axis: bank the airframe left/right without changing
      // where the nose points.  Positive ctrlRoll = D = roll right.  In free
      // look, ←/→ also adds a coordinated bank so keyboard turns look natural.
      const roll = clamp(
        (input.key("KeyD") ? 1 : 0) - (input.key("KeyA") ? 1 : 0) + (this.freeLook ? -arrowTurn * 0.6 : 0),
        -1, 1
      );
      this.planeGuide.set(
        Math.sin(this.planeGuideYaw) * Math.cos(this.planeGuidePitch),
        Math.sin(this.planeGuidePitch),
        Math.cos(this.planeGuideYaw) * Math.cos(this.planeGuidePitch)
      ).normalize();
      p.setGuideDirection(this.planeGuide);

      if (input.key("KeyC")) p.releaseFlare();
      const throttleDelta = (input.key("KeyW") ? 1 : 0) - (input.key("KeyS") ? 1 : 0);
      const controls = {
        throttleDelta,
        roll,
        boost: input.key("ShiftLeft") || input.key("ShiftRight"),
        fire: input.mouseDown(0),
        bomb: input.pressed("Space"),
        fireMissile: false
      };
      const ctrlHeld = input.key("ControlLeft") || input.key("ControlRight");
      const altHeld = input.key("AltLeft") || input.key("AltRight");
      const ctrlPressed = input.pressed("ControlLeft") || input.pressed("ControlRight");
      const altPressed = input.pressed("AltLeft") || input.pressed("AltRight");
      // Ctrl+Alt: unlock / lock the missiles.
      if ((ctrlHeld && altPressed) || (altHeld && ctrlPressed)) p.toggleMissileUnlock();
      // G: dogfight mode — side bays open, PL-10s extend, doors close.
      if (input.pressed("KeyG")) p.toggleDogfightMode();
      // Ctrl+U: toggle the angle-of-attack limiter.
      if (ctrlHeld && input.pressed("KeyU")) p.toggleAoALimiter();
      if (p.hasMissiles) {
        if (input.pressed("Digit1")) p.selectMissile(0);
        if (input.pressed("Digit2")) p.selectMissile(1);
        if (input.pressed("Digit3")) p.selectMissile(2);
        if (input.pressed("Digit4")) p.selectMissile(3);
        // Ctrl+X fires; R is kept as an alternative for the same action.
        controls.fireMissile = (ctrlHeld && input.pressed("KeyX")) || input.pressed("KeyR");
      }
      p.setAimPoint(p.position.clone().addScaledVector(this.planeGuide, 900));
      if (this.net && this.net.connected) {
        this.net.sendInput({
          w: input.key("KeyW"), s: input.key("KeyS"), a: input.key("KeyA"), d: input.key("KeyD")
        }, this.planeGuideYaw, this.planeGuidePitch, dt);
      }
      p.update(dt, controls);
      this.zoom = false;
      this._updateCamera(dt);
      this.gunPrediction = null;
      this.aimAssistTarget = null;
      this.audio.updateEngine("plane", p.throttle, clamp(p.speed / p.def.plane.maxSpeed, 0, 1), p.alive);
    } else {
      if (input.locked || input.allowUnlockedLook) {
        this.camYaw = wrapAngle(this.camYaw - mouse.x * 0.0024);
        this.camPitch = clamp(this.camPitch - mouse.y * 0.0018, -0.38, 0.26);
      }
      this.zoom = input.mouseDown(2) || input.key("ShiftLeft");
      const throttle = (input.key("KeyW") ? 1 : 0) - (input.key("KeyS") ? 1 : 0);
      // A is screen-left, D is screen-right. With our +Z forward convention,
      // increasing the heading yaws toward +X, which is visually left.
      const steer = (input.key("KeyA") ? 1 : 0) - (input.key("KeyD") ? 1 : 0);
      // The turret always follows the reticle: where the crosshair lands on
      // the terrain (or on a vehicle) is the aim point.  There is no "lock"
      // that freezes the turret — moving the crosshair to another tank simply
      // moves the aim point there.
      const assist = this._acquireAimAssist(p);
      this.aimAssistTarget = assist;
      const sight = this._computeAimPoint(this.zoom ? 1200 : 900);
      // The turret points exactly where the crosshair sits; the gun is not
      // auto-elevated, so the impact marker shows the real (lower) fall of
      // shot and the player lifts the crosshair until it covers the target.
      p.aimAssist = !!assist;
      p.setAimPoint(sight.point.clone());
      if (input.pressed("Digit1")) p.selectAmmo(0);
      if (input.pressed("Digit2")) p.selectAmmo(1);
      if (input.pressed("Digit3")) p.selectAmmo(2);
      if (input.pressed("KeyN") && this.stats.score >= this.NUKE_COST && p.def.type !== "plane") {
        this.switchToNukePlane();
        return;
      }
      const controls = {
        throttle,
        steer,
        fireMain: input.mouseDown(0),
        fireMg: input.key("KeyF")
      };
      if (this.net && this.net.connected) {
        this.net.sendInput({
          w: input.key("KeyW"), s: input.key("KeyS"), a: input.key("KeyA"), d: input.key("KeyD")
        }, this.camYaw, this.camPitch, dt);
      }
      p.update(dt, controls);
      if (p.def.type === "spaag") this.gunPrediction = null;
      else this._updateGunPrediction(p);
      this._updateCamera(dt);
      this.audio.updateEngine("tank", throttle, clamp(Math.abs(p.speed) / p.def.mobility.maxSpeed, 0, 1), p.alive);
    }
    this.input.consumeWheel();
  }

  /** Soft aim-assist: snap to a tank near the reticle, with hysteresis + LOS. */
  _acquireAimAssist(player) {
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const isValid = (v, maxAngle) => {
      if (!v?.alive || v.team === player.team || v.def.type !== "tank") return false;
      const center = v.getCenter(new THREE.Vector3());
      const to = center.clone().sub(this.camera.position);
      const dist = to.length();
      if (dist > 760) return false;
      to.normalize();
      if (dir.dot(to) < Math.cos(maxAngle)) return false;
      return this._lineOfSight(this.camera.position, center);
    };
    if (isValid(this.aimAssistTarget, 0.22)) return this.aimAssistTarget;

    let best = null;
    let bestAngle = 0.09;
    for (const v of this.vehicles) {
      if (!v.alive || v.team === player.team || v.def.type !== "tank") continue;
      const center = v.getCenter(new THREE.Vector3());
      const to = center.clone().sub(this.camera.position);
      const dist = to.length();
      if (dist > 760) continue;
      to.normalize();
      const angle = Math.acos(clamp(dir.dot(to), -1, 1));
      if (angle < bestAngle && this._lineOfSight(this.camera.position, center)) {
        bestAngle = angle;
        best = v;
      }
    }
    return best;
  }

  _lineOfSight(from, to) {
    const steps = 10;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = from.x + (to.x - from.x) * t;
      const y = from.y + (to.y - from.y) * t;
      const z = from.z + (to.z - from.z) * t;
      if (this.world.heightAt(x, z) > y + 0.15) return false;
    }
    return true;
  }

  /** Separate overlapping tanks and transfer momentum for ramming/pushing. */
  _resolveVehicleCollisions(dt) {
    const tanks = this.vehicles.filter(v => v.alive && v.def.type === "tank");
    for (let i = 0; i < tanks.length; i++) {
      for (let j = i + 1; j < tanks.length; j++) {
        const a = tanks[i], b = tanks[j];
        const dx = b.position.x - a.position.x;
        const dz = b.position.z - a.position.z;
        const dist = Math.hypot(dx, dz);
        const minDist = a.collisionRadius + b.collisionRadius;
        if (dist >= minDist || dist < 0.0001) continue;

        const nx = dx / dist;
        const nz = dz / dist;
        const overlap = minDist - dist;
        const massA = Math.max(500, a.def.structure);
        const massB = Math.max(500, b.def.structure);
        const sum = massA + massB;
        const moveA = overlap * (massB / sum);
        const moveB = overlap * (massA / sum);
        a.position.x -= nx * moveA;
        a.position.z -= nz * moveA;
        b.position.x += nx * moveB;
        b.position.z += nz * moveB;
        this.world.resolveCollision(a.position, a.collisionRadius);
        this.world.resolveCollision(b.position, b.collisionRadius);
        a.position.y = this.world.heightAt(a.position.x, a.position.z);
        b.position.y = this.world.heightAt(b.position.x, b.position.z);

        const rel = (a.velocity.x - b.velocity.x) * nx + (a.velocity.z - b.velocity.z) * nz;
        if (rel > 0.8) {
          const impulse = Math.min(18, rel);
          b.pushVelocity.x += nx * impulse * (massA / sum) * 0.9;
          b.pushVelocity.z += nz * impulse * (massA / sum) * 0.9;
          a.pushVelocity.x -= nx * impulse * (massB / sum) * 0.55;
          a.pushVelocity.z -= nz * impulse * (massB / sum) * 0.55;
          // Only penalise speed on the initial impact, otherwise continuous
          // throttle contact would stop the pushing tank almost immediately.
          if (this.time - this.lastRamSound > 0.28) {
            this.lastRamSound = this.time;
            a.speed *= 0.82;
            b.speed *= 0.92;
            const mid = new THREE.Vector3((a.position.x + b.position.x) / 2, a.position.y + 1.0, (a.position.z + b.position.z) / 2);
            this.effects.sparks(mid, 5, 0xe0c98b);
            this.audio.collision(this.volumeAt(mid) * Math.min(1, rel / 8));
            if ((a.isPlayer || b.isPlayer)) this.effects._shake = Math.max(this.effects._shake || 0, 0.45);
          }
        }
      }
    }
  }

  /**
   * Simulate the currently loaded shell until it hits terrain or a vehicle.
   * Used both for the impact marker and for the armour preview.
   */
  _updateGunPrediction(player) {
    if (!player.alive || player.def.type !== "tank" || !player.currentAmmo || player.ammo <= 0) {
      this.gunPrediction = null;
      return;
    }
    const ammo = player.currentAmmo;
    const origin = player.muzzleWorld(new THREE.Vector3());
    // Use the same fire-control direction the gun will actually use, so the
    // marker and the shell agree (including lead and drop compensation).
    // Always simulate the actual barrel axis: the marker is where the gun is
    // really pointing, not where the crosshair wishfully points.
    const dir = player.barrelDirection(new THREE.Vector3());
    const pos = origin.clone();
    const prev = new THREE.Vector3();
    const velocity = dir.clone().multiplyScalar(ammo.velocity);
    const dt = 0.012;
    let hitPoint = null;
    let target = null;
    let distance = 0;

    for (let t = 0; t < 4.2; t += dt) {
      prev.copy(pos);
      velocity.y -= 9.81 * dt;
      pos.addScaledVector(velocity, dt);

      let closestT = 2;
      let closest = null;
      for (const v of this.vehicles) {
        if (!v.alive || v === player) continue;
        const tHit = segmentSphere(prev, pos, v.getCenter(this._tmp2), v.hitRadius * 1.03);
        if (tHit >= 0 && tHit < closestT) {
          closestT = tHit;
          closest = v;
        }
      }
      if (closest) {
        hitPoint = prev.clone().lerp(pos, closestT);
        target = closest;
        distance = origin.distanceTo(hitPoint);
        break;
      }

      const ground = this.world.heightAt(pos.x, pos.z);
      if (pos.y <= ground) {
        hitPoint = pos.clone();
        hitPoint.y = ground + 0.06;
        distance = origin.distanceTo(hitPoint);
        break;
      }
      if (Math.hypot(pos.x, pos.z) > 900 || pos.y > 700) break;
    }

    if (!hitPoint) {
      this.gunPrediction = null;
      return;
    }
    let armor = null;
    if (target?.def.type === "tank" && target.team !== player.team) {
      armor = target.previewArmor(hitPoint, velocity.clone().normalize(), ammo, distance);
    }
    this.gunPrediction = {
      point: hitPoint,
      target,
      armor,
      distance,
      ammo,
      he: !!ammo.he,
      direction: velocity.clone().normalize(),
      aimAssist: !!target,
      aligned: player.aimError < 0.02
    };
  }

  _computeAimPoint(maxDist = 900) {
    if (!this.player) return { point: new THREE.Vector3(), target: null };
    this.camera.getWorldDirection(this._tmp);
    const origin = this.camera.position;
    let terrainT = maxDist;
    let prevT = 0;
    for (let t = 3; t < maxDist; t += t < 120 ? 1.6 : 3.2) {
      const x = origin.x + this._tmp.x * t;
      const y = origin.y + this._tmp.y * t;
      const z = origin.z + this._tmp.z * t;
      if (y <= this.world.heightAt(x, z)) {
        // Refine the crossing.
        let lo = prevT, hi = t;
        for (let j = 0; j < 6; j++) {
          const mid = (lo + hi) / 2;
          const mx = origin.x + this._tmp.x * mid;
          const my = origin.y + this._tmp.y * mid;
          const mz = origin.z + this._tmp.z * mid;
          if (my <= this.world.heightAt(mx, mz)) hi = mid; else lo = mid;
        }
        terrainT = hi;
        break;
      }
      prevT = t;
    }

    let vehicleT = Infinity;
    let target = null;
    for (const v of this.vehicles) {
      if (!v.alive || v === this.player) continue;
      const center = v.getCenter(this._tmp2);
      const hit = raySphere(origin, this._tmp, center, v.hitRadius * 1.15);
      if (hit > 0 && hit < vehicleT && hit < terrainT) {
        vehicleT = hit;
        target = v;
      }
    }
    const t = Math.min(terrainT, vehicleT);
    return {
      point: origin.clone().addScaledVector(this._tmp, t),
      target,
      distance: t
    };
  }

  _updateCamera(dt) {
    const p = this.player;
    if (!p) return;
    if (p.def.type === "plane") {
      this._updatePlaneCamera(dt, p);
    } else {
      this._updateTankCamera(dt, p);
    }
    this.camera.getWorldDirection(this._tmp);
    this.viewYaw = Math.atan2(this._tmp.x, this._tmp.z);
    if (this.cameraKick > 0.0001) {
      this.camera.rotateX(this.cameraKick);
      this.cameraKick = damp(this.cameraKick, 0, 7, dt);
    }
    const shake = this.effects.consumeShake();
    if (shake > 0.005) {
      this.camera.rotateX((Math.random() - 0.5) * shake * 0.03);
      this.camera.rotateY((Math.random() - 0.5) * shake * 0.03);
    }
  }

  onPlayerFired(player) {
    if (player !== this.player) return;
    this.cameraKick = Math.min(0.13, this.cameraKick + 0.075);
    this.effects._shake = Math.max(this.effects._shake || 0, 0.8);
  }

  _updateTankCamera(dt, p) {
    const zoom = this.zoom;
    // Camera yaw is world-absolute: turning the hull does not yank the view,
    // and the turret can keep tracking the aim point.
    const yaw = this.camYaw;
    const pitch = this.camPitch;
    const pivot = this._tmp.set(p.position.x, p.position.y + 2.05, p.position.z);
    const horizontal = this._tmp2.set(Math.sin(yaw), 0, Math.cos(yaw));
    // Pull the chase camera back for long vehicles (the HQ-19 is 11 m).
    const sizeFactor = clamp((p.def.dims?.length || 7.6) / 7.6, 1, 1.45);
    const dist = (zoom ? 3.2 : 13.2) * sizeFactor;
    const height = (zoom ? 1.5 : 4.6) * sizeFactor;
    const desired = new THREE.Vector3(
      pivot.x - horizontal.x * dist,
      pivot.y + height,
      pivot.z - horizontal.z * dist
    );
    const ground = this.world.heightAt(desired.x, desired.z);
    if (desired.y < ground + 1.1) desired.y = ground + 1.1;

    const lookDir = new THREE.Vector3(
      Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      Math.cos(yaw) * Math.cos(pitch)
    );
    const look = pivot.clone().addScaledVector(lookDir, zoom ? 700 : 90);

    if (!this.camInit) {
      this.camera.position.copy(desired);
      this.camLook.copy(look);
      this.camInit = true;
    } else {
      dampVec(this.camera.position, desired, 10, dt);
      dampVec(this.camLook, look, 12, dt);
    }
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.camLook);

    const targetFov = zoom ? 25 : 64;
    this.camera.fov = damp(this.camera.fov, targetFov, 9, dt);
    this.camera.updateProjectionMatrix();
  }

  /** Ctrl+F: orbit camera around the plane; the keyboard flies the aircraft. */
  toggleFreeLook() {
    const on = !this.freeLook;
    if (on) {
      const p = this.player;
      if (p) {
        const dx = this.camera.position.x - p.position.x;
        const dy = this.camera.position.y - p.position.y;
        const dz = this.camera.position.z - p.position.z;
        const d = Math.hypot(dx, dy, dz);
        if (d > 2) {
          this.freeYaw = Math.atan2(dx, dz);
          this.freePitch = Math.asin(clamp(dy / d, -1, 1));
          this.freeDist = clamp(d * 1.15, 18, 70);
        }
      }
    }
    this.freeLook = on;
    this.camInit = false;
    this.hud.message(on ? "自由视角" : "追尾视角",
      on ? "鼠标绕机身旋转 · 滚轮缩放 · ←→ 转弯 ↑↓ 俯仰 · Ctrl+F 退出" : "回到机尾后方",
      "info", 2200);
    this.audio?.ui?.();
    return on;
  }

  _updateFreeOrbitCamera(dt, p) {
    const cp = Math.cos(this.freePitch);
    const desired = new THREE.Vector3(
      p.position.x + Math.sin(this.freeYaw) * cp * this.freeDist,
      p.position.y + 0.6 + Math.sin(this.freePitch) * this.freeDist,
      p.position.z + Math.cos(this.freeYaw) * cp * this.freeDist
    );
    const minY = this.world.heightAt(desired.x, desired.z) + 2.2;
    if (desired.y < minY) desired.y = minY;
    const look = new THREE.Vector3(p.position.x, p.position.y + 0.8, p.position.z);
    if (!this.camInit) {
      this.camera.position.copy(desired);
      this.camLook.copy(look);
      this.camInit = true;
    } else {
      dampVec(this.camera.position, desired, 11, dt);
      dampVec(this.camLook, look, 13, dt);
    }
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.camLook);
    this.camera.fov = damp(this.camera.fov, 56, 6, dt);
    this.camera.updateProjectionMatrix();
  }

  _updatePlaneCamera(dt, p) {
    if (!p.alive) {
      const c = p.position;
      const angle = this.deathOrbitBase + (1 - (this.deathCinematic / 2.4) ** 3) * Math.PI / 6;
      const radius = 30 - 6 * Math.min(1, p.crashTimer / 1.5);
      const x = c.x + Math.sin(angle) * radius, z = c.z + Math.cos(angle) * radius;
      this.camera.position.set(x, Math.max(c.y + 9, this.world.heightAt(x, z) + 5), z);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(c);
      this.camera.fov = damp(this.camera.fov, 60, 4, dt);
      this.camera.updateProjectionMatrix();
      return;
    }
    if (this.freeLook) {
      this._updateFreeOrbitCamera(dt, p);
      return;
    }
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(p.object.quaternion).normalize();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(p.object.quaternion).normalize();
    // Horizon-stabilised up reference perpendicular to the nose.  For a level
    // or pitching aircraft this equals `up`; unlike `up` it does not roll with
    // A/D.  Use it for the chase offset and look target so a roll spins the
    // airframe about its own longitudinal axis while it stays centred on
    // screen, instead of orbiting the aircraft around the middle of the view.
    const upRef = new THREE.Vector3(0, 1, 0).addScaledVector(forward, -forward.y);
    if (upRef.lengthSq() < 0.01) upRef.copy(up);
    upRef.normalize();
    // Near the vertical (steep climbs/loops) fall back to the airframe-blended
    // camera so the established over-the-top steering keeps working; in normal
    // flight the horizon-stabilised reference keeps A/D rolls centred.
    const steep = clamp((Math.abs(forward.y) - 0.55) / 0.4, 0, 1);
    const basis = upRef.clone().lerp(up, steep).normalize();
    // Closer, lower chase camera: 0.62x the old nominal distance.
    const dist = (p.def.plane.chaseDistance || 13.2) * 0.62;
    // Afterburner (throttle > 1.0) only nudges the camera slightly forward.
    const boostPush = clamp((p.throttle - 1) / 0.3, 0, 1) * 1.6;
    const desired = p.position.clone()
      .addScaledVector(forward, -dist + boostPush)
      .addScaledVector(basis, 3.9 * (dist / 13.2));
    const minY = this.world.heightAt(desired.x, desired.z) + 2.2;
    if (desired.y < minY) desired.y = minY;
    const look = p.position.clone().addScaledVector(forward, 52).addScaledVector(basis, 2.1);

    if (!this.camInit) {
      this.camera.position.copy(desired);
      this.camLook.copy(look);
      this.camInit = true;
    } else {
      dampVec(this.camera.position, desired, 9, dt);
      dampVec(this.camLook, look, 11, dt);
    }
    // Horizon-level in normal flight (so the airframe rolls about itself);
    // near vertical blend back toward the airframe-blended camera.
    const desiredUp = upRef.clone().lerp(new THREE.Vector3(0, 1, 0).lerp(up, 0.38), steep).normalize();
    this.camera.up.lerp(desiredUp, 1 - Math.exp(-6 * dt)).normalize();
    this.camera.lookAt(this.camLook);

    const speedRatio = clamp(p.speed / p.def.plane.maxSpeed, 0, 1.2);
    // Keep the FOV almost constant (speed only adds a tiny widening) so the
    // view no longer zooms in/out dramatically when accelerating.
    const targetFov = 64 + speedRatio * 3;
    this.camera.fov = damp(this.camera.fov, targetFov, 2.6, dt);
    this.camera.updateProjectionMatrix();
  }

  getViewYaw() {
    return this.viewYaw;
  }

  /* ----------------------------- projectiles ---------------------------- */
  spawnShell(owner, origin, dir, opts) {
    const p = new Projectile(this, owner, origin, dir, { ...opts, type: "shell" });
    this.projectiles.push(p);
    return p;
  }

  spawnBullet(owner, origin, dir, opts) {
    const p = new Projectile(this, owner, origin, dir, { ...opts, type: "bullet" });
    this.projectiles.push(p);
    return p;
  }

  spawnBomb(owner, origin, dir, opts) {
    const forward = owner.velocity.clone().normalize();
    const pos = origin.clone().addScaledVector(forward, 2.5);
    const p = new Projectile(this, owner, pos, dir, { ...opts, type: "bomb" });
    this.projectiles.push(p);
    return p;
  }

  spawnFlak(owner, origin, dir, opts) {
    const p = new Projectile(this, owner, origin, dir, { ...opts, type: "flak" });
    this.projectiles.push(p);
    return p;
  }

  /**
   * Everyone — player and AI alike — needs the reward score before a tactical
   * nuke can be released.  AI aircraft track their own score in
   * nukeScore (accrued from their kills); red team uses the match score.
   */
  nukeAuthorized(owner) {
    if (!owner) return false;
    if (owner.isPlayer) return this.stats.score >= this.NUKE_COST;
    const teamScore = owner.nukeScore ?? this.teamScore(owner.team);
    return teamScore >= this.NUKE_COST;
  }

  /** Give an AI vehicle reward score (called when it kills something). */
  addBotScore(owner, amount) {
    if (!owner || owner.isPlayer || !amount) return;
    owner.nukeScore = (owner.nukeScore || 0) + amount;
  }

  teamScore(team) {
    if (team === this.team) return this.stats.score;
    let total = 0;
    for (const r of this.botRecords) {
      if (r.team === team && r.vehicle?.alive) total += r.vehicle.nukeScore || 0;
    }
    return total;
  }

  spawnNuke(owner, pos, vel) {
    const nuke = new Nuke(this, owner, pos, vel);
    this.nukes.push(nuke);
    return nuke;
  }

  /** Blast damage: lethal at ground zero, falling off to the edge radius. */
  applyNukeBlast(center, owner) {
    // Tactical scale: lethal core ~250 m, fades out by 800 m.  A Q-5 at
    // 200 m/s clears it in ~4 s, which is enough time to escape safely.
    const R = 800;
    for (const v of this.vehicles) {
      if (!v.alive) continue;
      const d = v.position.distanceTo(center);
      if (d > R) continue;
      const k = 1 - d / R;
      const damage = 5200 * k * k;
      if (damage > 4 && typeof v.receiveBlast === "function") {
        v.receiveBlast(d, R, damage, owner);
      }
      // Shake nearby flying targets.
      if (v !== this.player && typeof v.receiveBlast !== "function") continue;
    }
    // Shockwave kicks the player's camera.
    const p = this.player;
    if (p?.alive) {
      const pd = p.position.distanceTo(center);
      if (pd < R * 1.4) this.effects.addShake?.(1.1 * (1 - pd / (R * 1.4)) + 0.4);
    }
    this.hud.message("核爆！", "冲击波已扩散", "warn", 2600);
  }

  spawnFlare(owner, position, velocity) {
    const flare = new Flare(this, owner, position, velocity);
    this.flares.push(flare);
    return flare;
  }

  spawnMissile(owner, target, missileDef, origin, options = {}) {
    return new Missile(this, owner, target, missileDef, origin, options);
  }

  onProjectileHit(result, target, projectile) {
    if (!result?.hit || !target) return;
    const owner = projectile.owner;
    if (owner?.isPlayer && target.team !== owner.team) {
      if (result.destroyed) {
        this.hud.showHitmarker(true);
        this.hud.showHitMessage("目标击毁", `${target.def.name} · ${target.getZoneLabel?.(result.zone) || ""}`, "kill");
        this.stats.score += 40;
      } else if (result.he) {
        this.hud.showHitmarker(false);
        this.hud.showHitMessage("高爆弹命中", `${target.getZoneLabel?.(result.zone) || ""} · 爆炸伤害`, "pen");
        this.stats.score += 12;
      } else if (result.ricochet) {
        this.hud.showHitmarker(false);
        this.hud.showHitMessage("跳弹", `入射角 ${Math.round(result.impactAngle)}°`, "nopen");
      } else if (result.penetrated) {
        this.hud.showHitmarker(false);
        this.hud.showHitMessage("击穿", `${target.getZoneLabel?.(result.zone) || ""} · 有效装甲 ${result.effectiveArmor}mm`, "pen");
        this.stats.score += 20;
      } else {
        this.hud.showHitmarker(false);
        this.hud.showHitMessage("未击穿", `${target.getZoneLabel?.(result.zone) || ""} · 有效装甲 ${result.effectiveArmor}mm`, "nopen");
        this.stats.score += 4;
      }
    }
    if (target.isPlayer) {
      this.effects._shake = Math.max(this.effects._shake || 0, 0.9);
      this.hud.showDamageDirection(projectile.position, this.player);
      if (result.penetrated) {
        this.hud.setWarning(result.crew ? `乘员受伤：${result.crew}` : `模块受损：${result.module || "车体"}`);
        setTimeout(() => this.hud.setWarning(""), 1200);
      }
    }
  }

  applyBlast(pos, radius, damage, owner) {
    for (const v of this.vehicles) {
      if (!v.alive) continue;
      if (v === owner) continue;
      if (owner && v.team === owner.team) continue;
      const d = pos.distanceTo(v.getCenter(this._tmp));
      if (d <= radius) {
        v.receiveBlast(d, radius, damage, owner);
      }
    }
    for (const aa of this.aaGuns) {
      if (!aa.alive) continue;
      if (owner && aa.team === owner.team) continue;
      if (pos.distanceTo(aa.position) <= radius + 2) {
        this._destroyAA(aa, owner);
      }
    }
    if (owner?.isPlayer && owner.alive) {
      this.hud.showHitmarker(true);
      this.hud.showHitMessage("爆炸命中", "对地打击", "pen");
      this.stats.score += 30;
    }
    const pd = this.player ? pos.distanceTo(this.player.position) : 999;
    this.effects._shake = Math.max(this.effects._shake || 0, clamp(1 - pd / 65, 0, 1.5));
  }

  _destroyAA(aa, owner) {
    if (!aa.alive) return;
    aa.alive = false;
    this.effects.explosion(aa.position.clone().add(new THREE.Vector3(0, 1, 0)), 1.3, true);
    this.audio.explosion(this.volumeAt(aa.position));
    this.scene.remove(aa.group);
    if (owner?.isPlayer) {
      this.stats.score += 80;
      this.hud.addKillFeed("你", "88 mm 防空炮", "blue", "航空炸弹");
      this.hud.message("摧毁防空炮", "+80", "kill", 1600);
    }
  }

  volumeAt(pos) {
    if (!this.player) return 0.6;
    const d = this.player.position.distanceTo(pos);
    return clamp(1 - d / 480, 0.06, 1);
  }

  /* ------------------------------ capture ------------------------------- */
  _updateCapture(dt) {
    if (this.sea) return;
    const cap = MAP.cap;
    let blueIn = 0, redIn = 0;
    for (const v of this.vehicles) {
      if (!v.alive || v.def.type !== "tank") continue;
      if (Math.hypot(v.position.x - cap.x, v.position.z - cap.z) < cap.radius) {
        if (v.team === "blue") blueIn++; else redIn++;
      }
    }
    this.capture.blueIn = blueIn;
    this.capture.redIn = redIn;

    const prevOwner = this.capture.owner;
    if (blueIn > 0 && redIn === 0) {
      this.capture.control = clamp(this.capture.control + this.capture.rate * dt, -100, 100);
    } else if (redIn > 0 && blueIn === 0) {
      this.capture.control = clamp(this.capture.control - this.capture.rate * dt, -100, 100);
    }

    if (this.capture.control >= 100 && this.capture.owner !== "blue") {
      this.capture.owner = "blue";
    } else if (this.capture.control <= -100 && this.capture.owner !== "red") {
      this.capture.owner = "red";
    }

    if (this.capture.owner !== prevOwner) {
      this.world.setFlagOwner(this.capture.owner);
      if (this.capture.owner) {
        const teamName = this.capture.owner === "blue" ? "蓝队" : "红队";
        this.hud.message(`${teamName}占领 A 点`, "占领点开始消耗敌方票数", this.capture.owner === "blue" ? "info" : "warn", 3000);
        this.hud.addKillFeed(`${teamName}`, "占领 A 点", this.capture.owner, "");
      }
    }

    if (this.capture.owner) {
      const enemy = this.capture.owner === "blue" ? "red" : "blue";
      this.teams[enemy].tickets = Math.max(0, this.teams[enemy].tickets - this.capture.bleed * dt);
    }

    if (this.player?.alive && this.player.def.type === "tank") {
      const inCap = Math.hypot(this.player.position.x - cap.x, this.player.position.z - cap.z) < cap.radius;
      if (inCap && blueIn > 0 && redIn === 0) {
        this.stats.capScore += dt * 2;
        this.stats.score += dt * 2;
      }
    }
  }

  /* ------------------------------ respawns ------------------------------ */
  _onPlayerDestroyed(attacker) {
    if (this.playerWaiting) return;
    this.playerWaiting = true;
    this.aimAssistTarget = null;
    this.gunPrediction = null;
    this.playerRespawnTimer = 5;
    this.playerRespawnHold = 0;
    this.stats.deaths++;
    this.audio.stopEngine();
    this.hud.addKillFeed(attacker?.name || "战场", "你", attacker?.team || "red", "击毁");
    this.effects._shake = Math.max(this.effects._shake || 0, 1.4);
    const info = { killer: attacker?.name || "战场", score: this.stats.score };
    const isPlane = this.player?.def.type === "plane";
    if (isPlane) {
      // 2.4 s death cinematic, then the respawn UI.  The pursuit camera has
      // just been looking along the nose, so remember the current bearing to
      // the wreck and sweep it ~30° around during the cinematic.
      this.deathCinematic = 2.4;
      this.deathInfo = info;
      this.deathOrbitBase = Math.atan2(
        this.camera.position.x - this.player.position.x,
        this.camera.position.z - this.player.position.z
      );
      this.hud.message("载具被击毁", "残骸坠落中…", "warn", 2200);
    } else {
      this.hud.showDeath(info);
      this.hud.updateRespawn(5, 5, false);
      this.hud.message("载具被击毁", "5 秒后可重新部署", "warn", 2600);
    }
  }

  /** Show the nuke-reward prompt once the player's score unlocks it. */
  _updateNukePrompt() {
    const p = this.player;
    const show = !!p && p.alive && p.def.type !== "plane" && p.def.id !== "q5" &&
      this.stats.score >= this.NUKE_COST;
    this.hud.setNukePrompt?.(show);
    if (show && !this._nukePromptShown) {
      this._nukePromptShown = true;
      this.hud.message("奖励就绪", `按 N 换乘强五D 投放战术核弹`, "info", 3200);
    }
    if (!show) this._nukePromptShown = false;
  }

  /** Swap the player's current ground vehicle for the Q-5D nuclear strike jet. */
  switchToNukePlane() {
    if (this._switchingToNuke) return false;
    if (this.stats.score < this.NUKE_COST) return false;
    const p = this.player;
    if (!p || !p.alive || p.def.id === "q5") return false;
    this._switchingToNuke = true;
    try {
      const oldPos = p.position.clone();
      // Remove the old vehicle (the player is leaving it).
      this.scene.remove(p.object);
      long: {
        const idx = this.vehicles.indexOf(p);
        if (idx >= 0) this.vehicles.splice(idx, 1);
      }
      p.alive = false;
      p.isPlayer = false;
      const def = getVehicle("q5");
      const rw = this.world.runway;
      const s = rw || MAP.airSpawns.blue;
      const pos = rw
        ? new THREE.Vector3(rw.x, this.world.heightAt(rw.x, rw.z) + clamp((def.plane.length || 10) * 0.14, 1.2, 3.2), rw.z)
        : new THREE.Vector3(s.x + randomRange(-6, 6), s.y, s.z + randomRange(-8, 8));
      const opts = {
        isPlayer: true,
        position: pos,
        heading: s.heading,
        name: p.name,
        instantReload: true
      };
      if (rw) {
        opts.landed = true;
        opts.speed = 0;
        opts.throttle = 0.05;
        opts.landedAt = -10;
      }
      const plane = new Plane(this, def, "blue", opts);
      this.def = def;
      this.player = plane;
      plane.isPlayer = true;
      this.planeGuideYaw = s.heading;
      this.planeGuidePitch = 0;
      this.planeGuideActive = true;
      this.planeGuide.set(Math.sin(s.heading), 0, Math.cos(s.heading));
      plane.setGuideDirection(this.planeGuide);
      this.camInit = false;
      this.camYaw = s.heading;
      this.camPitch = -0.04;
      this.stickPitch = 0;
      this.stickRoll = 0;
      this.cameraKick = 0;
      this.playerWaiting = false;
      this.playerRespawnTimer = 0;
      this.playerRespawnHold = 0;
      this.hud.setMode(def, this.mode);
      this.hud.setWarning(null);
      this.hud.setNukePrompt(false);
      this.hud.message("换乘强五D", "Space 投放战术核弹 · 投完立刻脱离", "warn", 3200);
      this.audio.updateEngine("plane", 0.4, 0, true);
      this._nukePromptShown = false;
      return true;
    } finally {
      this._switchingToNuke = false;
    }
  }

  _respawnPlayer() {
    if (!this.playerWaiting) return;
    this.hud.hideDeath();
    this._nukePromptShown = false;
    this.hud.setNukePrompt(false);
    this.playerWaiting = false;
    this.playerRespawnTimer = 0;
    this.camInit = false;
    this.audio.updateEngine(this.def.type, 0.4, 0, true);
    this._spawnPlayer(false);
    if (this.input.locked) this.audio.init();
  }

  _updateRespawns(dt) {
    for (const record of this.botRecords) {
      if (record.vehicle && !record.vehicle.alive && !record.respawnAt) {
        record.respawnAt = this.elapsed + 12;
      }
      if (record.respawnAt && this.elapsed >= record.respawnAt) {
        if (this.teams[record.team].tickets > 0) this._spawnBot(record);
        else record.respawnAt = 0;
      }
    }
  }

  /** Refill at the home command post after a successful landing. */
  _updatePlaneRearm(dt) {
    const p = this.player;
    if (!p || p.def.type !== "plane") return;
    if (!p.alive || !p.landed) { p.rearmFlag = false; return; }
    const rw = this.world.runway;
    const base = MAP.spawns[p.team];
    const baseX = rw ? rw.x : base.x - 45;
    const baseZ = rw ? rw.z + rw.length * 0.5 : base.z + 8;
    const dist = Math.hypot(p.position.x - baseX, p.position.z - baseZ);
    // The whole runway re-arms on land; any landing back on the carrier deck
    // does the same at sea (the only surface an aircraft can touch down on).
    p.atBase = this.sea ? true : dist < (rw ? rw.length * 0.5 + 12 : 130);
    if (!p.atBase) {
      if (p.isPlayer && !p.baseHinted) {
        p.baseHinted = true;
        this.hud.message("已着陆", "请滑行到跑道中心线区域补给（小地图蓝圈）", "info", 2600);
      }
      return;
    }
    p.baseHinted = false;
    if (p.rearmFlag) return;
    p.rearmFlag = true;
    if (p.def.hardpoints) {
      p.restoreLoadout?.();
    } else if (p.def.missileLoadout) {
      p.missileLoadout = { ...p.def.missileLoadout };
    }
    p.ammo = p.def.plane.ammo;
    p.flares = p.def.plane.flares;
    p.reload = 0;
    if (p.isPlayer) {
      this.hud.message("弹药补给完成", "W 加速滑跑，拉起机头起飞", "info", 2800);
      this.audio.reload();
    }
  }

  /**
   * Incoming-missile alarm for the player aircraft: radar-warning style beeps
   * plus a flashing HUD banner whenever a hostile missile is homing on us.
   */
  _updateMissileWarning(dt) {
    const p = this.player;
    if (!p?.alive) {
      this.missileWarningTimer = 0;
      this.hud.setMissileWarning(null);
      return;
    }
    this.missileWarningTimer = Math.max(0, (this.missileWarningTimer || 0) - dt);
    let nearest = Infinity;
    for (const m of this.missiles) {
      if (m.dead || m.team === p.team) continue;
      if (m.target !== p) continue;
      const d = m.position.distanceTo(p.position);
      if (d < nearest) nearest = d;
    }
    const detectRange = 1600 * Math.max(0.6, p.stealth ?? p.def.plane?.stealth ?? 1);
    if (nearest < detectRange) {
      const urgency = clamp(1 - nearest / detectRange, 0, 1);
      this.hud.setMissileWarning(`⚠ 导弹来袭 · ${Math.round(nearest)} m · C 干扰弹`);
      if (this.missileWarningTimer <= 0) {
        this.missileWarningTimer = urgency > 0.6 ? 0.45 : 0.9;
        this.audio.missileWarning(urgency);
      }
      return;
    }

    // Radar lock by a hostile SAM site: warn before the missile is even fired.
    let radar = null;
    for (const v of this.vehicles) {
      if (v.def.type !== "spaag" || !v.alive || v.team === p.team) continue;
      if (v.lockTarget === p) { radar = v; break; }
    }
    if (radar) {
      this.hud.setMissileWarning(`⚠ 雷达锁定 · ${radar.def.name} · C 干扰弹`);
      if (this.missileWarningTimer <= 0) {
        this.missileWarningTimer = 1.1;
        this.audio.warning();
      }
    } else {
      this.hud.setMissileWarning(null);
    }
  }

  /**
   * Ammunition resupply at the team spawn.  A tank parked inside the supply
   * circle regains main-gun rounds (one every 0.55 s, cycling through the
   * depleted types) and machine-gun ammo.  Bots are topped up automatically so
   * an AI that has fired everything does not sit there as a free kill.
   */
  _updateResupply(dt) {
    // Supply zones: own spawn plus every captured/neutral field outpost.
    const zones = [{ x: MAP.spawns.blue.x, z: MAP.spawns.blue.z, radius: 52 },
                   { x: MAP.spawns.red.x, z: MAP.spawns.red.z, radius: 52 }];
    for (const o of this.world?.outposts || []) zones.push({ x: o.x, z: o.z, radius: 46 });
    for (const v of this.vehicles) {
      if (!v.alive || v.def.type !== "tank") {
        v.inResupply = false;
        continue;
      }
      const inside = zones.some(z => Math.hypot(v.position.x - z.x, v.position.z - z.z) < z.radius);
      v.inResupply = inside;

      if (!inside) {
        v.resupplyTimer = 0;
        v.resupplyNotice = false;
        continue;
      }

      if (!v.isPlayer) {
        let refilled = false;
        for (const type of v.ammoTypes) {
          if (type.count < type.maxCount) { type.count = type.maxCount; refilled = true; }
        }
        if (v.mgAmmo < 1200) { v.mgAmmo = 1200; refilled = true; }
        if (refilled) v.reload = Math.min(v.reload, 0.2);
        continue;
      }

      v.resupplyTimer = (v.resupplyTimer || 0) + dt;
      let gained = 0;
      while (v.resupplyTimer >= 0.55) {
        v.resupplyTimer -= 0.55;
        const type = v.ammoTypes.find(t => t.count < t.maxCount);
        if (!type) break;
        type.count++;
        gained++;
      }
      if (v.mgAmmo < 1200) {
        v.mgAmmo = Math.min(1200, v.mgAmmo + 45 * dt);
        gained++;
      }
      // Keep the selected type valid if it was empty and another has rounds.
      if (v.currentAmmo && v.currentAmmo.count <= 0) {
        const next = v.ammoTypes.findIndex(t => t.count > 0);
        if (next >= 0) v.selectedAmmoIndex = next;
      }

      const full = v.ammoTypes.every(t => t.count >= t.maxCount) && v.mgAmmo >= 1200;
      if (gained > 0 && !v.resupplyNotice) {
        v.resupplyNotice = true;
        this.hud.message("补给中", "停在出生点内，弹药持续恢复", "info", 1600);
      } else if (full && v.resupplyNotice) {
        v.resupplyNotice = false;
        this.hud.message("补给完成", "主炮与机枪弹药已满", "info", 1600);
      }
    }
  }

  /* ---------------------- aircraft debris (severed parts) ----------------- */

  /** Reparent a severed aircraft part to the scene and give it ballistic debris physics. */
  spawnAircraftDebris(group, velocity, opts = {}) {
    if (!group) return;
    this.scene.attach(group);
    group.updateMatrixWorld(true);
    // Split meshes retain the whole aircraft vertex buffer. Bound only the
    // indexed triangles and rotate each fragment about its own centre.
    const box = new THREE.Box3(), point = new THREE.Vector3();
    group.traverse(o => {
      if (!o.isMesh) return;
      const { index, attributes: { position } } = o.geometry;
      for (let i = 0; i < (index || position).count; i++) {
        box.expandByPoint(point.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(o.matrixWorld));
      }
    });
    const center = box.getCenter(new THREE.Vector3());
    const pivot = new THREE.Group();
    pivot.position.copy(center);
    this.scene.add(pivot);
    pivot.attach(group);
    pivot.updateMatrixWorld(true);
    group = pivot;
    const size = box.getSize(new THREE.Vector3()).length();
    group.userData.debris = {
      vel: velocity.clone(),
      spin: new THREE.Vector3(randomRange(-2.6, 2.6), randomRange(-2.0, 2.0), randomRange(-2.8, 2.8)),
      radius: Math.max(2, size * 0.28),
      life: 0, smoke: 0,
      owner: opts.owner || null,
      kind: opts.kind || "part",
      center,
      smokePoints: (opts.smokePoints || []).map(p => pivot.worldToLocal(p.clone())),
      smokeCursor: -1
    };
    this.aircraftDebris.push(group);
  }

  _removeAircraftDebris(index, group) {
    this.aircraftDebris.splice(index, 1);
    this.scene.remove(group);
    group.traverse(o => {
      if (o.isMesh) o.geometry?.dispose?.();
    });
  }

  _updateAircraftDebris(dt) {
    if (!this.aircraftDebris || !this.aircraftDebris.length) return;
    for (let i = this.aircraftDebris.length - 1; i >= 0; i--) {
      const g = this.aircraftDebris[i];
      const d = g.userData.debris;
      if (!d) { this.aircraftDebris.splice(i, 1); continue; }
      d.life += dt;
      // After a water entry the piece stops burning and sinks under buoyant
      // drag. The opaque sea surface hides it; there is no ground explosion.
      if (d.water) {
        d.waterT = (d.waterT || 0) + dt;
        d.vel.x *= Math.exp(-1.35 * dt);
        d.vel.z *= Math.exp(-1.35 * dt);
        d.vel.y += (-2.6 - d.vel.y) * (1 - Math.exp(-1.4 * dt));
        g.position.addScaledVector(d.vel, dt);
        const spinDamp = Math.exp(-1.5 * dt);
        d.spin.x *= spinDamp; d.spin.y *= spinDamp; d.spin.z *= spinDamp;
        g.rotateX(d.spin.x * dt);
        g.rotateY(d.spin.y * dt);
        g.rotateZ(d.spin.z * dt);
        if (d.waterT > 6 || g.position.y < -9) this._removeAircraftDebris(i, g);
        continue;
      }
      // Heavier airframe chunks: keep their inherited forward momentum, but
      // accelerate downward decisively instead of hanging under the explosion.
      d.vel.y -= 36 * dt;
      d.vel.multiplyScalar(Math.exp(-0.08 * dt));
      g.position.addScaledVector(d.vel, dt);
      g.rotateX(d.spin.x * dt);
      g.rotateY(d.spin.y * dt);
      g.rotateZ(d.spin.z * dt);
      const ground = this.world.heightAt(g.position.x, g.position.z);
      const overWater = this.world.isWaterAt?.(g.position.x, g.position.z) ?? false;
      d.smoke -= dt;
      if (d.smoke <= 0) {
        d.smoke = 0.08;
        if (d.smokePoints?.length) {
          d.smokeCursor = (d.smokeCursor + 1) % d.smokePoints.length;
          const worldPos = g.localToWorld(d.smokePoints[d.smokeCursor].clone());
          this.effects.breakSmoke(worldPos, Math.min(1.25, 0.8 + d.radius * 0.03));
          if (Math.random() < 0.12) this.effects.fire(worldPos, 0.9);
        } else {
          this.effects.damageSmoke(g.position, Math.min(1.5, d.radius * 0.25));
        }
      }
      if (overWater && g.position.y <= 1.0) {
        const p = g.position.clone();
        p.y = 0.06;
        const scale = clamp(0.45 + d.radius * 0.22, 0.55, 1.7);
        this.effects.waterSplash(p, scale, Math.abs(d.vel.y));
        this.audio.splash?.(clamp(this.volumeAt(p), 0.12, 0.55));
        d.water = true;
        d.waterT = 0;
        d.vel.x *= 0.25;
        d.vel.z *= 0.25;
        d.vel.y = Math.min(d.vel.y * 0.18, -1.2);
        g.position.y = Math.max(g.position.y, 0.25);
        continue;
      }
      if (g.position.y <= ground + 1.0) {
        const p = g.position.clone();
        p.y = ground + 1.0;
        // Secondary explosion when the severed part hits the ground.
        this.effects.explosion(p, 1.1, true);
        this.audio.explosion(Math.min(1, this.volumeAt(p)));
        this.applyBlast(p, 36, 520, d.owner);
        this._removeAircraftDebris(i, g);
        continue;
      }
    }
  }

  _updateCleanup() {
    for (let i = this.wrecks.length - 1; i >= 0; i--) {
      const w = this.wrecks[i];
      if (this.elapsed >= w.at) {
        if (w.vehicle !== this.player) w.vehicle.dispose();
        this.wrecks.splice(i, 1);
      }
    }
  }

  onVehicleDestroyed(victim, attacker) {
    // The naval mission progress stays in the player's hands. A wingman may
    // shoot down enemies and draw fire, but only the player's own kills and
    // deaths move tickets; otherwise AI-vs-AI can end the sortie before the
    // player has even left the deck.
    const decisive = !this.sea || victim.isPlayer || attacker?.isPlayer;
    if (decisive) this.teams[victim.team].tickets = Math.max(0, this.teams[victim.team].tickets - 65);
    this.wrecks.push({ vehicle: victim, at: this.elapsed + 34 });
    if (victim.isPlayer) {
      this._onPlayerDestroyed(attacker);
    } else if (attacker?.isPlayer) {
      this.stats.kills++;
      this.stats.score += 200;
      this.hud.addKillFeed("你", victim.name, "blue", "击毁");
      this.hud.message("击毁敌方载具", "+200", "kill", 1800);
    } else {
      this.addBotScore(attacker, 200);
      this.hud.addKillFeed(attacker?.name || "战场", victim.name, attacker?.team || "neutral", "");
    }
    const record = this.botRecords.find(r => r.vehicle === victim);
    if (record && !record.respawnAt) record.respawnAt = this.elapsed + 12;
  }

  _checkBattleEnd() {
    if (this.ended) return;
    if (this.timeLeft <= 0 || this.teams.blue.tickets <= 0 || this.teams.red.tickets <= 0) {
      this._endBattle();
    }
  }

  _endBattle() {
    if (this.ended) return;
    this.ended = true;
    this.playerWaiting = false;
    this.hud.hideDeath();
    this.hud.showPause(false);
    this.hud.setWarning(null);
    this.audio.stopEngine();
    this.input.exitLock();
    const victory = this.teams.blue.tickets > this.teams.red.tickets || this.teams.red.tickets <= 0;
    const data = {
      victory,
      kills: this.stats.kills,
      assists: this.stats.assists,
      capScore: Math.round(this.stats.capScore),
      score: Math.round(this.stats.score)
    };
    this.hud.showResult(data);
  }

  /* ------------------------------- cleanup ------------------------------ */
  quit() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this._raf);
    window.removeEventListener("keydown", this._onKey);
    window.removeEventListener("resize", this._resize);
    window.removeEventListener("pointerdown", this._unlockAudio);
    window.removeEventListener("keydown", this._unlockAudio);
    this.input.dispose();
    this.audio.dispose();
    this.hud.hide();
    this.hud.hideOverlays();
    this.scene.traverse(o => {
      if (o.geometry) o.geometry.dispose?.();
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach(m => {
          if (m.map) m.map.dispose?.();
          m.dispose?.();
        });
      }
    });
    this.pipeline?.dispose?.();
    this.renderer.dispose();
    if (window.__ironGame === this) delete window.__ironGame;
    this.onExit?.();
  }
}
