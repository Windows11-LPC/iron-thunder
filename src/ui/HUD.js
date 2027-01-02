import * as THREE from "three";
import { MAP, MISSILES, MISSILE_ORDER } from "../data/vehicles.js";
import { clamp, formatTime, deg, wrapAngle } from "../core/Utils.js";

const $ = id => document.getElementById(id);

export class HUD {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.root = $("hud");
    this.blueTickets = $("blue-tickets");
    this.redTickets = $("red-tickets");
    this.timer = $("battle-timer");
    this.capLabel = $("cap-label");
    this.capStatus = $("cap-status");
    this.capFill = $("cap-fill");
    this.killFeed = $("kill-feed");
    this.markers = $("target-markers");
    this.minimap = $("minimap");
    this.minimapCtx = this.minimap.getContext("2d");
    this.compass = $("compass");
    this.compassCtx = this.compass.getContext("2d");
    this.hitmarker = $("hitmarker");
    this.hitMessage = $("hit-message");
    this.centerMessage = $("center-message");
    this.damageDirection = $("damage-direction");
    this.impactMarker = $("impact-marker");
    this.impactDist = $("impact-dist");
    this.impactVerdict = $("impact-verdict");
    this.impactDetail = $("impact-detail");
    this.reloadCircle = $("reload-circle");
    this.lockWarning = $("lock-warning");
    this.missileWarning = $("missile-warning");
    this.nukeFlash = $("nuke-flash");
    this.nukePrompt = $("nuke-prompt");
    this.radarPanel = $("radar-panel");
    this.guideMarker = $("guide-marker");
    this.noseMarker = $("nose-marker");
    this.planeHorizon = $("plane-horizon");
    this.helpOverlay = $("help-overlay");
    this.pauseOverlay = $("pause-overlay");
    this.deathOverlay = $("death-overlay");
    this.resultOverlay = $("result-overlay");
    this.loadingOverlay = $("loading-overlay");
    this.audioBtn = $("audio-btn");
    this.helpBtn = $("help-btn");
    this.pauseBtn = $("pause-btn");
    this.planeMode = false;
    this.vehicleDef = null;
    this.markerPool = [];
    this.markerEls = new Map();
    this._time = 0;
    this._last = {};
    this._dmgTimer = 0;
    this._hitTimer = 0;
    this._killTimers = [];

    this._bind();
  }

  _bind() {
    $("resume-btn").addEventListener("click", () => this.handlers.onResume?.());
    $("fallback-btn").addEventListener("click", () => this.handlers.onFallback?.());
    $("quit-btn").addEventListener("click", () => this.handlers.onQuit?.());
    $("respawn-btn").addEventListener("click", () => this.handlers.onRespawn?.());
    $("result-back-btn").addEventListener("click", () => this.handlers.onQuit?.());
    $("help-close").addEventListener("click", () => this.toggleHelp(false));
    this.helpBtn.addEventListener("click", (e) => { e.stopPropagation(); this.toggleHelp(); });
    this.pauseBtn.addEventListener("click", (e) => { e.stopPropagation(); this.handlers.onPause?.(); });
    this.audioBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const muted = this.handlers.onToggleAudio?.();
      this.audioBtn.textContent = muted ? "×" : "♪";
      this.audioBtn.classList.toggle("off", !!muted);
    });
    window.addEventListener("keydown", (e) => {
      if (e.code === "KeyH") this.toggleHelp();
    });
  }

  setMode(def, battleMode = "land") {
    this.vehicleDef = def;
    this.planeMode = def.type === "plane";
    this.battleMode = battleMode === "sea" ? "sea" : "land";
    const sea = this.battleMode === "sea";
    this.impactMarker?.classList.add("hidden");
    this.root.classList.toggle("plane-mode", this.planeMode);
    this.root.classList.toggle("tank-mode", !this.planeMode);
    $("battle-mode-label").textContent = sea
      ? "海战 · 航母出击"
      : this.planeMode ? "联合作战 · 跑道起飞" : "联合作战 · 占领 A 点";
    if (this.capLabel) this.capLabel.textContent = sea ? "击落敌机" : "争夺据点 A";
    $("help-tank").style.display = this.planeMode ? "none" : "";
    $("help-plane").style.display = this.planeMode ? "" : "none";
    document.querySelectorAll(".plane-mode-content").forEach(el => el.classList.toggle("hidden", !this.planeMode));
    document.querySelectorAll(".tank-mode-content").forEach(el => el.classList.toggle("hidden", this.planeMode));
    this.planeHorizon.classList.toggle("hidden", !this.planeMode);
    this.guideMarker?.classList.toggle("hidden", !this.planeMode);
    this.noseMarker?.classList.toggle("hidden", !this.planeMode);
    const missileRow = $("missile-row");
    if (missileRow) missileRow.classList.toggle("hidden", !this.planeMode || !def.missileLoadout);

    // Build crew rows from the damage model definition.
    const crewLabels = {
      commander: "车长", gunner: "炮手", driver: "驾驶员", loader: "装填手", radio: "通讯员", pilot: "飞行员"
    };
    const list = $("crew-list");
    list.innerHTML = "";
    for (const id of def.crew) {
      const row = document.createElement("div");
      row.dataset.crew = id;
      row.innerHTML = `<i></i><span>${crewLabels[id] || id}</span>`;
      list.appendChild(row);
    }
    const ammoLabel = $("ammo-type-label");
    if (ammoLabel) {
      const shellType = def.type === "tank"
        ? (def.gun?.caliber >= 100 ? "APFSDS" : "APHE")
        : "";
      ammoLabel.textContent = `发 · ${shellType}`;
    }
    this._last = {};
  }

  show() { this.root.classList.remove("hidden"); }
  hide() { this.root.classList.add("hidden"); }
  resetForBattle() {
    this.killFeed.innerHTML = "";
    for (const el of this.markerEls.values()) el.remove();
    this.markerEls.clear();
    this.hitMessage.className = "hit-message";
    this.centerMessage.className = "center-message";
    this.damageDirection.classList.remove("show");
    this._last = {};
  }
  hideOverlays() {
    this.pauseOverlay.classList.add("hidden");
    this.deathOverlay.classList.add("hidden");
    this.resultOverlay.classList.add("hidden");
    this.helpOverlay.classList.add("hidden");
    this.loadingOverlay.classList.add("hidden");
  }

  setCamera(camera, width, height) {
    this.camera = camera;
    this.width = width;
    this.height = height;
  }

  setMinimapBackground(canvas) {
    this.mapBackground = canvas;
  }

  update(game, dt) {
    this._time += dt;
    const p = game.player;
    if (!p) return;

    // Header.
    this.blueTickets.textContent = Math.ceil(game.teams.blue.tickets);
    this.redTickets.textContent = Math.ceil(game.teams.red.tickets);
    this.timer.textContent = formatTime(game.timeLeft);

    if (this.battleMode === "sea") {
      // Repurpose the objective bar as a "two bandits down" mission counter.
      const total = 2;
      // Each Su-35 costs 65 of the 130 red tickets; respawns do not roll the
      // mission progress back.
      const remaining = Math.ceil(clamp(game.teams.red.tickets, 0, 130) / 65);
      const downed = clamp(total - remaining, 0, total);
      this.capFill.style.left = "0%";
      this.capFill.style.width = `${(downed / total) * 100}%`;
      this.capFill.classList.remove("red");
      this.capStatus.style.color = remaining === 0 ? "#cbd77a" : "";
      this.capStatus.textContent = remaining ? `还需击落 ${remaining} 架 Su-35` : "空域已肃清";
    } else {
      const control = game.capture.control;
      const mag = Math.abs(control);
      this.capFill.style.width = `${(mag / 2).toFixed(1)}%`;
      this.capFill.style.left = control >= 0 ? "50%" : `${50 - mag / 2}%`;
      const owningTeam = game.capture.owner;
      const blueIn = game.capture.blueIn;
      const redIn = game.capture.redIn;
      let status = "未占领";
      if (blueIn && redIn) status = "争夺中";
      else if (owningTeam === "blue" && redIn > 0) status = "红队占领中";
      else if (owningTeam === "red" && blueIn > 0) status = "蓝队占领中";
      else if (owningTeam === "blue") status = "蓝队已占领";
      else if (owningTeam === "red") status = "红队已占领";
      else if (control > 1) status = "蓝队占领中";
      else if (control < -1) status = "红队占领中";
      this.capStatus.textContent = status;
      this.capStatus.style.color = control < -1 || (redIn > 0 && !blueIn) ? "#d58a7d" : control > 1 ? "#cbd77a" : "";
      this.capFill.classList.toggle("red", control < 0 || (redIn > 0 && blueIn === 0));
    }

    // Vehicle telemetry.
    if (!this.planeMode) {
      this._updateTank(game, p, dt);
    } else {
      this._updatePlane(game, p, dt);
      this._updateGuideMarker(game, p);
    }

    this._updateCompass(game, p);
    this._updateMinimap(game, p);
    this._updateMarkers(game, p);
    this._updateImpactMarker(game, p);
    this._updateDamagePanel(p);

    if (this._dmgTimer > 0) {
      this._dmgTimer -= dt;
      if (this._dmgTimer <= 0) this.damageDirection.classList.remove("show");
    }
  }

  _setText(id, value) {
    if (this._last[id] === value) return;
    this._last[id] = value;
    const el = $(id);
    if (el) el.textContent = value;
  }

  _updateTank(game, p, dt) {
    const speed = Math.round(p.getSpeedKmh?.() ?? Math.abs(p.speed) * 3.6);
    this._setText("speed-val", String(speed));
    let gear = "N";
    if (p.speed < -0.4) gear = "R";
    else if (p.speed > 0.4) {
      const ratio = p.speed / p.def.mobility.maxSpeed;
      gear = String(clamp(Math.ceil(ratio * 5), 1, 5));
    }
    this._setText("gear-val", gear);
    this._setText("ammo-val", String(p.ammo ?? 0));
    const ammoLabel = $("ammo-type-label");
    if (ammoLabel && p.currentAmmo) {
      const lock = p.def.type === "spaag" && p.lockTarget?.alive ? ` · 锁定 ${p.lockTarget.name}` : "";
      ammoLabel.textContent = `发 · ${p.currentAmmo.kind}${lock}${p.inResupply ? " · 补给中" : ""}`;
      ammoLabel.style.color = p.inResupply ? "#8fd98a" : lock ? "#8fd0ff" : "";
    }
    const ammoBox = $("tank-ammo-types");
    if (ammoBox && p.ammoTypes) {
      if (ammoBox.children.length !== p.ammoTypes.length) {
        ammoBox.innerHTML = p.ammoTypes.map((_, i) => `<span data-ammo="${i}"></span>`).join("");
      }
      p.ammoTypes.forEach((type, i) => {
        const el = ammoBox.children[i];
        if (!el) return;
        el.className = `${i === p.selectedAmmoIndex ? "active" : ""} ${type.count <= 0 ? "empty" : ""}`;
        el.innerHTML = `${i + 1} · ${type.kind} <b>${type.count}</b>`;
      });
    }
    const reloadRatio = p.def.gun.reload * (p.damage?.reloadFactor || 1);
    const progress = clamp(1 - (p.reload || 0) / Math.max(0.001, reloadRatio), 0, 1);
    $("reload-bar").style.width = `${progress * 100}%`;
    this._setText("reload-time", p.reload > 0.05 ? p.reload.toFixed(1) : "就绪");
    const circ = 276.46;
    this.reloadCircle.style.strokeDashoffset = String(circ * (1 - progress));
    this.reloadCircle.style.opacity = p.reload > 0.05 ? "1" : "0.25";
    this._setText("hull-angle", `${Math.round(deg(p.heading))}°`);
    const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    const dirIndex = Math.round(((p.heading % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) / (Math.PI / 4)) % 8;
    this._setText("hull-dir", dirs[dirIndex]);
    const strip = $("tank-module-strip");
    const mapping = { engine: "engine", tracks: Math.min(p.damage.modules.tracksLeft, p.damage.modules.tracksRight), gun: "gun", turret: "turretDrive" };
    for (const el of strip.children) {
      const key = el.dataset.mod;
      let value;
      if (key === "tracks") value = mapping.tracks;
      else value = p.damage.modules[mapping[key]];
      el.className = value <= 0 ? "bad" : value < 45 ? "warn" : "";
    }
  }

  _updatePlane(game, p, dt) {
    this._setText("alt-val", String(Math.round(p.position.y)));
    this._setText("ias-val", String(Math.round(p.speed * 3.6)));
    this._setText("throttle-val", p.afterburner ? `加力 ${p.throttlePercent}` : String(p.throttlePercent));
    const throttleEl = $("throttle-val");
    if (throttleEl) {
      throttleEl.style.color = p.afterburner ? "#7fd4ff" : "";
      throttleEl.style.textShadow = p.afterburner ? "0 0 10px rgba(90,180,255,.75)" : "";
    }
    this._setText("plane-ammo-val", p.def.plane.ammo > 0 ? String(p.ammo ?? 0) : "—");
    this._setText("g-load", p.gLoad.toFixed(1));
    this._setText("aoa-limiter-val", p.aoaLimiter === false ? "OFF" : "ON");
    const aoaEl = $("aoa-limiter-val");
    if (aoaEl) aoaEl.style.color = p.aoaLimiter === false ? "#ff9c5c" : "";
    this._setText("plane-health-val", String(Math.round(p.damage.structurePercent)));
    $("plane-health-bar").style.width = `${p.damage.structurePercent}%`;
    $("plane-health-bar").style.background = p.damage.structurePercent < 35 ? "#c95343" : "var(--accent)";
    const strip = $("plane-module-strip");
    for (const el of strip.children) {
      const key = el.dataset.mod;
      const value = key === "bomb" ? p.bombs * 20 : p.damage.modules[key];
      el.className = value <= 0 ? "bad" : value < 45 ? "warn" : "";
      if (key === "bomb") el.textContent = `挂载 ×${p.bombs}`;
    }
    const bank = deg(p.bankAngle);
    const pitch = deg(p.pitchAngle);
    this.planeHorizon.style.transform = `translateY(${clamp(pitch * 0.9, -18, 18)}px) rotate(${clamp(bank, -45, 45)}deg)`;
    this._setText("pitch-label", `${pitch > 0 ? "+" : ""}${Math.round(pitch)}°`);
    this._setText("roll-label", `${Math.round(bank)}°`);

    this._updateRadarPanel(game, p);

    if (p.hasMissiles) {
      const row = $("missile-row");
      row.classList.remove("hidden");
      $("missile-name").textContent = MISSILES[p.selectedMissile]?.name || "—";
      const counts = $("missile-counts");
      counts.innerHTML = MISSILE_ORDER.map((id, i) => {
        const n = p.missileLoadout[id] || 0;
        return `<span class="${id === p.selectedMissile ? "active" : ""} ${n <= 0 ? "empty" : ""}">${i + 1} · ${MISSILES[id].name} ×${n}</span>`;
      }).join("");
      this._setText("flare-count", `×${p.flareCount ?? 0}`);
      const lock = $("lock-state");
      const armed = p.missileUnlocked === true;
      if (p.lockTarget?.alive) {
        lock.textContent = armed
          ? `● 已锁定 ${p.lockTarget.name} · Ctrl+X 发射`
          : `○ 已锁定 ${p.lockTarget.name} · Ctrl+Alt 解锁`;
        lock.classList.toggle("locked", armed);
      } else {
        lock.textContent = armed
          ? "无锁定 · Ctrl+X 直线发射"
          : "无锁定 · Ctrl+Alt 解锁后发射";
        lock.classList.remove("locked");
      }
      // Low-observable airframes: external stores visibly degrade the stealth
      // coefficient (J-20 clean 0.42 -> +0.015 per external round, cap 0.60).
      const stealthRow = $("stealth-row");
      const baseStealth = p.def.plane?.stealth;
      if (stealthRow) {
        const showStealth = baseStealth != null;
        stealthRow.style.display = showStealth ? "" : "none";
        if (showStealth) {
          this._setText("stealth-val", (p.stealth ?? baseStealth).toFixed(2));
          const note = $("stealth-note");
          if (note) {
            const ext = p.loadoutEffect?.externalCount || 0;
            note.textContent = ext > 0 ? `外挂 ${ext} 发 · 隐身↓` : "无外挂";
            note.classList.toggle("warn", ext > 0);
          }
        }
      }
    }
  }

  /** Long-range radar contacts so the player can plan BVR shots. */
  _updateRadarPanel(game, p) {
    const panel = this.radarPanel;
    if (!panel) return;
    if (this.planeMode !== true || p.def.type !== "plane") {
      panel.classList.add("hidden");
      return;
    }
    const fwd = p.forward(new THREE.Vector3());
    const yaw = Math.atan2(fwd.x, fwd.z);
    const contacts = [];
    const allies = [];
    for (const v of game.vehicles) {
      if (!v.alive || v.def.type !== "plane") continue;
      if (v.team === p.team) {
        if (v !== p) allies.push(v);
        continue;
      }
      const dist = p.position.distanceTo(v.position);
      if (dist > 60000) continue;
      const to = v.position.clone().sub(p.position);
      const bearing = Math.round(wrapAngle(Math.atan2(to.x, to.z) - yaw) * 57.3);
      contacts.push({ name: v.name, dist, bearing, alt: Math.round(v.position.y - p.position.y) });
    }
    contacts.sort((a, b) => a.dist - b.dist);
    allies.sort((a, b) => a.position.distanceToSquared(p.position) - b.position.distanceToSquared(p.position));
    panel.classList.toggle("hidden", contacts.length === 0 && allies.length === 0);
    const fmt = d => d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d)} m`;
    const header = `<div class="radar-title">雷达 · 60 km</div>`;
    const lockRange = MISSILES[p.selectedMissile]?.range || 0;
    const allyRows = allies.slice(0, 2).map(v => {
      const dist = p.position.distanceTo(v.position);
      const to = v.position.clone().sub(p.position);
      const bearing = Math.round(wrapAngle(Math.atan2(to.x, to.z) - yaw) * 57.3);
      return `<div class="radar-contact ally"><b>友机 · ${v.name}</b><span>${fmt(dist)}</span><span>${bearing > 0 ? "+" : ""}${bearing}°</span><span></span></div>`;
    }).join("");
    panel.innerHTML = header + contacts.slice(0, 5).map(c => {
      const inRange = c.dist <= lockRange;
      return `<div class="radar-contact${inRange ? " in-range" : ""}"><b>${c.name}</b><span>${fmt(c.dist)}</span><span>${c.bearing > 0 ? "+" : ""}${c.bearing}°</span><span>${c.alt > 0 ? "+" : ""}${Math.round(c.alt / 100) / 10} km</span></div>`;
    }).join("") + allyRows;
  }

  _updateDamagePanel(p) {
    const st = p.damage.structurePercent;
    const status = st > 75 ? "运作正常" : st > 40 ? "中度受损" : st > 15 ? "严重受损" : "危急";
    this._setText("vehicle-status", status);
    $("vehicle-status").style.color = st > 40 ? "" : "#e08772";
    this._setText("structure-val", `${Math.round(st)}%`);
    $("structure-val").style.color = st > 60 ? "" : st > 30 ? "#e0b06b" : "#e17a62";

    for (const row of $("crew-list").children) {
      const id = row.dataset.crew;
      const c = p.damage.crew.find(c => c.id === id);
      if (!c) continue;
      row.className = !c.alive ? "dead" : c.hp < 55 ? "hurt" : "";
    }

    // Hull module highlight.
    const sil = $("tank-silhouette");
    sil.querySelector(".sil-hull").classList.toggle("damaged", p.damage.modules.engine !== undefined && p.damage.modules.engine <= 0);
    sil.querySelector(".sil-turret").classList.toggle("damaged", (p.damage.modules.turretDrive ?? 100) <= 0);
    sil.querySelector(".sil-track.left").classList.toggle("damaged", (p.damage.modules.tracksLeft ?? 100) <= 0);
    sil.querySelector(".sil-track.right").classList.toggle("damaged", (p.damage.modules.tracksRight ?? 100) <= 0);
  }

  _updateMarkers(game, p) {
    if (!this.camera) return;
    const seen = new Set();
    const w = this.width || window.innerWidth;
    const h = this.height || window.innerHeight;
    const now = this._time;
    let visibleIndex = 0;

    for (const v of game.vehicles) {
      if (v === p || !v.alive) continue;
      const dist = p.position.distanceTo(v.position);
      const ally = v.team === p.team;
      const allyPlane = ally && v.def.type === "plane";
      // A naval wingman should stay identifiable while flying formation /
      // engaging ahead instead of disappearing at the old 220 m ally range.
      if (dist > (allyPlane ? 1400 : 700)) continue;
      if (ally && !allyPlane && dist > 220) continue;
      const pos = v.getCenter(new THREE.Vector3()).project(this.camera);
      if (pos.z > 1 || pos.z < -1) continue;
      const x = (pos.x * 0.5 + 0.5) * w;
      const y = (-pos.y * 0.5 + 0.5) * h;
      if (x < 20 || x > w - 20 || y < 30 || y > h - 20) continue;
      const key = v.name + v.team;
      seen.add(key);
      const locked = p.lockTarget === v || game.aimAssistTarget === v;
      let el = this.markerEls.get(key);
      if (!el) {
        el = document.createElement("div");
        el.className = "marker";
        el.innerHTML = `<div class="m-diamond"></div><div class="m-dist"></div><div class="m-name"></div>`;
        this.markers.appendChild(el);
        this.markerEls.set(key, el);
      }
      el.classList.toggle("ally", ally);
      el.classList.toggle("locked", locked);
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      el.style.opacity = dist > 450 ? "0.5" : "1";
      el.querySelector(".m-dist").textContent = locked ? `${Math.round(dist)}m · LOCK` : `${Math.round(dist)}m`;
      el.querySelector(".m-name").textContent = dist < 280 || locked || (allyPlane && game.mode === "sea") ? v.name : "";
      visibleIndex++;
      if (visibleIndex > 12) break;
    }
    for (const [key, el] of this.markerEls) {
      if (!seen.has(key)) el.style.display = "none";
      else el.style.display = "";
    }
  }

  _updateImpactMarker(game, p) {
    const el = this.impactMarker;
    const pred = game.gunPrediction;
    if (!el) return;
    if (this.planeMode || !pred || !p.alive) {
      el.classList.add("hidden");
      return;
    }
    const camDir = new THREE.Vector3();
    this.camera.getWorldDirection(camDir);
    const to = pred.point.clone().sub(this.camera.position);
    if (to.dot(camDir) <= 0) {
      el.classList.add("hidden");
      return;
    }
    const projected = pred.point.clone().project(this.camera);
    if (projected.z < -1 || projected.z > 1) {
      el.classList.add("hidden");
      return;
    }
    const w = this.width || window.innerWidth;
    const h = this.height || window.innerHeight;
    const x = (projected.x * 0.5 + 0.5) * w;
    const y = (-projected.y * 0.5 + 0.5) * h;
    if (x < -30 || x > w + 30 || y < -30 || y > h + 30) {
      el.classList.add("hidden");
      return;
    }

    el.classList.remove("hidden", "pen", "no", "risk", "he", "ally", "terrain", "assist");
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    this.impactDist.textContent = `${Math.round(pred.distance)} m`;
    if (pred.aimAssist) el.classList.add("assist");
    const lockText = pred.aimAssist
      ? (pred.aligned ? "● 命中预测 · " : "○ 炮塔转动中 · ")
      : "";

    if (pred.target) {
      if (pred.target.team === p.team) {
        el.classList.add("ally");
        this.impactVerdict.textContent = "友军目标";
        this.impactDetail.textContent = `${pred.target.def.name} · 请勿开火`;
      } else if (pred.he) {
        el.classList.add("he");
        this.impactVerdict.textContent = "高爆弹落点";
        this.impactDetail.textContent = `${lockText}${pred.target.def.name} · 接触引爆`;
      } else if (pred.armor) {
        const armor = pred.armor;
        const zone = pred.target.getZoneLabel?.(armor.zone) || "车体";
        if (armor.ricochetRisk) {
          el.classList.add("risk");
          this.impactVerdict.textContent = "跳弹风险";
          this.impactDetail.textContent = `${lockText}${zone} · 入射 ${Math.round(armor.impactAngle * 57.3)}° · 有效 ${Math.round(armor.effective)}mm`;
        } else if (armor.canPen) {
          el.classList.add("pen");
          this.impactVerdict.textContent = "可击穿";
          this.impactDetail.textContent = `${lockText}${zone} · 有效装甲 ${Math.round(armor.effective)}mm / 穿深 ${Math.round(armor.penetration)}mm`;
        } else {
          el.classList.add("no");
          this.impactVerdict.textContent = "无法击穿";
          this.impactDetail.textContent = `${lockText}${zone} · 有效装甲 ${Math.round(armor.effective)}mm / 穿深 ${Math.round(armor.penetration)}mm`;
        }
      } else {
        el.classList.add("terrain");
        this.impactVerdict.textContent = "弹着点";
        this.impactDetail.textContent = `${Math.round(pred.distance)}m`;
      }
    } else {
      el.classList.add("terrain");
      this.impactVerdict.textContent = "弹着点";
      this.impactDetail.textContent = `${Math.round(pred.distance)}m · ${pred.ammo.kind}`;
    }
  }

  _updateGuideMarker(game, p) {
    if (!this.camera || !p.guideDir) return;
    if (!p.alive) {
      this.guideMarker?.classList.add("hidden");
      this.noseMarker?.classList.add("hidden");
      return;
    }
    const w = this.width || window.innerWidth;
    const h = this.height || window.innerHeight;
    const camDir = this.camera.getWorldDirection(new THREE.Vector3());
    const place = (el, dir) => {
      if (!el) return;
      const point = p.position.clone().addScaledVector(dir, 900);
      const to = point.clone().sub(this.camera.position);
      if (to.dot(camDir) <= 1) {
        // Behind the camera: park the marker on the screen edge in the target's
        // bearing so the player can still see which way the guide is asking.
        const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
        const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
        const lx = to.dot(right);
        const ly = to.dot(up);
        const len = Math.hypot(lx, ly);
        const radius = Math.min(w, h) * 0.43;
        const ex = len > 1e-3 ? w / 2 + (lx / len) * radius : w / 2;
        const ey = len > 1e-3 ? h / 2 - (ly / len) * radius : h - 45;
        el.style.left = `${clamp(ex, 18, w - 18)}px`;
        el.style.top = `${clamp(ey, 18, h - 18)}px`;
        el.classList.remove("hidden");
        el.classList.add("offscreen");
        return;
      }
      const ndc = point.project(this.camera);
      const off = ndc.x < -1 || ndc.x > 1 || ndc.y < -1 || ndc.y > 1;
      const x = clamp((ndc.x * 0.5 + 0.5) * w, 18, w - 18);
      const y = clamp((-ndc.y * 0.5 + 0.5) * h, 18, h - 18);
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      el.classList.remove("hidden");
      el.classList.toggle("offscreen", off);
    };
    place(this.guideMarker, p.guideDir);
    place(this.noseMarker, p.forward(new THREE.Vector3()));
  }

  _updateCompass(game, p) {
    const ctx = this.compassCtx;
    const W = this.compass.width;
    const H = this.compass.height;
    ctx.clearRect(0, 0, W, H);
    const yaw = game.getViewYaw();
    const heading = ((yaw * 180 / Math.PI) % 360 + 360) % 360;
    const pxPerDeg = 2.2;
    ctx.font = "9px monospace";
    ctx.textAlign = "center";
    ctx.strokeStyle = "rgba(230,236,215,.5)";
    ctx.fillStyle = "rgba(230,236,215,.7)";
    for (let d = -60; d <= 60; d += 10) {
      const degAbs = ((heading + d) % 360 + 360) % 360;
      const x = W / 2 + d * pxPerDeg;
      const major = Math.round(degAbs) % 30 === 0;
      ctx.globalAlpha = major ? 0.8 : 0.35;
      ctx.beginPath();
      ctx.moveTo(x, 12);
      ctx.lineTo(x, major ? 24 : 19);
      ctx.stroke();
      if (major) {
        const labels = { 0: "N", 90: "E", 180: "S", 270: "W" };
        const label = labels[Math.round(degAbs)] || String(Math.round(degAbs)).padStart(3, "0");
        ctx.globalAlpha = 0.9;
        ctx.fillText(label, x, 9);
      }
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = "rgba(208,217,79,.95)";
    ctx.beginPath();
    ctx.moveTo(W / 2, 30);
    ctx.lineTo(W / 2 - 4, 24);
    ctx.lineTo(W / 2 + 4, 24);
    ctx.closePath();
    ctx.fill();
    const centerLabels = { 0: "N", 90: "E", 180: "S", 270: "W" };
    this._setText("grid-coord", centerLabels[Math.round(heading / 90) * 90 % 360] || "N");
  }

  _updateMinimap(game, p) {
    const ctx = this.minimapCtx;
    const size = this.minimap.width;
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(this.mapBackground, 0, 0, size, size);
    const span = MAP.size * 2;
    const toX = x => (x / span + 0.5) * size;
    const toY = z => (z / span + 0.5) * size;

    if (this.battleMode !== "sea") {
    // Flank outposts.
    if (game.world?.outposts) {
      ctx.fillStyle = "rgba(214,201,158,.55)";
      ctx.strokeStyle = "rgba(30,32,24,.5)";
      ctx.lineWidth = 0.6;
      for (const o of game.world.outposts) {
        const ox = toX(o.x);
        const oy = toY(o.z);
        ctx.fillRect(ox - 1.6, oy - 1.6, 3.2, 3.2);
        ctx.strokeRect(ox - 1.6, oy - 1.6, 3.2, 3.2);
      }
    }

    // Capture zone.
    const cap = MAP.cap;
    ctx.beginPath();
    ctx.arc(toX(cap.x), toY(cap.z), (cap.radius / span) * size, 0, Math.PI * 2);
    ctx.fillStyle = game.capture.owner === "red" ? "rgba(201,83,67,.2)" : game.capture.owner === "blue" ? "rgba(107,165,207,.2)" : "rgba(208,217,79,.10)";
    ctx.fill();
    ctx.strokeStyle = game.capture.owner === "red" ? "rgba(201,83,67,.8)" : "rgba(208,217,79,.7)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "rgba(240,242,226,.9)";
    ctx.font = "bold 9px monospace";
    ctx.textAlign = "center";
    ctx.fillText("A", toX(cap.x), toY(cap.z) + 3);

    // Field supply outposts (amber dashed rings).
    for (const o of game.world?.outposts || []) {
      ctx.beginPath();
      ctx.arc(toX(o.x), toY(o.z), (46 / span) * size, 0, Math.PI * 2);
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = "rgba(240, 200, 120, .7)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Spawn resupply circles (park inside to reload main gun / MG).
    if (!this.planeMode) {
      for (const team of ["blue", "red"]) {
        const spawn = MAP.spawns[team];
        const r = (52 / span) * size;
        ctx.beginPath();
        ctx.arc(toX(spawn.x), toY(spawn.z), r, 0, Math.PI * 2);
        ctx.fillStyle = team === "blue" ? "rgba(120,190,240,.14)" : "rgba(220,110,90,.10)";
        ctx.fill();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = team === "blue" ? "rgba(140,205,255,.85)" : "rgba(230,130,110,.7)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
      }
    } else if (game.world?.runway) {
      // Land-mode aircraft rearm anywhere on the runway.
      const rw = game.world.runway;
      const r = ((rw.length * 0.5 + 12) / span) * size;
      ctx.beginPath();
      ctx.arc(toX(rw.x), toY(rw.z + rw.length * 0.5), r, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(120,190,240,.12)";
      ctx.fill();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = "rgba(140,205,255,.85)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    } else if (game.world?.carrier) {
      // Highlight the flight deck so the carrier is easy to find on the chart.
      const c = game.world.carrier;
      const cx = toX(c.x), cy = toY(c.z);
      const rx = Math.max(11, (c.halfWidth / span) * size);
      const ry = Math.max(22, (c.halfLength / span) * size);
      ctx.save();
      ctx.strokeStyle = "rgba(150,215,240,.65)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(cx - rx, cy - ry, rx * 2, ry * 2);
      ctx.restore();
    }

    const margin = 7;
    for (const v of game.vehicles) {
      if (!v.alive || v === p) continue;
      const rawX = toX(v.position.x);
      const rawY = toY(v.position.z);
      const offMap = rawX < margin || rawX > size - margin || rawY < margin || rawY > size - margin;
      const x = clamp(rawX, margin, size - margin);
      const y = clamp(rawY, margin, size - margin);

      // Enemy aircraft get a bright green box (and stick to the edge when the
      // contact is outside the minimap) so you always know where they are.
      if (v.def.type === "plane" && v.team !== p.team) {
        const s = offMap ? 4 : 5;
        ctx.fillStyle = "rgba(140,230,120,.18)";
        ctx.fillRect(x - s, y - s, s * 2, s * 2);
        ctx.strokeStyle = "rgba(150,240,130,.95)";
        ctx.lineWidth = 1.3;
        ctx.strokeRect(x - s, y - s, s * 2, s * 2);
        if (offMap) {
          ctx.strokeStyle = "rgba(150,240,130,.4)";
          ctx.strokeRect(x - s - 2.5, y - s - 2.5, s * 2 + 5, s * 2 + 5);
        }
        continue;
      }

      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = v.team === p.team ? "rgba(107,165,207,.9)" : "rgba(201,83,67,.92)";
      ctx.beginPath();
      ctx.moveTo(0, -3.3);
      ctx.lineTo(2.4, 2.2);
      ctx.lineTo(-2.4, 2.2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Player arrow + view cone.
    const px = toX(p.position.x);
    const py = toY(p.position.z);
    const yaw = game.getViewYaw();
    ctx.save();
    ctx.translate(px, py);
    // +Z is screen-down on the minimap, so the arrow needs a 180° flip.
    ctx.rotate(Math.PI - yaw);
    ctx.fillStyle = "rgba(208,217,79,.10)";
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 27, -Math.PI / 2 - 0.5, -Math.PI / 2 + 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#d0d94f";
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(4.2, 4.5);
    ctx.lineTo(0, 2.2);
    ctx.lineTo(-4.2, 4.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  /* ---------------------------- feedback ---------------------------- */
  message(text, sub = "", type = "info", duration = 2600) {
    const el = this.centerMessage;
    el.innerHTML = `<b>${text}</b>${sub ? `<span>${sub}</span>` : ""}`;
    el.className = "center-message";
    if (type === "kill") el.classList.add("kill");
    void el.offsetWidth;
    el.classList.add("show");
    el.style.color = type === "warn" ? "#e4b36b" : type === "kill" ? "#e7ef9e" : "";
    clearTimeout(this._msgTimer);
    this._msgTimer = setTimeout(() => el.classList.remove("show"), duration);
  }

  showHitMessage(text, sub = "", type = "pen") {
    const el = this.hitMessage;
    el.innerHTML = `${text}${sub ? `<small>${sub}</small>` : ""}`;
    el.className = `hit-message ${type}`;
    void el.offsetWidth;
    el.classList.add("show");
    clearTimeout(this._hitMsgTimer);
    this._hitMsgTimer = setTimeout(() => el.classList.remove("show"), 1400);
  }

  showHitmarker(kill = false) {
    this.hitmarker.className = "hitmarker";
    void this.hitmarker.offsetWidth;
    this.hitmarker.classList.add("hit");
    if (kill) this.hitmarker.classList.add("kill");
  }

  showDamageDirection(worldPoint, player) {
    const dx = worldPoint.x - player.position.x;
    const dz = worldPoint.z - player.position.z;
    const angle = Math.atan2(dx, dz);
    this.damageDirection.style.setProperty("--dmg-rot", `${angle}rad`);
    this.damageDirection.classList.remove("show");
    void this.damageDirection.offsetWidth;
    this.damageDirection.classList.add("show");
    this._dmgTimer = 1.0;
  }

  addKillFeed(killer, victim, killerTeam, weapon = "") {
    const item = document.createElement("div");
    item.className = "kill-item";
    const teamClass = killerTeam === "blue" ? "k-blue" : "k-red";
    item.innerHTML = `<b class="${teamClass}">${killer}</b><span class="k-icon">✕</span>${victim}${weapon ? `<span style="opacity:.55"> · ${weapon}</span>` : ""}`;
    this.killFeed.prepend(item);
    while (this.killFeed.children.length > 5) this.killFeed.lastElementChild.remove();
    setTimeout(() => {
      item.classList.add("fade");
      setTimeout(() => item.remove(), 400);
    }, 6500);
  }

  setOutOfBounds(show) {
    if (show) {
      this.lockWarning.textContent = "⚠ 离开战区 · 立即返航";
      this.lockWarning.classList.add("show");
    } else if (this.lockWarning.textContent.includes("离开战区")) {
      this.lockWarning.classList.remove("show");
    }
  }

  setNukePrompt(show) {
    if (!this.nukePrompt) return;
    this.nukePrompt.classList.toggle("hidden", !show);
  }

  setNukeFlash(value) {
    if (!this.nukeFlash) return;
    this.nukeFlash.style.opacity = String(Math.min(0.9, Math.max(0, value || 0)));
  }

  setMissileWarning(text) {
    if (!this.missileWarning) return;
    if (!text) {
      this.missileWarning.classList.add("hidden");
      return;
    }
    this.missileWarning.textContent = text;
    this.missileWarning.classList.remove("hidden");
  }

  setWarning(text) {
    if (!text) {
      this.lockWarning.classList.remove("show");
      return;
    }
    this.lockWarning.textContent = text;
    this.lockWarning.classList.add("show");
  }

  /* ----------------------------- overlays ----------------------------- */
  toggleHelp(force) {
    const show = force ?? this.helpOverlay.classList.contains("hidden");
    this.helpOverlay.classList.toggle("hidden", !show);
  }

  showPause(show) {
    this.pauseOverlay.classList.toggle("hidden", !show);
  }

  showDeath(info) {
    $("killer-name").textContent = info.killer || "未知";
    $("death-score").textContent = String(info.score || 0);
    this.deathOverlay.classList.remove("hidden");
    this._deathRespawnShown = false;
  }

  updateRespawn(secondsLeft, total, canRespawn) {
    $("respawn-timer").textContent = canRespawn ? "就绪" : `${Math.max(0, secondsLeft).toFixed(1)}`;
    $("respawn-fill").style.width = `${clamp(1 - secondsLeft / total, 0, 1) * 100}%`;
    const btn = $("respawn-btn");
    btn.disabled = !canRespawn;
    if (canRespawn !== this._deathRespawnShown) {
      this._deathRespawnShown = canRespawn;
    }
  }

  hideDeath() {
    this.deathOverlay.classList.add("hidden");
  }

  showResult(data) {
    this.resultOverlay.classList.remove("hidden");
    const title = $("result-title");
    title.textContent = data.victory ? "战斗胜利" : "战斗失败";
    title.classList.toggle("defeat", !data.victory);
    const ribbon = $("result-ribbon");
    ribbon.textContent = data.victory ? "BLUE TEAM VICTORY" : "BLUE TEAM DEFEATED";
    ribbon.classList.toggle("defeat", !data.victory);
    $("res-kills").textContent = String(data.kills || 0);
    $("res-assists").textContent = String(data.assists || 0);
    $("res-cap").textContent = String(data.capScore || 0);
    $("res-score").textContent = String(data.score || 0);
  }

  showToast() {}
}
