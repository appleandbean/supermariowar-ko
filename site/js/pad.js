// 휴대폰 터치 패드(Z-Arcade pad.js 를 슈퍼 마리오 워에 맞게 줄임)
// 8방향 십자키 + 점프·달리기·아이템 + 시작. 여러 손가락, 버튼 사이 미끄러지기, 진동, 게임패드, (선택) PC 키보드.
"use strict";

const SMW_BUTTONS = [
  { label: "점프", sub: "확인", bits: [PB.A], pos: [0.72, 0.62], size: 0.46, color: "#e8413c" },
  { label: "달리기", sub: "취소", bits: [PB.B], pos: [0.26, 0.70], size: 0.40, color: "#f2a81d" },
  { label: "아이템", sub: "", bits: [PB.X], pos: [0.40, 0.22], size: 0.34, color: "#3b8ff0" },
];

function createPad({ root, keyboard = true, onChange }) {
  root.innerHTML = "";
  root.classList.add("pad");
  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };

  const dpad = el("div", "pad-dpad");
  const knob = el("div", "pad-knob");
  const ring = el("div", "pad-ring");
  ["up", "down", "left", "right"].forEach(d => ring.appendChild(el("span", "pad-arrow " + d)));
  dpad.append(ring, knob);

  const right = el("div", "pad-buttons");
  for (const b of SMW_BUTTONS) {
    const btn = el("button", "pad-btn");
    btn.type = "button";
    btn.innerHTML = b.label + (b.sub ? `<small>${b.sub}</small>` : "");
    btn.dataset.bits = b.bits.join(",");
    btn.dataset.group = "main";
    btn.style.setProperty("--s", b.size);
    btn.style.setProperty("--c", b.color);
    btn.style.left = (b.pos[0] * 100) + "%";
    btn.style.top = (b.pos[1] * 100) + "%";
    right.appendChild(btn);
  }
  const sys = el("div", "pad-sys");
  const start = el("button", "pad-sysbtn start");
  start.type = "button";
  start.textContent = "시작 · 일시정지";
  start.dataset.bits = String(PB.START);
  start.dataset.group = "sys";
  sys.appendChild(start);

  const left = el("div", "pad-left");
  const rightWrap = el("div", "pad-right");
  left.appendChild(dpad);
  rightWrap.appendChild(right);
  root.append(left, sys, rightWrap);

  const pointers = new Map();
  let dirMask = 0, keyMask = 0, gpMask = 0, mask = 0, enabled = true;
  const DIR_BITS = 0b1111;

  const bitsOf = elm => {
    let m = 0;
    if (elm && elm.dataset.bits) for (const s of elm.dataset.bits.split(",")) m |= 1 << Number(s);
    return m;
  };
  function recompute() {
    let m = dirMask | keyMask | gpMask;
    for (const p of pointers.values()) if (p.kind === "btn" && p.el) m |= bitsOf(p.el);
    if (!enabled) m = 0;
    const held = keyMask | gpMask;
    root.querySelectorAll("[data-bits]").forEach(b => {
      const bm = bitsOf(b);
      b.classList.toggle("down", [...pointers.values()].some(p => p.kind === "btn" && p.el === b) || ((held & bm) === bm && bm !== 0));
    });
    if (m !== mask) {
      const pressedNew = m & ~mask;
      mask = m;
      if (pressedNew) Vibe.buzz(pressedNew & DIR_BITS ? 6 : 10);
      onChange && onChange(mask);
    }
  }

  function updateDpad(x, y) {
    const r = dpad.getBoundingClientRect();
    const dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2);
    const rad = r.width / 2, dist = Math.hypot(dx, dy);
    let m = 0;
    if (dist > rad * 0.16) {
      const ang = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
      const sector = Math.round(ang / 45) % 8;
      const dirs = [[PB.RIGHT], [PB.RIGHT, PB.DOWN], [PB.DOWN], [PB.DOWN, PB.LEFT],
        [PB.LEFT], [PB.LEFT, PB.UP], [PB.UP], [PB.UP, PB.RIGHT]][sector];
      for (const d of dirs) m |= 1 << d;
    }
    const k = Math.min(dist, rad * 0.55) / (dist || 1);
    knob.style.transform = `translate(calc(-50% + ${dx * k}px), calc(-50% + ${dy * k}px))`;
    dpad.classList.toggle("active", m !== 0);
    dirMask = m;
  }
  function releaseDpad() {
    dirMask = 0;
    knob.style.transform = "translate(-50%, -50%)";
    dpad.classList.remove("active");
  }
  function buttonAt(x, y, group) {
    const e = document.elementFromPoint(x, y);
    const b = e && e.closest ? e.closest("[data-bits]") : null;
    if (!b || !root.contains(b)) return null;
    if (group && b.dataset.group !== group) return null;
    return b;
  }

  let dpadPointer = null;
  const onDown = e => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    try { e.target.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
    if (dpad.contains(e.target) || (left.contains(e.target) && !e.target.closest("[data-bits]"))) {
      if (dpadPointer !== null) return;
      dpadPointer = e.pointerId;
      pointers.set(e.pointerId, { kind: "dpad" });
      updateDpad(e.clientX, e.clientY);
    } else {
      const b = buttonAt(e.clientX, e.clientY);
      pointers.set(e.pointerId, { kind: "btn", el: b, group: b ? b.dataset.group : "main" });
    }
    recompute();
  };
  const onMove = e => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    e.preventDefault();
    if (p.kind === "dpad") updateDpad(e.clientX, e.clientY);
    else if (p.group === "main") p.el = buttonAt(e.clientX, e.clientY, "main");
    recompute();
  };
  const end = e => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    pointers.delete(e.pointerId);
    if (p.kind === "dpad") { dpadPointer = null; releaseDpad(); }
    recompute();
  };
  const noMenu = e => e.preventDefault();
  root.addEventListener("pointerdown", onDown, { passive: false });
  root.addEventListener("pointermove", onMove, { passive: false });
  root.addEventListener("pointerup", end);
  root.addEventListener("pointercancel", end);
  root.addEventListener("lostpointercapture", end);
  root.addEventListener("contextmenu", noMenu);

  // PC 키보드(참가자 화면 시험용): 방향키, X=점프, Z=달리기, A=아이템, Enter=시작
  const KEYMAP = { ArrowUp: PB.UP, ArrowDown: PB.DOWN, ArrowLeft: PB.LEFT, ArrowRight: PB.RIGHT,
    KeyX: PB.A, KeyZ: PB.B, KeyA: PB.X, Enter: PB.START };
  const onKey = down => e => {
    if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    const bit = KEYMAP[e.code];
    if (bit === undefined) return;
    e.preventDefault();
    if (down) keyMask |= 1 << bit; else keyMask &= ~(1 << bit);
    recompute();
  };
  const kd = onKey(true), ku = onKey(false);
  if (keyboard) { window.addEventListener("keydown", kd); window.addEventListener("keyup", ku); }

  // 블루투스·USB 게임패드: 0 아래=점프, 2 왼쪽=달리기, 1 오른쪽·3 위=아이템, 9 Start, 12~15 십자키, 왼쪽 스틱
  const GP_MAP = { 0: 1 << PB.A, 2: 1 << PB.B, 1: 1 << PB.X, 3: 1 << PB.X, 9: 1 << PB.START, 8: 1 << PB.START,
    12: 1 << PB.UP, 13: 1 << PB.DOWN, 14: 1 << PB.LEFT, 15: 1 << PB.RIGHT };
  let gpRaf = 0;
  function pollGamepads() {
    gpRaf = 0;
    let m = 0, any = false;
    for (const gp of (navigator.getGamepads ? navigator.getGamepads() : [])) {
      if (!gp || !gp.connected) continue;
      any = true;
      gp.buttons.forEach((b, i) => { if (GP_MAP[i] && b && (b.pressed || b.value > 0.5)) m |= GP_MAP[i]; });
      const x = gp.axes[0] || 0, y = gp.axes[1] || 0;
      if (x < -0.5) m |= 1 << PB.LEFT; else if (x > 0.5) m |= 1 << PB.RIGHT;
      if (y < -0.5) m |= 1 << PB.UP; else if (y > 0.5) m |= 1 << PB.DOWN;
    }
    if (m !== gpMask) { gpMask = m; recompute(); }
    if (any) gpRaf = requestAnimationFrame(pollGamepads);
  }
  const startPoll = () => { if (!gpRaf) gpRaf = requestAnimationFrame(pollGamepads); };
  window.addEventListener("gamepadconnected", () => { toast("🎮 게임패드 연결됨"); startPoll(); });
  window.addEventListener("gamepaddisconnected", startPoll);

  const blur = () => { keyMask = 0; gpMask = 0; pointers.clear(); dpadPointer = null; releaseDpad(); recompute(); };
  window.addEventListener("blur", blur);
  document.addEventListener("visibilitychange", () => { if (document.hidden) blur(); });

  return {
    get mask() { return mask; },
    setEnabled(v) { enabled = !!v; root.classList.toggle("disabled", !enabled); recompute(); },
  };
}
