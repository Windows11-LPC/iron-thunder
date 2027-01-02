import * as THREE from "three";
import { VEHICLES, MISSILES } from "../data/vehicles.js";
import { buildVehicleModel, disposeObject } from "../vehicles/Models.js";
import { preloadJ16, hasJ16Model } from "../vehicles/J16Model.js";
import { preloadZTZ99A, hasZTZ99AModel } from "../vehicles/ZTZ99AModel.js";
import { preloadJ20, hasJ20Model } from "../vehicles/J20Model.js";
import { preloadHQ19, hasHQ19Model } from "../vehicles/HQ19Model.js";
import { preloadWTModel, hasWTModel } from "../vehicles/WTModels.js";
import { getModelEntries, setModelEnabled } from "../core/ModelSettings.js";
import { getGraphics, setGraphics } from "../core/Settings.js";
import { clamp, damp } from "../core/Utils.js";
import { computeLoadoutEffect } from "../vehicles/LoadoutPerformance.js";
import { createSkyEnvironment } from "../core/SkyEnvironment.js";

const ICONS = {
  tank: `<svg viewBox="0 0 84 54" fill="none" stroke="currentColor" stroke-width="1.4">
    <path d="M8 38h64l5-9H15z" fill="currentColor" fill-opacity=".08"/>
    <path d="M13 29h54l4-10H18z" fill="currentColor" fill-opacity=".12"/>
    <path d="M31 19h27l3-8H34z" fill="currentColor" fill-opacity=".18"/>
    <path d="M57 14h19"/>
    <circle cx="20" cy="39" r="4.2"/><circle cx="32" cy="39" r="4.2"/><circle cx="44" cy="39" r="4.2"/><circle cx="56" cy="39" r="4.2"/>
    <path d="M8 43h66" stroke-opacity=".4"/>
    <path d="M28 10h31" stroke-opacity=".35"/>
  </svg>`,
  plane: `<svg viewBox="0 0 84 54" fill="none" stroke="currentColor" stroke-width="1.4">
    <path d="M42 7l4 10h25l4 5-25 4-2 10 10 5v3l-14-3-14 3v-3l10-5-2-10-25-4 4-5h25z" fill="currentColor" fill-opacity=".1"/>
    <circle cx="42" cy="9" r="1.5" fill="currentColor"/>
    <path d="M29 40l13-4 13 4" stroke-opacity=".4"/>
  </svg>`,
  spaag: `<svg viewBox="0 0 84 54" fill="none" stroke="currentColor" stroke-width="1.4">
    <path d="M8 34h52l8-9H18z" fill="currentColor" fill-opacity=".1"/>
    <path d="M16 34h48v8H16z" fill="currentColor" fill-opacity=".08"/>
    <circle cx="21" cy="44" r="4"/><circle cx="33" cy="44" r="4"/>
    <circle cx="45" cy="44" r="4"/><circle cx="57" cy="44" r="4"/>
    <path d="M30 24l20-12 5 3-18 12z" fill="currentColor" fill-opacity=".18"/>
    <path d="M54 12l4-4 4 3-4 4z" stroke-opacity=".6"/>
    <path d="M8 50h68" stroke-opacity=".35"/>
  </svg>`
};

const SMALL_ICON = {
  tank: `<svg viewBox="0 0 24 24"><path d="M3 15h18v4H3zM5 11h11l2-4H8zM17 9h5v2h-5z"/></svg>`,
  plane: `<svg viewBox="0 0 24 24"><path d="M12 2l2 7h7l1 2-8 2-1 6 4 3v1l-5-2-5 2v-1l4-3-1-6-8-2 1-2h7z"/></svg>`,
  spaag: `<svg viewBox="0 0 24 24"><path d="M2 14h14l4-4H6zM4 15h16v4H4zM7 20a1.6 1.6 0 1 0 0 3 1.6 1.6 0 0 0 0-3zm10 0a1.6 1.6 0 1 0 0 3 1.6 1.6 0 0 0 0-3z"/></svg>`
};

export class Hangar {
  constructor({ onDeploy }) {
    this.onDeploy = onDeploy;
    this.vehicles = VEHICLES;
    this.selectedId = VEHICLES[0].id;
    this.mode = "land";
    try {
      if (localStorage.getItem("iron-thunder.battleMode") === "sea") this.mode = "sea";
    } catch {}
    // A saved naval mode has no ground vehicles available; start on the first
    // aircraft instead of a disabled tank card.
    if (this.mode === "sea") {
      const plane = VEHICLES.find(v => v.type === "plane");
      if (plane) this.selectedId = plane.id;
    }
    this.loadouts = new Map();
    this._initModelSettings();
    this.rotation = -0.55;
    this.targetRotation = this.rotation;
    this.zoom = 1;
    this.targetZoom = 1;
    this.dragging = false;
    this.active = false;
    this.time = 0;
    this.lastFrame = 0;

    this.canvas = document.getElementById("hangar-canvas");
    this.list = document.getElementById("vehicle-list");
    this._buildList();
    this._initScene();
    this._bind();
    this._initLoadoutEditor();
    this.select(this.selectedId, true);
  }

  _buildList() {
    this.list.innerHTML = "";
    for (const v of this.vehicles) {
      const card = document.createElement("button");
      card.className = "vehicle-card";
      card.dataset.id = v.id;
      card.innerHTML = `
        <div class="vc-icon">${ICONS[v.type]}</div>
        <div class="vc-info">
          <span class="vc-name">${v.name}</span>
          <div class="vc-meta"><span class="vc-br">BR ${v.br}</span><span>${v.role}</span></div>
        </div>
        <span class="vc-type">${SMALL_ICON[v.type]}</span>
      `;
      card.addEventListener("click", () => this.select(v.id));
      this.list.appendChild(card);
    }
    const count = document.querySelector(".count-pill");
    if (count) count.textContent = String(this.vehicles.length).padStart(2, "0");
  }

  _initScene() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      powerPreference: "high-performance"
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setClearColor(0x000000, 0);

    this.scene = new THREE.Scene();
    // Sky reflection probe so the showcased airframe has glossy highlights too.
    try {
      this.scene.environment = createSkyEnvironment();
      this.scene.environmentIntensity = 0.75;
    } catch (err) { console.warn("[IRON THUNDER] hangar environment failed:", err); }
    this.camera = new THREE.PerspectiveCamera(31, 1.6, 0.1, 80);
    this.camera.position.set(7.8, 4.4, 13.5);

    const hemi = new THREE.HemisphereLight(0xbdd1dc, 0x1b1d15, 0.72);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffeed3, 3.2);
    key.position.set(-7, 11, 8);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -12;
    key.shadow.camera.right = 12;
    key.shadow.camera.top = 12;
    key.shadow.camera.bottom = -12;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 40;
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.02;
    this.scene.add(key, key.target);

    const rim = new THREE.DirectionalLight(0xd6e26b, 2.1);
    rim.position.set(9, 5, -9);
    this.scene.add(rim);

    const fill = new THREE.PointLight(0x7fa7bd, 22, 30, 2);
    fill.position.set(-4, 2, 8);
    this.scene.add(fill);

    const top = new THREE.PointLight(0xffe0a0, 14, 20, 2);
    top.position.set(0, 8, 1);
    this.scene.add(top);

    // Presentation platform.
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x0d120d, roughness: 0.72, metalness: 0.22 });
    const floor = new THREE.Mesh(new THREE.CircleGeometry(9.4, 64), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.02;
    floor.receiveShadow = true;
    this.scene.add(floor);

    const ringMat = new THREE.MeshBasicMaterial({ color: 0xd0d94f, transparent: true, opacity: 0.24, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.RingGeometry(6.8, 6.86, 96), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.015;
    this.scene.add(ring);
    this.ring = ring;

    const innerRing = new THREE.Mesh(
      new THREE.RingGeometry(4.0, 4.03, 80),
      new THREE.MeshBasicMaterial({ color: 0xbec9a0, transparent: true, opacity: 0.1, side: THREE.DoubleSide })
    );
    innerRing.rotation.x = -Math.PI / 2;
    innerRing.position.y = 0.014;
    this.scene.add(innerRing);

    // Radial floor markings.
    const markMat = new THREE.MeshBasicMaterial({ color: 0xc8d3a4, transparent: true, opacity: 0.09 });
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const mark = new THREE.Mesh(new THREE.PlaneGeometry(0.055, 1.05), markMat);
      mark.rotation.x = -Math.PI / 2;
      mark.rotation.z = -a;
      mark.position.set(Math.sin(a) * 7.65, 0.012, Math.cos(a) * 7.65);
      this.scene.add(mark);
    }

    // Ambient dust motes.
    const count = 90;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 22;
      positions[i * 3 + 1] = Math.random() * 8 - 0.5;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 18;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
      color: 0xcfd6b5, size: 0.035, transparent: true, opacity: 0.35, depthWrite: false
    }));
    this.scene.add(this.dust);

    this.vehicleGroup = new THREE.Group();
    this.scene.add(this.vehicleGroup);
    this._resize();
  }

  _bind() {
    document.querySelectorAll("[data-battle-mode]").forEach(btn => {
      btn.addEventListener("click", () => this._setBattleMode(btn.dataset.battleMode));
    });
    document.getElementById("deploy-btn").addEventListener("click", () => {
      if (this.deploying || (this.mode === "sea" && this.def?.type !== "plane")) return;
      this.deploying = true;
      this.closeLoadoutEditor?.();
      this.onDeploy?.(this.selectedId, this.loadouts.get(this.selectedId), this.mode);
      setTimeout(() => this.deploying = false, 800);
    });

    document.querySelectorAll("[data-soon]").forEach(btn => {
      btn.addEventListener("click", () => this._toast(`${btn.dataset.soon}模块将在后续版本开放`));
    });

    this._onPointerDown = (e) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this.lastX = e.clientX;
      this.canvas.setPointerCapture?.(e.pointerId);
    };
    this._onPointerMove = (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX;
      this.lastX = e.clientX;
      this.targetRotation += dx * 0.0085;
    };
    this._onPointerUp = () => { this.dragging = false; };
    this._onWheel = (e) => {
      e.preventDefault();
      this.targetZoom = clamp(this.targetZoom + Math.sign(e.deltaY) * 0.07, 0.72, 1.42);
    };
    this._onDblClick = () => {
      this.targetRotation = -0.55;
      this.targetZoom = 1;
    };
    this.canvas.addEventListener("pointerdown", this._onPointerDown);
    window.addEventListener("pointermove", this._onPointerMove);
    window.addEventListener("pointerup", this._onPointerUp);
    this.canvas.addEventListener("wheel", this._onWheel, { passive: false });
    this.canvas.addEventListener("dblclick", this._onDblClick);
    window.addEventListener("resize", () => { if (this.active) this._resize(); });
  }

  _toast(text) {
    let el = document.querySelector(".hangar-toast");
    if (!el) {
      el = document.createElement("div");
      el.className = "hangar-toast";
      document.getElementById("hangar-screen").appendChild(el);
    }
    el.textContent = text;
    el.classList.remove("show");
    void el.offsetWidth;
    el.classList.add("show");
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }

  _setBattleMode(mode) {
    const next = mode === "sea" ? "sea" : "land";
    if (this.mode === next) return;
    this.mode = next;
    try { localStorage.setItem("iron-thunder.battleMode", next); } catch {}
    this._updateBattleModeUi();
    this._toast(next === "sea"
      ? "海上模式 · 航母甲板滑跑起飞（仅限战机）"
      : "陆地模式 · 机场跑道滑跑起飞");
  }

  _updateBattleModeUi() {
    const def = this.def;
    if (!def) return;
    const plane = def.type === "plane";
    // Ground vehicles have no naval / air mode. Selecting one while the
    // hangar was set to sea drops back to the land battle and hides the
    // aircraft-only mode switch completely.
    if (!plane && this.mode === "sea") {
      this.mode = "land";
      try { localStorage.setItem("iron-thunder.battleMode", "land"); } catch {}
    }
    const sea = this.mode === "sea";
    document.querySelector(".battle-mode-switch")?.classList.toggle("hidden", !plane);
    document.querySelectorAll("[data-battle-mode]").forEach(btn => {
      const active = btn.dataset.battleMode === this.mode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.textContent = btn.dataset.battleMode === "sea" ? "海上 · 航母" : "陆地 · 跑道";
    });
    const modeText = document.getElementById("hangar-mode");
    if (modeText) {
      modeText.textContent = sea
        ? (plane ? "海战 · 航母舰载机" : "海战 · 仅限战机")
        : (plane ? "空战 · 跑道起飞" : "陆战 · 遭遇战");
    }
    const mapTag = document.getElementById("map-tag");
    if (mapTag) mapTag.textContent = sea ? "海域：西太平洋 · 航母编队" : "地图：白俄罗斯 · 河湾前哨";
    const btn = document.getElementById("deploy-btn");
    const label = document.getElementById("deploy-label");
    const disabled = sea && !plane;
    if (btn) {
      btn.disabled = disabled;
      btn.classList.toggle("disabled", disabled);
    }
    if (label) {
      label.textContent = disabled ? "海战仅限战机"
        : sea ? "航母出击" : plane ? "跑道起飞" : "加入战斗";
    }
    const sub = btn?.querySelector(".deploy-sub");
    if (sub) {
      sub.textContent = disabled ? "SELECT AIRCRAFT" : sea ? "CARRIER LAUNCH" : plane ? "RUNWAY TAKEOFF" : "ENTER BATTLE";
    }
  }

  select(id, initial = false) {
    const def = this.vehicles.find(v => v.id === id) || this.vehicles[0];
    this.selectedId = def.id;
    this.def = def;
    if (this.leOpen) this.closeLoadoutEditor();

    for (const card of this.list.querySelectorAll(".vehicle-card")) {
      card.classList.toggle("active", card.dataset.id === def.id);
    }

    // Detail panel.
    document.getElementById("hangar-nation").textContent = def.nation;
    document.getElementById("hangar-br").textContent = `BR ${def.br}`;
    document.getElementById("hangar-name").textContent = def.name;
    document.getElementById("hangar-role").textContent = def.role;
    document.getElementById("hangar-code").textContent = def.code;
    document.getElementById("hangar-desc").textContent = def.desc;
    this._renderHardpoints(def);
    this._updateLoadoutText(def);
    this._updateBattleModeUi();

    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    set("stat-firepower-val", def.stats.firepower);
    set("stat-protection-val", def.stats.protection);
    set("stat-mobility-val", def.stats.mobility);
    document.querySelector('[data-stat="firepower"] .stat-fill').style.width = `${def.stats.firepower}%`;
    document.querySelector('[data-stat="protection"] .stat-fill').style.width = `${def.stats.protection}%`;
    document.querySelector('[data-stat="mobility"] .stat-fill').style.width = `${def.stats.mobility}%`;
    set("spec-weapon", def.specs.weapon);
    set("spec-speed", def.specs.speed);
    set("spec-armor", def.specs.armor);
    set("spec-reload", def.specs.reload);
    set("spec-turret", def.specs.turret);
    set("spec-crew", def.specs.crew);
    set("armor-front-value", def.specs.armorFront);
    const armorLabel = document.querySelector(".spec-grid .spec:nth-child(3) span");
    if (armorLabel) armorLabel.textContent = def.type === "plane" ? "机体结构" : "车体装甲";

    // Build the 3D showcase model.
    if (this.vehicleGroup.children.length) {
      for (const child of [...this.vehicleGroup.children]) {
        this.vehicleGroup.remove(child);
        disposeObject(child);
      }
    }
    const model = buildVehicleModel(def);
    const planeScale = def.id === "j16" || def.id === "j20"
      ? 0.62
      : def.plane
        ? clamp(7.6 / Math.max(1, def.plane.length * 0.5), 0.62, 0.9)
        : 1.06;
    model.scale.setScalar(def.type === "plane" ? planeScale : 1.06);
    if (def.id === "j16" || def.id === "j20") {
      const box = new THREE.Box3().setFromObject(model);
      model.position.y = Math.max(1.6, -box.min.y + 1.0);
    } else if (def.type === "plane") {
      model.position.y = 1.6;
    }
    this.vehicleGroup.add(model);
    this.vehicleGroup.rotation.y = this.targetRotation;
    this.vehicleGroup.scale.setScalar(initial ? 1 : 0.985);
    this.model = model;
    this._resize();
    if (def.id === "j16" && !hasJ16Model()) {
      preloadJ16()
        .then(() => {
          if (this.selectedId === def.id) this.select(def.id, true);
        })
        .catch(err => console.warn("[IRON THUNDER] J-16 model unavailable, using procedural fallback:", err));
    }
    if (["bf109f4", "p51d", "su35", "t34-85", "tiger-h1", "q5"].includes(def.id) && !hasWTModel(def.id)) {
      preloadWTModel(def.id)
        .then(() => {
          if (this.selectedId === def.id) this.select(def.id, true);
        })
        .catch(err => console.warn("[IRON THUNDER] WT model unavailable in hangar:", err));
    }
    if (def.id === "hq19" && !hasHQ19Model()) {
      preloadHQ19()
        .then(() => {
          if (this.selectedId === def.id) this.select(def.id, true);
        })
        .catch(err => console.warn("[IRON THUNDER] HQ-19 model unavailable, using procedural fallback:", err));
    }
    if (def.id === "j20" && !hasJ20Model()) {
      preloadJ20()
        .then(() => {
          if (this.selectedId === def.id) this.select(def.id, true);
        })
        .catch(err => console.warn("[IRON THUNDER] J-20 model unavailable, using procedural fallback:", err));
    }
    if (def.id === "ztz99a" && !hasZTZ99AModel()) {
      preloadZTZ99A()
        .then(() => {
          if (this.selectedId === def.id) this.select(def.id, true);
        })
        .catch(err => console.warn("[IRON THUNDER] ZTZ-99A model unavailable, using procedural fallback:", err));
    }
    if (!initial) this._toast(`${def.name} 已加入出击编成`);
  }

  _initModelSettings() {
    const btn = document.getElementById("model-settings-tab");
    const panel = document.getElementById("settings-screen");
    const close = null;
    const list = document.getElementById("ms-list");
    if (!btn || !panel || !list) return;
    const render = () => {
      list.innerHTML = getModelEntries().map(m => `
        <label class="ms-row${m.enabled ? " on" : ""}">
          <span>${m.label}</span>
          <input type="checkbox" data-id="${m.id}" ${m.enabled ? "checked" : ""}>
        </label>`).join("");
      list.querySelectorAll("input[data-id]").forEach(input => {
        input.addEventListener("change", () => {
          setModelEnabled(input.dataset.id, input.checked);
          if (input.dataset.id === this.selectedId || this.selectedId) {
            this.select(this.selectedId, true);
          }
          render();
        });
      });
    };
    const garageTab = document.querySelector(".topnav-item");
    this._initGraphicsSettings();
    const setOpen = open => {
      panel.classList.toggle("hidden", !open);
      btn.classList.toggle("active", open);
      garageTab?.classList.toggle("active", !open);
      if (open) render();
    };
    btn.addEventListener("click", () => setOpen(panel.classList.contains("hidden")));
    close?.addEventListener("click", () => setOpen(false));
    garageTab?.addEventListener("click", () => setOpen(false));
    render();
  }

  _initGraphicsSettings() {
    const sel = document.getElementById("set-pixel-ratio");
    const shadows = document.getElementById("set-shadows");
    if (!sel || !shadows) return;
    const g = getGraphics();
    sel.value = String(g.pixelRatio);
    shadows.checked = g.shadows;
    sel.addEventListener("change", () => setGraphics({ pixelRatio: Number(sel.value) }));
    shadows.addEventListener("change", () => setGraphics({ shadows: shadows.checked }));
  }

  _getLoadout(def) {
    if (!def.hardpoints) return null;
    if (!this.loadouts.has(def.id)) {
      this.loadouts.set(def.id, def.hardpoints.map(h => h.default));
    }
    return this.loadouts.get(def.id);
  }

  _hardpointLabel(type) {
    if (type === "bomb") return "航弹";
    if (type === "nuke") return "战术核弹";
    if (type === "empty") return "空挂架";
    return MISSILES[type]?.name || type;
  }

  _renderHardpoints(def) {
    const panel = document.getElementById("hardpoint-panel");
    if (!panel) return;
    const chosen = this._getLoadout(def);
    if (!chosen) {
      panel.classList.add("hidden");
      panel.innerHTML = "";
      return;
    }
    panel.classList.remove("hidden");
    let internal = 0;
    let external = 0;
    let emptySlots = 0;
    for (let i = 0; i < chosen.length; i++) {
      const type = chosen[i];
      const hp = def.hardpoints[i];
      if (type === "empty") { emptySlots++; continue; }
      const n = hp.count || 1;
      if ((hp.kind || "external") === "internal") internal += n;
      else external += n;
    }
    // The compact strip is a summary only; the actual drag & drop editor is
    // the large "挂载编辑" overlay opened by the button below.
    panel.innerHTML = `<div class="hp-summary">
      <span>内舱 <b>${internal}</b> 发</span>
      <span>外挂 <b>${external}</b> 发</span>
      <span>合计 <b>${internal + external}</b> 发</span>
      ${emptySlots ? `<span>空挂架 <b>${emptySlots}</b></span>` : ""}
      <button id="loadout-edit-btn" class="loadout-edit-btn" type="button">编辑挂载 <em>拖放</em></button>
    </div>`;
    panel.querySelector("#loadout-edit-btn")?.addEventListener("click", () => this.openLoadoutEditor());
  }

  /* ------------------------- loadout editor (DnD) ------------------------- */
  _initLoadoutEditor() {
    this.le = document.getElementById("loadout-editor");
    this.leOpen = false;
    if (!this.le) return;
    document.getElementById("le-close")?.addEventListener("click", () => this.closeLoadoutEditor());
    this.le.addEventListener("pointerdown", ev => {
      if (ev.target === this.le) this.closeLoadoutEditor();
    });
    document.getElementById("le-reset")?.addEventListener("click", () => {
      const def = this.def;
      if (!def?.hardpoints) return;
      this.loadouts.set(def.id, def.hardpoints.map(h => h.default));
      this._refreshLoadoutUI(def);
      this._toast("已恢复默认挂载");
    });
    document.getElementById("le-clear-ext")?.addEventListener("click", () => {
      const def = this.def;
      if (!def?.hardpoints) return;
      const chosen = this._getLoadout(def);
      let n = 0;
      def.hardpoints.forEach((hp, i) => {
        if ((hp.kind || "external") === "external" && hp.types.includes("empty") && chosen[i] !== "empty") {
          chosen[i] = "empty";
          n++;
        }
      });
      this._refreshLoadoutUI(def);
      this._toast(n ? `已取消 ${n} 个外挂挂位` : "没有可取消的外挂");
    });
    window.addEventListener("keydown", ev => {
      if (!this.leOpen) return;
      if (ev.code === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        this.closeLoadoutEditor();
      } else if (ev.code === "Enter") {
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
    }, true);
  }

  openLoadoutEditor() {
    if (!this.def?.hardpoints || !this.le) return;
    this.leOpen = true;
    this.le.classList.remove("hidden");
    this.le.setAttribute("aria-hidden", "false");
    this._renderLoadoutEditor(this.def);
  }

  closeLoadoutEditor() {
    if (!this.le) return;
    this.leOpen = false;
    this.le.classList.add("hidden");
    this.le.setAttribute("aria-hidden", "true");
  }

  _refreshLoadoutUI(def) {
    this._renderHardpoints(def);
    this._updateLoadoutText(def);
    if (this.leOpen) this._renderLoadoutEditor(def);
  }

  _applyLoadoutChoice(def, index, type) {
    const hp = def.hardpoints[index];
    if (!hp || !type || !hp.types.includes(type)) {
      this._toast("该挂位不能使用这个弹种");
      return false;
    }
    const chosen = this._getLoadout(def);
    if (chosen[index] === type) return true;
    chosen[index] = type;
    this._refreshLoadoutUI(def);
    return true;
  }

  _storeInfo(type) {
    if (type === "empty") return { label: "空挂架", sub: "取消挂载" };
    if (type === "bomb") return { label: "航弹", sub: "对地攻击" };
    if (type === "nuke") return { label: "战术核弹", sub: "核打击" };
    const m = MISSILES[type];
    if (!m) return { label: type, sub: "" };
    return { label: m.name, sub: `${Math.round(m.range / 1000)} km · ${m.seeker === "IR" ? "红外制导" : "雷达制导"}` };
  }

  _renderLoadoutEditor(def) {
    if (!this.le) return;
    const chosen = this._getLoadout(def);
    if (!chosen) return;
    const veh = this.le.querySelector("#le-vehicle");
    if (veh) veh.textContent = `${def.name} · ${def.code || def.role || ""}`;

    const ORDER = ["pl15", "pl16", "pl17", "pl10", "bomb", "nuke", "empty"];
    const available = [];
    for (const hp of def.hardpoints) for (const t of hp.types) if (!available.includes(t)) available.push(t);
    available.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));

    // ---- weapon palette (left column) ----
    const paletteEl = this.le.querySelector("#le-palette");
    paletteEl.innerHTML = "";
    for (const t of available) {
      const info = this._storeInfo(t);
      const card = document.createElement("div");
      card.className = `le-card le-palette-item${t === "empty" ? " empty" : ""}`;
      card.draggable = true;
      card.dataset.type = t;
      card.innerHTML = `<i class="le-icon ${t}"></i><span class="le-card-text"><b>${info.label}</b><small>${info.sub}</small></span><span class="le-grip">⋮⋮</span>`;
      paletteEl.appendChild(card);
    }

    // ---- hardpoint cards (center column), grouped internal / external ----
    const slotsEl = this.le.querySelector("#le-slots");
    const slotHtml = (i) => {
      const type = chosen[i];
      const hp = def.hardpoints[i];
      const count = type === "empty" ? 0 : (hp.count || 1);
      const kind = hp.kind || "external";
      const info = this._storeInfo(type);
      return `<div class="le-slot ${kind}${type === "empty" ? " empty" : ""}" draggable="true" data-index="${i}" data-type="${type}" tabindex="0" title="${hp.label || (i + 1)} · 拖放弹种 / 点击循环切换">
        <div class="le-slot-head"><span>${hp.label || (i + 1)}</span><em>${kind === "internal" ? "内舱" : "外挂"} · ${count} 发</em></div>
        <div class="le-slot-body"><i class="le-icon ${type}"></i><b>${info.label}</b>${count > 1 ? `<span class="le-count">×${count}</span>` : ""}</div>
      </div>`;
    };
    const internal = [];
    const external = [];
    for (let i = 0; i < chosen.length; i++) ((def.hardpoints[i].kind || "external") === "internal" ? internal : external).push(i);
    const sumOf = (indices) => indices.reduce((a, i) => a + (chosen[i] === "empty" ? 0 : (def.hardpoints[i].count || 1)), 0);
    let slotsHtml = "";
    if (internal.length) {
      slotsHtml += `<div class="le-group"><div class="le-group-head"><span>内舱挂位</span><em>${sumOf(internal)} 发</em></div><div class="le-grid">${internal.map(slotHtml).join("")}</div></div>`;
    }
    if (external.length) {
      slotsHtml += `<div class="le-group"><div class="le-group-head"><span>外挂挂位</span><em>${sumOf(external)} 发</em></div><div class="le-grid">${external.map(slotHtml).join("")}</div></div>`;
    }
    slotsEl.innerHTML = slotsHtml;

    // ---- live summary (right column) ----
    const byType = {};
    let total = 0;
    let emptySlots = 0;
    let internalTotal = 0;
    let externalTotal = 0;
    for (let i = 0; i < chosen.length; i++) {
      const type = chosen[i];
      if (type === "empty") { emptySlots++; continue; }
      const n = def.hardpoints[i].count || 1;
      byType[type] = (byType[type] || 0) + n;
      total += n;
      if ((def.hardpoints[i].kind || "external") === "internal") internalTotal += n;
      else externalTotal += n;
    }
    const summary = this.le.querySelector("#le-summary");
    const lines = Object.keys(byType).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).map(t => {
      const info = this._storeInfo(t);
      return `<div class="le-sum-line"><i class="le-icon ${t}"></i><span>${info.label}</span><b>×${byType[t]}</b></div>`;
    }).join("");
    summary.innerHTML = `<div class="le-total"><span>合计挂载</span><b>${total}</b><em>发</em></div><div class="le-sum-list">${lines}</div>${emptySlots ? `<div class="le-sum-empty">空挂架 ${emptySlots} 个</div>` : ""}`;
    const stats = this.le.querySelector("#le-stats");
    stats.innerHTML = `<div class="le-stat"><span>内舱</span><b>${internalTotal}</b></div><div class="le-stat"><span>外挂</span><b>${externalTotal}</b></div>`;

    // Live drag / stealth trade-off preview for the loadout editor.
    const eff = computeLoadoutEffect(def, chosen);
    const perf = this.le.querySelector("#le-perf");
    if (perf) {
      if (def.plane) {
        const sp = Math.round((eff.maxSpeedMul - 1) * 100);
        const ac = Math.round((eff.accelMul - 1) * 100);
        const stealthHtml = def.plane.stealth != null
          ? `<div class="le-perf-row"><span>隐身系数</span><b class="${eff.externalCount > 0 ? "neg" : ""}">${eff.baseStealth.toFixed(2)} → ${eff.stealth.toFixed(2)}</b><em>${eff.externalCount > 0 ? "外挂暴露 · 隐身↓" : "干净构型"}</em></div>`
          : "";
        perf.innerHTML = `<div class="le-perf-title">挂载影响</div>
          <div class="le-perf-row"><span>极速</span><b class="${sp < 0 ? "neg" : ""}">${sp === 0 ? "—" : sp + "%"}</b><em>外挂 ${eff.externalCount} 发</em></div>
          <div class="le-perf-row"><span>加速</span><b class="${ac < 0 ? "neg" : ""}">${ac === 0 ? "—" : ac + "%"}</b><em>阻力 ${eff.drag.toFixed(1)}</em></div>
          ${stealthHtml}
          <div class="le-perf-note">外挂越多越慢、隐身越差；内舱不占风阻。</div>`;
      } else {
        perf.innerHTML = "";
      }
    }

    // ---- drag & drop wiring ----
    this.le.querySelectorAll(".le-palette-item").forEach(card => {
      card.addEventListener("dragstart", ev => {
        ev.dataTransfer.setData("text/plain", `type:${card.dataset.type}`);
        ev.dataTransfer.effectAllowed = "copy";
        card.classList.add("dragging");
      });
      card.addEventListener("dragend", () => card.classList.remove("dragging"));
    });
    this.le.querySelectorAll(".le-slot").forEach(card => {
      const index = Number(card.dataset.index);
      card.addEventListener("dragstart", ev => {
        ev.dataTransfer.setData("text/plain", `slot:${index}`);
        ev.dataTransfer.effectAllowed = "copyMove";
        card.classList.add("dragging");
      });
      card.addEventListener("dragend", () => card.classList.remove("dragging"));
      const over = ev => {
        ev.preventDefault();
        ev.dataTransfer.dropEffect = "copy";
        card.classList.add("drag-over");
      };
      card.addEventListener("dragover", over);
      card.addEventListener("dragenter", over);
      card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
      card.addEventListener("drop", ev => {
        ev.preventDefault();
        card.classList.remove("drag-over");
        const data = (ev.dataTransfer.getData("text/plain") || "").trim();
        let type = null;
        if (data.startsWith("type:")) type = data.slice(5);
        else if (data.startsWith("slot:")) type = chosen[Number(data.slice(5))] || null;
        this._applyLoadoutChoice(def, index, type);
      });
      card.addEventListener("click", () => {
        const hp = def.hardpoints[index];
        const options = hp.types;
        const cur = options.indexOf(chosen[index]);
        chosen[index] = options[(cur + 1) % options.length];
        this._refreshLoadoutUI(def);
      });
    });
    const trashEl = this.le.querySelector("#le-trash");
    if (trashEl) {
      const overTrash = ev => {
        ev.preventDefault();
        ev.dataTransfer.dropEffect = "move";
        trashEl.classList.add("drag-over");
      };
      trashEl.addEventListener("dragover", overTrash);
      trashEl.addEventListener("dragenter", overTrash);
      trashEl.addEventListener("dragleave", () => trashEl.classList.remove("drag-over"));
      trashEl.addEventListener("drop", ev => {
        ev.preventDefault();
        trashEl.classList.remove("drag-over");
        const data = ev.dataTransfer.getData("text/plain") || "";
        if (!data.startsWith("slot:")) return;
        const index = Number(data.slice(5));
        const hp = def.hardpoints[index];
        if (!hp || (hp.kind || "external") !== "external") {
          this._toast("只能取消外挂导弹");
          return;
        }
        if (!hp.types.includes("empty")) {
          this._toast("该挂位不能取消");
          return;
        }
        chosen[index] = "empty";
        this._refreshLoadoutUI(def);
      });
    }
  }

  _updateLoadoutText(def) {
    const el = document.getElementById("hangar-loadout");
    if (!el) return;
    const chosen = this._getLoadout(def);
    if (!chosen) {
      el.textContent = def.specs.loadout;
      return;
    }
    const counts = {};
    let bombs = 0;
    let nukes = 0;
    for (let i = 0; i < chosen.length; i++) {
      const type = chosen[i];
      const count = def.hardpoints[i]?.count || 1;
      if (type === "empty") { /* nothing loaded */ }
      else if (type === "bomb") bombs += count;
      else if (type === "nuke") nukes += count;
      else counts[type] = (counts[type] || 0) + count;
    }
    const parts = Object.entries(counts).map(([id, n]) => `${MISSILES[id]?.name || id} ×${n}`);
    if (bombs) parts.push(`航弹 ×${bombs}`);
    if (nukes) parts.push(`战术核弹 ×${nukes}`);
    el.textContent = parts.join(" · ") || "无挂载";
  }

  _resize() {
    const parent = this.canvas.parentElement;
    const w = Math.max(100, parent.clientWidth);
    const h = Math.max(100, parent.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.lastFrame = performance.now();
    this._resize();
    this._loop = (now) => {
      if (!this.active) return;
      this._raf = requestAnimationFrame(this._loop);
      const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
      this.lastFrame = now;
      this._update(dt);
      this.renderer.render(this.scene, this.camera);
    };
    this._raf = requestAnimationFrame(this._loop);
  }

  stop() {
    this.closeLoadoutEditor?.();
    this.active = false;
    cancelAnimationFrame(this._raf);
  }

  _update(dt) {
    this.time += dt;
    if (!this.dragging) this.targetRotation += dt * 0.16;
    this.rotation = damp(this.rotation, this.targetRotation, 4, dt);
    this.zoom = damp(this.zoom, this.targetZoom, 5, dt);
    if (this.vehicleGroup) {
      this.vehicleGroup.rotation.y = this.rotation;
      this.vehicleGroup.position.y = Math.sin(this.time * 0.85) * 0.018;
    }
    if (this.ring) this.ring.material.opacity = 0.18 + Math.sin(this.time * 1.4) * 0.06;
    if (this.dust) this.dust.rotation.y += dt * 0.012;

    const baseDist = this.def?.type === "plane"
      ? 18.5 * Math.max(1, Math.cbrt((this.def.plane?.wingspan || 11.3) / 11.3)) * (this.def.id === "j16" ? 1.35 : 1)
      : 14.8;
    const dist = baseDist * this.zoom;
    const azimuth = 0.48;
    const height = this.def?.type === "plane" ? 5.0 : 4.4;
    this.camera.position.set(
      Math.sin(azimuth) * dist,
      height,
      Math.cos(azimuth) * dist
    );
    const targetY = this.def?.type === "plane" ? 2.2 : 1.3;
    this.camera.lookAt(0, targetY, 0);
  }
}
