/**
 * Keyboard / pointer-lock input. The simulation consumes per-frame deltas,
 * keeping the rest of the game independent from browser input details.
 */
export class Input {
  constructor(element) {
    this.element = element;
    this.keys = new Set();
    this.pressedKeys = new Set();
    this.mouseButtons = new Set();
    this.mousePressed = new Set();
    this.deltaX = 0;
    this.deltaY = 0;
    this.wheel = 0;
    this.locked = false;
    this.allowUnlockedLook = false;
    this.enabled = true;
    this.onLockChange = null;

    this._bind();
    // The canvas may already be pointer-locked before this Input is created
    // (the deploy button requests lock immediately). Sync the initial state
    // so mouse-look does not depend on a later pointerlockchange event.
    this.locked = document.pointerLockElement === element;
  }

  _bind() {
    this._onKeyDown = (e) => {
      if (["Space", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
        e.preventDefault();
      }
      // Game shortcuts on Ctrl — stop the browser from cutting (Ctrl+X),
      // viewing page source (Ctrl+U) or opening the menu bar (Alt).
      const ctrl = e.ctrlKey || e.code === "ControlLeft" || e.code === "ControlRight";
      const alt = e.altKey || e.code === "AltLeft" || e.code === "AltRight";
      if ((ctrl && (e.code === "KeyX" || e.code === "KeyU" || e.code === "KeyF")) || (ctrl && alt) ||
          e.code === "AltLeft" || e.code === "AltRight") {
        e.preventDefault();
      }
      if (!this.enabled) return;
      if (!this.keys.has(e.code)) this.pressedKeys.add(e.code);
      this.keys.add(e.code);
    };
    this._onKeyUp = (e) => {
      this.keys.delete(e.code);
    };
    this._onMouseDown = (e) => {
      if (!this.locked && !this.allowUnlockedLook) return;
      if (e.target?.closest?.("button, .overlay, .help-overlay, .hud-actions")) return;
      e.preventDefault();
      if (!this.mouseButtons.has(e.button)) this.mousePressed.add(e.button);
      this.mouseButtons.add(e.button);
    };
    this._onMouseUp = (e) => {
      this.mouseButtons.delete(e.button);
    };
    this._onMouseMove = (e) => {
      if ((!this.locked && !this.allowUnlockedLook) || !this.enabled) return;
      this.deltaX += e.movementX || 0;
      this.deltaY += e.movementY || 0;
    };
    this._onWheel = (e) => {
      if (!this.locked && !this.allowUnlockedLook) return;
      this.wheel += Math.sign(e.deltaY);
    };
    this._onContext = (e) => e.preventDefault();
    this._onLockChange = () => {
      this.locked = document.pointerLockElement === this.element;
      if (!this.locked) {
        this.mouseButtons.clear();
        this.deltaX = 0;
        this.deltaY = 0;
      }
      this.onLockChange?.(this.locked);
    };
    this._onBlur = () => {
      this.keys.clear();
      this.mouseButtons.clear();
    };

    window.addEventListener("keydown", this._onKeyDown, { passive: false });
    window.addEventListener("keyup", this._onKeyUp);
    window.addEventListener("mousedown", this._onMouseDown);
    window.addEventListener("mouseup", this._onMouseUp);
    window.addEventListener("mousemove", this._onMouseMove);
    window.addEventListener("wheel", this._onWheel, { passive: true });
    window.addEventListener("blur", this._onBlur);
    this.element.addEventListener("contextmenu", this._onContext);
    document.addEventListener("pointerlockchange", this._onLockChange);
  }

  requestLock() {
    const el = this.element;
    if (document.pointerLockElement === el) {
      this.locked = true;
      return;
    }
    try {
      const lock = el.requestPointerLock();
      lock?.catch?.(() => {});
    } catch {}
  }

  exitLock() {
    try {
      if (document.pointerLockElement) document.exitPointerLock();
    } catch {}
  }

  key(code) { return this.keys.has(code); }
  pressed(code) { return this.pressedKeys.has(code); }
  mouseDown(button = 0) { return this.mouseButtons.has(button); }
  mouseClicked(button = 0) { return this.mousePressed.has(button); }

  consumeMouseDelta() {
    const d = { x: this.deltaX, y: this.deltaY };
    this.deltaX = 0;
    this.deltaY = 0;
    return d;
  }

  consumeWheel() {
    const w = this.wheel;
    this.wheel = 0;
    return w;
  }

  endFrame() {
    this.pressedKeys.clear();
    this.mousePressed.clear();
  }

  clear() {
    this.keys.clear();
    this.pressedKeys.clear();
    this.mouseButtons.clear();
    this.mousePressed.clear();
    this.deltaX = 0;
    this.deltaY = 0;
  }

  dispose() {
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("keyup", this._onKeyUp);
    window.removeEventListener("mousedown", this._onMouseDown);
    window.removeEventListener("mouseup", this._onMouseUp);
    window.removeEventListener("mousemove", this._onMouseMove);
    window.removeEventListener("wheel", this._onWheel);
    window.removeEventListener("blur", this._onBlur);
    this.element.removeEventListener("contextmenu", this._onContext);
    document.removeEventListener("pointerlockchange", this._onLockChange);
    this.exitLock();
  }
}
