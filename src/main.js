import { HUD } from "./ui/HUD.js";
import { Hangar } from "./ui/Hangar.js";
import { Game } from "./core/Game.js";
import { getVehicle } from "./data/vehicles.js";
import { preloadJ16 } from "./vehicles/J16Model.js";
import { preloadZTZ99A } from "./vehicles/ZTZ99AModel.js";
import { preloadJ20 } from "./vehicles/J20Model.js";
import { preloadHQ19 } from "./vehicles/HQ19Model.js";
import { preloadWTModel } from "./vehicles/WTModels.js";
import { isModelEnabled } from "./core/ModelSettings.js";
import { Net } from "./net/Net.js";
import { preloadMissile } from "./combat/MissileModel.js";

const hangarScreen = document.getElementById("hangar-screen");
const battleScreen = document.getElementById("battle-screen");
const gameCanvas = document.getElementById("game-canvas");
const loadingOverlay = document.getElementById("loading-overlay");
const loadingFill = document.getElementById("loading-fill");
const loadingPercent = document.getElementById("loading-percent");
const loadingStatus = document.getElementById("loading-status");
const loadingTip = document.querySelector(".loading-tip");
const loadingError = document.getElementById("loading-error");
const loadingErrorMsg = document.getElementById("loading-error-msg");

const hud = new HUD({});
let game = null;
let net = null;
let starting = false;
let lastVehicleId = null;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));

const TIPS = [
  "提示：炮塔侧面装甲通常是最薄弱的部位。",
  "提示：跳弹角度大于约 70° 时，穿甲弹很可能无法击穿。",
  "提示：占领 A 点会持续消耗敌方票数。",
  "提示：飞机投弹时，保持低空水平飞行可以提高命中率。",
  "提示：被击穿后，观察右下角乘员与模块状态。"
];

const STAGES = [
  [8, "正在建立战术链路…"],
  [22, "生成地形与植被…"],
  [40, "部署装甲单位与防空阵地…"],
  [58, "同步战场数据…"],
  [74, "校准弹道与损伤模型…"],
  [88, "载入作战简报…"]
];

function setProgress(value, text) {
  loadingFill.style.width = `${value}%`;
  loadingPercent.textContent = `${Math.round(value)}%`;
  if (text) loadingStatus.textContent = text;
}

function showFatal(message) {
  document.exitPointerLock?.();
  loadingError.classList.remove("hidden");
  loadingStatus.textContent = "部署失败";
  loadingPercent.textContent = "!";
  loadingFill.style.background = "#c95343";
  loadingErrorMsg.textContent = message;
  loadingTip.textContent = "请确认使用最新版 Chrome / Edge，并在浏览器设置中开启硬件加速（WebGL2）。";
}

function resetLoading() {
  loadingError.classList.add("hidden");
  loadingFill.style.background = "";
  loadingPercent.textContent = "0%";
  loadingStatus.textContent = "正在准备出击…";
}

function checkWebGL2() {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

async function startBattle(vehicleId, loadout) {
  if (starting || game) return;
  starting = true;
  lastVehicleId = vehicleId;
  hud.hideOverlays();
  document.exitPointerLock?.();

  hangarScreen.classList.remove("active");
  battleScreen.classList.add("active");
  hud.root.classList.remove("hidden");
  document.querySelectorAll("#pause-overlay,#death-overlay,#result-overlay,#help-overlay").forEach(el => el.classList.add("hidden"));
  loadingOverlay.classList.remove("hidden");
  resetLoading();
  loadingTip.textContent = TIPS[Math.floor(Math.random() * TIPS.length)];
  setProgress(2, "正在准备出击…");

  // Pointer lock must be requested inside the click gesture.
  try {
    gameCanvas.requestPointerLock();
  } catch {}

  if (!checkWebGL2()) {
    showFatal("当前浏览器没有可用的 WebGL2 上下文。\n常见原因：浏览器版本过旧、硬件加速被关闭，或远程桌面/虚拟机禁用了 GPU。");
    starting = false;
    return;
  }

  await nextFrame();
  await sleep(180);
  for (const [pct, text] of STAGES) {
    setProgress(pct, text);
    await sleep(pct < 60 ? 95 : 70);
  }

  const def = getVehicle(vehicleId);
  const chosen = loadout || hangar.loadouts.get(vehicleId);
  if (chosen) def.__selectedLoadout = chosen;
  else delete def.__selectedLoadout;
  try {
    if (def.id === "ztz99a") {
      setProgress(93, "载入 ZTZ-99A 车体与炮塔…");
      try {
        await preloadZTZ99A();
      } catch (err) {
        console.warn("[IRON THUNDER] ZTZ-99A GLB unavailable, using procedural fallback:", err);
      }
    }
    for (const id of ["bf109f4", "p51d", "su35", "t34-85", "tiger-h1", "q5", "nuke"]) {
      setProgress(90, "载入战机模型…");
      try {
        await preloadWTModel(id);
      } catch (err) {
        // T-34 GLB may not be downloaded yet; procedural fallback is fine.
      }
    }
    if (def.id === "hq19" && isModelEnabled("hq19")) {
      setProgress(93, "载入 HQ-19 防空车模型…");
      try {
        await preloadHQ19();
      } catch (err) {
        console.warn("[IRON THUNDER] HQ-19 GLB unavailable, using procedural fallback:", err);
      }
    }
    if (def.id === "j20" && isModelEnabled("j20")) {
      setProgress(93, "载入 J-20 与导弹模型…");
      try {
        await Promise.allSettled([preloadJ20(), preloadMissile()]);
      } catch (err) {
        console.warn("[IRON THUNDER] J-20 GLB unavailable, using procedural fallback:", err);
      }
    }
    if (def.id === "j16" && isModelEnabled("j16")) {
      setProgress(93, "载入 J-16 与导弹模型…");
      try {
        const results = await Promise.allSettled([preloadJ16(), preloadMissile()]);
        for (const result of results) {
          if (result.status === "rejected") {
            console.warn("[IRON THUNDER] J-16 / missile GLB unavailable, using procedural fallback:", result.reason);
          }
        }
      } catch (err) {
        console.warn("[IRON THUNDER] J-16 / missile GLB unavailable, using procedural fallback:", err);
      }
    }
    await nextFrame();
    game = new Game({
      canvas: gameCanvas,
      hud,
      def,
      onExit: returnToHangar,
      net,
      netVehicle: vehicleId
    });
    setProgress(100, "部署完成");
    loadingStatus.textContent = "部署完成";
    await sleep(280);
    loadingOverlay.classList.add("hidden");
    starting = false;
  } catch (err) {
    console.error("[IRON THUNDER] battle initialization failed:", err);
    showFatal(`${err?.name || "Error"}: ${err?.message || err}\n\n请刷新页面重试；如果重复出现，请把这段信息发给我。`);
    starting = false;
  }
}

function returnToHangar() {
  if (game) {
    const dying = game;
    game = null;
    if (!dying.disposed) dying.quit();
  }
  document.exitPointerLock?.();
  battleScreen.classList.remove("active");
  hangarScreen.classList.add("active");
  hud.hide();
  loadingOverlay.classList.add("hidden");
  loadingError.classList.add("hidden");
  starting = false;
  setTimeout(() => hangar.start(), 60);
}

document.getElementById("loading-retry-btn").addEventListener("click", () => {
  if (lastVehicleId) startBattle(lastVehicleId);
});
document.getElementById("loading-back-btn").addEventListener("click", returnToHangar);

const hangar = new Hangar({
  onDeploy: startBattle
});

// A tasteful entrance: reveal the hangar after the first frame.
requestAnimationFrame(() => {
  hangar.start();
  document.body.classList.add("ready");
  if (isModelEnabled("j16")) preloadJ16().catch(err => console.warn("[IRON THUNDER] J-16 model unavailable, using procedural fallback:", err));
  preloadZTZ99A().catch(err => console.warn("[IRON THUNDER] ZTZ-99A model unavailable, using procedural fallback:", err));
  if (isModelEnabled("j20")) preloadJ20().catch(err => console.warn("[IRON THUNDER] J-20 model unavailable, using procedural fallback:", err));
  if (isModelEnabled("hq19")) preloadHQ19().catch(err => console.warn("[IRON THUNDER] HQ-19 model unavailable, using procedural fallback:", err));
  preloadMissile().catch(err => console.warn("[IRON THUNDER] missile model unavailable, using procedural fallback:", err));
});

window.addEventListener("keydown", (e) => {
  if (e.code === "Enter" && hangarScreen.classList.contains("active") && !starting) {
    startBattle(hangar.selectedId);
  }
});

/* ------------------------------ networking UI ----------------------------- */
const netModal = document.getElementById("net-modal");
let netLastStatus = "未连接";
const netBtn = document.getElementById("net-btn");
const netStatusEl = document.getElementById("net-status");
const netRoomEl = document.getElementById("net-room");
const netNameEl = document.getElementById("net-name");
const netUrlEl = document.getElementById("net-url");

const saveNet = () => {
  try {
    localStorage.setItem("iron-thunder.net", JSON.stringify({
      room: netRoomEl.value, name: netNameEl.value, url: netUrlEl.value
    }));
  } catch {}
};
const loadNet = () => {
  try {
    const saved = JSON.parse(localStorage.getItem("iron-thunder.net") || "null");
    if (saved) {
      if (saved.room) netRoomEl.value = saved.room;
      if (saved.name) netNameEl.value = saved.name;
      if (saved.url) netUrlEl.value = saved.url;
    }
  } catch {}
};
loadNet();
netBtn?.addEventListener("click", () => {
  netModal.classList.toggle("hidden");
  if (!netModal.classList.contains("hidden")) netStatusEl.textContent = net ? (net._statusText || "未连接") : "未连接";
});
document.getElementById("net-close")?.addEventListener("click", () => netModal.classList.add("hidden"));

function makeNet() {
  if (net) net.disconnect();
  saveNet();
  net = new Net({
    url: netUrlEl.value.trim() || "ws://127.0.0.1:8124/ws",
    room: netRoomEl.value.trim() || "iron",
    name: netNameEl.value.trim() || "玩家",
    vehicle: hangar.selectedId,
    onStatus: (text) => { netStatusEl.textContent = text; netLastStatus = text; },
    onLatency: (rtt) => { netStatusEl.textContent = `${netLastStatus} · ${Math.round(rtt)} ms`; },
    onState: () => {},
    onPeers: (peers) => {
      netStatusEl.textContent = peers.length
        ? `已连接 · 房间内 ${peers.length + 1} 人: ${peers.map(p => p.name).join(", ")}`
        : (netStatusEl.textContent || "已连接");
    }
  });
  net.connect();
  return net;
}

document.getElementById("net-host-btn")?.addEventListener("click", async () => {
  const bridge = "http://127.0.0.1:8125";
  // Port: ?port=N (or ?roomport=N) overrides the default 8124.
  const urlParams = new URLSearchParams(location.search);
  const port = Number(urlParams.get("port") || urlParams.get("roomport")) || 8124;
  netStatusEl.textContent = "正在通过本机桥接启动房间服务器…";
  try {
    const res = await fetch(`${bridge}/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ port })
    });
    const data = await res.json();
    if (!data.ok) {
      netStatusEl.textContent = `房间服务器未启动：${data.error || "未知错误"}（请先运行 server/launcher.py 或 server.bat）`;
      return;
    }
    // Point the client at the local server on the requested port.
    // When hosting, always connect the local client to the server we just
    // launched on the chosen port.
    netUrlEl.value = `ws://127.0.0.1:${port}/ws`;
    makeNet();
    netStatusEl.textContent += "（房主：把地址发给朋友，他们用你的 Radmin IP 访问同一端口）";
  } catch (e) {
    // Bridge not running or page not allowed to reach localhost: fall back to
    // connecting to whatever was configured.
    netStatusEl.textContent = "未检测到本机桥接（server/launcher.py），直接连接已有服务器…";
    makeNet();
  }
});
document.getElementById("net-join-btn")?.addEventListener("click", () => {
  makeNet();
});

// Auto-join when the page was opened with ?ws=...&room=...
const params = new URLSearchParams(location.search);
if (params.get("ws") || params.get("room")) {
  if (params.get("ws")) netUrlEl.value = params.get("ws");
  if (params.get("room")) netRoomEl.value = params.get("room");
  if (params.get("name")) netNameEl.value = params.get("name");
  makeNet();
}

window.__ironThunder = { hud, hangar, startBattle, returnToHangar, get game() { return game; }, get net() { return net; }, makeNet };
