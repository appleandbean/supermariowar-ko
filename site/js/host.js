// 방장 화면: 슈퍼 마리오 워(웹어셈블리)를 이 휴대폰에서 돌리고, 방을 열어 친구 화면에 영상·소리를 보내며
// 친구 터치 입력을 2P~4P로 넣는다. (구조는 Z-Arcade 방장 화면을 따름)
"use strict";

// ───────── 0. 게임 소리를 친구에게도 보내기 위한 가로채기(게임이 소리를 만들기 전에 설치) ─────────
const AudioTap = (() => {
  const nodes = new Map(); // AudioContext → { tap, hostGain }
  const ctxs = new Set();
  let latest = null, hostMuted = false;
  const origConnect = AudioNode.prototype.connect;
  const origDisconnect = AudioNode.prototype.disconnect;
  const isDest = d => typeof AudioDestinationNode !== "undefined" && d instanceof AudioDestinationNode;
  function get(ctx) {
    let n = nodes.get(ctx);
    if (!n && typeof ctx.createMediaStreamDestination === "function") {
      const hostGain = ctx.createGain();
      hostGain.gain.value = hostMuted ? 0 : 1;
      origConnect.call(hostGain, ctx.destination);
      n = { tap: ctx.createMediaStreamDestination(), hostGain };
      nodes.set(ctx, n);
      ctxs.add(ctx);
    }
    return n;
  }
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (isDest(dest) && this !== (nodes.get(dest.context) || {}).hostGain) {
      const n = get(dest.context);
      if (n) {
        latest = n;
        try { origConnect.call(this, n.tap, ...rest); } catch { /* 무시 */ }
        origConnect.call(this, n.hostGain, ...rest);
        return dest;
      }
    }
    return origConnect.call(this, dest, ...rest);
  };
  AudioNode.prototype.disconnect = function (dest, ...rest) {
    if (isDest(dest)) {
      const n = nodes.get(dest.context);
      if (n && this !== n.hostGain) {
        try { origDisconnect.call(this, n.tap); } catch { /* 무시 */ }
        try { origDisconnect.call(this, n.hostGain); } catch { /* 무시 */ }
        return;
      }
    }
    return origDisconnect.call(this, dest, ...rest);
  };
  // 휴대폰은 사용자가 화면을 만질 때만 소리를 켤 수 있으므로, 만질 때마다 멈춘 소리를 다시 켠다
  const resume = () => { for (const c of ctxs) if (c.state === "suspended") c.resume().catch(() => {}); };
  ["pointerdown", "touchend", "keydown"].forEach(ev => window.addEventListener(ev, resume, { capture: true, passive: true }));
  return {
    track() { const t = latest && latest.tap.stream.getAudioTracks()[0]; return t && t.readyState === "live" ? t : null; },
    setHostMuted(m) { hostMuted = m; for (const n of nodes.values()) n.hostGain.gain.value = m ? 0 : 1; },
    resume,
  };
})();

// ───────── 1. 상태 ─────────
const QUALITY = {
  low: { bitrate: 500_000, fps: 30, scale: 2 },
  mid: { bitrate: 1_200_000, fps: 60, scale: 1 },
  high: { bitrate: 2_500_000, fps: 60, scale: 1 },
};
const S = {
  ready: false,       // 게임 준비 끝
  peer: null, code: null,
  slots: [{ host: true, name: "방장" }, null, null, null],
  masks: [0, 0, 0, 0],
  autoNone: [false, false, false, false],
  spectators: new Map(),
  reserved: new Map(), // cid → { slot, until } 잠깐 끊긴 친구 자리 맡아 두기
  stream: null, audioTrack: null,
  quality: localStorage.getItem("smwko.quality") || "mid",
  muted: localStorage.getItem("smwko.hostMuted") === "1",
};
const MAX_SPECTATORS = 3;
const INPUT_TIMEOUT = 1200;

// ───────── 2. 게임 불러오기 ─────────
function loadGame() {
  const canvas = $("canvas");
  canvas.addEventListener("contextmenu", e => e.preventDefault());
  window.Module = {
    canvas,
    locateFile: f => "game/" + f,
    print: t => console.log(t),
    printErr: t => console.warn(t),
    setStatus: t => {
      if (S.ready) return;
      const m = /\((\d+)\/(\d+)\)/.exec(t || "");
      $("loading").textContent = m ? `게임 파일 받는 중… ${Math.floor(m[1] / m[2] * 100)}%` : (t ? "게임 준비 중…" : "");
    },
    // 게임 설정(%APPDATA% 대신 /libsdl)을 브라우저 저장소(IndexedDB)에 보관: 시작 전에 불러오고, 10초마다 저장
    preRun: [() => {
      try {
        const FS = Module.FS, IDBFS = Module.IDBFS || (FS.filesystems && FS.filesystems.IDBFS);
        if (!FS || !IDBFS) return;
        try { FS.mkdir("/libsdl"); } catch { /* 이미 있음 */ }
        FS.mount(IDBFS, {}, "/libsdl");
        Module.addRunDependency("smwko-save");
        FS.syncfs(true, () => Module.removeRunDependency("smwko-save"));
        let busy = false;
        const save = () => { if (busy) return; busy = true; FS.syncfs(false, () => { busy = false; }); };
        setInterval(save, 10000);
        document.addEventListener("visibilitychange", () => { if (document.hidden) save(); });
      } catch (e) { console.warn("설정 보관 준비 실패", e); }
    }],
    onRuntimeInitialized: () => {
      S.ready = true;
      $("loading").classList.add("hidden");
      for (let i = 1; i < 4; i++) { if (S.slots[i]) setHuman(i); else S.autoNone[i] = true; }
      setInterval(tidySeats, 1000);
      // 창이 640×480으로 만들어지면 화면 맞춤(CSS 크기)을 다시 건다
      const cv = $("canvas");
      const unboot = setInterval(() => { if (cv.width >= 640 && cv.height >= 480) { cv.classList.remove("boot"); clearInterval(unboot); } }, 100);
      startCapture();
      for (const g of allGuests()) ensureCall(g);
    },
  };
  window.addEventListener("error", e => {
    if (!S.ready) $("loading").textContent = "게임을 켜지 못했어요: " + (e.message || e);
  });
  const sc = document.createElement("script");
  sc.src = "game/smw.js";
  sc.onerror = () => { $("loading").textContent = "게임 파일을 찾지 못했어요(game/smw.js)."; };
  document.body.appendChild(sc);
}

// 입력: 바뀐 버튼만 게임에 알린다(누름·뗌)
function applyMask(slot, m) {
  if (!S.ready || !window.Module || !Module._smw_pad) { S.masks[slot] = 0; return; }
  const prev = S.masks[slot];
  const diff = prev ^ m;
  if (!diff) return;
  S.masks[slot] = m;
  for (let b = 0; b < 8; b++) if (diff & (1 << b)) Module._smw_pad(slot, b, (m >> b) & 1);
}

function setHuman(slot) {
  S.autoNone[slot] = false;
  try { if (S.ready && Module._smw_get_player(slot) !== 1) Module._smw_set_player(slot, 1); } catch { /* 무시 */ }
}

// 친구가 없는 자리가 '사람'으로 남아 있으면(원작 기본값은 2P도 사람) 아무도 조작할 수 없어 팀 선택에서 막힌다.
// 방장 혼자 켰을 때와 친구가 완전히 나갔을 때만 '없음'으로 바꾼다(경기 중이면 메뉴로 돌아온 뒤). 봇·직접 바꾼 값은 건드리지 않는다.
function tidySeats() {
  if (!S.ready || !Module._smw_in_game || Module._smw_in_game()) return;
  for (let i = 1; i < 4; i++) {
    // 경기 중에 들어온 친구: 메뉴로 돌아오면 그 자리를 '사람'으로
    if (S.slots[i]) { try { if (Module._smw_get_player(i) !== 1) Module._smw_set_player(i, 1); } catch { /* 무시 */ } continue; }
    if (!S.autoNone[i]) continue;
    S.autoNone[i] = false;
    try { if (Module._smw_get_player(i) === 1) Module._smw_set_player(i, 0); } catch { /* 무시 */ }
  }
}

// ───────── 3. 화면·소리 송출 ─────────
function startCapture() {
  const canvas = $("canvas");
  try { S.stream = canvas.captureStream(60); } catch (e) { console.warn("화면 캡처 불가", e); S.stream = null; }
  const vt = S.stream && S.stream.getVideoTracks()[0];
  if (vt && "contentHint" in vt) vt.contentHint = "motion";
  // 소리는 게임이 처음 소리를 낼 때 생긴다 → 생기면 친구들에게 다시 걸어 소리를 붙인다
  setInterval(() => {
    const at = AudioTap.track();
    if (at && at !== S.audioTrack) {
      S.audioTrack = at;
      for (const g of allGuests()) ensureCall(g, true);
    }
  }, 1000);
}

function outgoingStream() {
  const ms = new MediaStream();
  const vt = S.stream && S.stream.getVideoTracks()[0];
  if (vt) ms.addTrack(vt);
  if (S.audioTrack) ms.addTrack(S.audioTrack);
  return ms;
}

async function tuneSender(call) {
  const pc = call.peerConnection;
  if (!pc) return;
  const q = QUALITY[S.quality] || QUALITY.mid;
  for (const sender of pc.getSenders()) {
    if (!sender.track || sender.track.kind !== "video") continue;
    try {
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = q.bitrate;
      p.encodings[0].maxFramerate = q.fps;
      p.encodings[0].scaleResolutionDownBy = q.scale;
      p.degradationPreference = "maintain-framerate";
      await sender.setParameters(p);
    } catch (e) { console.warn("송출 설정 실패", e); }
  }
}

function ensureCall(g, force = false) {
  if (!S.ready || !S.stream || !g.conn || !g.connected || g.gone) return;
  if (g.call && !force && g.call.open) return;
  if (g.call) { const old = g.call; g.call = null; try { old.close(); } catch { /* 무시 */ } }
  const call = S.peer.call(g.conn.peer, outgoingStream(), { sdpTransform: sdp => splitAvSync(preferH264(sdp)), metadata: { kind: "screen" } });
  if (!call) return;
  g.call = call;
  const t0 = performance.now();
  const watch = setInterval(() => {
    const st = call.peerConnection && call.peerConnection.connectionState;
    if (st === "connected") { clearInterval(watch); g.callRetry = 0; tuneSender(call); return; }
    // 휴대폰 데이터망은 중계 경로를 찾는 데 오래 걸린다 → 40초까지 기다린다
    if (g.gone || g.call !== call || st === "failed" || st === "closed" || performance.now() - t0 > 40000) {
      clearInterval(watch);
      if (g.call === call && st !== "connected") { g.call = null; try { call.close(); } catch { /* 무시 */ } recallLater(g); }
    }
  }, 300);
  call.on("close", () => { if (g.call === call) { g.call = null; recallLater(g); } });
  call.on("error", e => console.warn("화면 송출 오류", e));
}

// 화면 통화가 실패·종료되면 조작 연결이 살아 있는 동안 잠시 뒤 다시 건다(간격은 점점 늘림)
function recallLater(g) {
  if (g.gone || !g.connected || g.recallTimer) return;
  const wait = Math.min(3000 * Math.pow(1.6, g.callRetry = (g.callRetry || 0) + 1), 20000);
  g.recallTimer = setTimeout(() => { g.recallTimer = 0; if (!g.gone && g.connected && !(g.call && g.call.open)) ensureCall(g, true); }, wait);
}

// ───────── 4. 방(P2P) ─────────
function allGuests() {
  return [...S.slots.slice(1).filter(Boolean), ...S.spectators.values()].filter(g => g.conn && g.connected);
}
function setNet(text, kind) { const n = $("net"); n.textContent = text; n.className = "net " + (kind || ""); }

function openRoom() {
  let code = sessionStorage.getItem("smwko.roomCode") || randomCode();
  let retries = sessionStorage.getItem("smwko.roomCode") ? 6 : 0;
  const tryOpen = async () => {
    S.code = code;
    setNet("연결 중…", "wait");
    const peer = new Peer(PEER_PREFIX + code, await peerOptions());
    S.peer = peer;
    let opened = false;
    peer.on("open", () => {
      opened = true;
      sessionStorage.setItem("smwko.roomCode", code);
      $("roomCode").textContent = code;
      $("inviteCode").textContent = code;
      $("qrBox").innerHTML = qrSvg(joinUrl(code));
      setNet("방 열림", "ok");
    });
    peer.on("connection", onGuestConnection);
    if (!window.SMW_TURN_OK) {
      const refresh = setInterval(async () => {
        if (S.peer !== peer || peer.destroyed) return clearInterval(refresh);
        const servers = await turnServers();
        if (window.SMW_TURN_OK && peer.options && peer.options.config) {
          peer.options.config.iceServers = STUN_SERVERS.concat(servers);
          clearInterval(refresh);
        }
      }, 30000);
    }
    // 중개 서버 재접속 예약은 하나만 둔다(disconnected와 unavailable-id가 겹쳐도 reconnect를 두 번 부르지 않게)
    let rcTimer = 0;
    const scheduleReconnect = (delay, replace = false) => {
      if (rcTimer && !replace) return;
      clearTimeout(rcTimer);
      rcTimer = setTimeout(() => {
        rcTimer = 0;
        if (S.peer !== peer || peer.destroyed || !peer.disconnected) return;
        try { peer.reconnect(); } catch (e) { console.warn("중개 서버 재접속 실패", e); scheduleReconnect(5000); }
      }, delay);
    };
    peer.on("disconnected", () => {
      setNet("중개 서버 재연결 중…", "wait");
      scheduleReconnect(1500);
    });
    peer.on("error", err => {
      console.warn("Peer 오류", err.type, err);
      if (err.type === "unavailable-id" && opened) {
        // 중개 서버에 다시 붙는 중: 서버가 예전 연결을 아직 기억하는 것뿐이다.
        // 방을 새로 만들면 친구들이 모두 끊기고 방 코드까지 바뀌므로, 같은 방으로 조금 뒤 다시 붙는다.
        setNet("중개 서버 재연결 중…", "wait");
        scheduleReconnect(4000, true);
      } else if (err.type === "unavailable-id") {
        peer.destroy();
        if (retries-- > 0) { setTimeout(tryOpen, 2000); return; }
        code = randomCode();
        sessionStorage.removeItem("smwko.roomCode");
        setTimeout(tryOpen, 300);
      } else if (["network", "server-error", "socket-error", "socket-closed"].includes(err.type)) {
        setNet("인터넷 연결 확인 필요", "bad");
      }
    });
  };
  tryOpen();
}

function onGuestConnection(conn) {
  const g = { conn, call: null, name: "친구", cid: null, connected: false, gone: false, slot: -1, lastIn: 0 };
  conn.on("open", () => { g.connected = true; });
  // 휴대폰 데이터망은 연결에 시간이 걸린다(참가자는 40초까지 기다림)
  setTimeout(() => { if (!g.cid && !g.gone) { try { conn.close(); } catch { /* 무시 */ } onGuestGone(g); } }, 45000);
  conn.on("data", msg => onGuestMessage(g, msg));
  conn.on("close", () => onGuestGone(g));
  conn.on("error", () => onGuestGone(g));
}

function seatFor(cid) {
  const r = S.reserved.get(cid);
  if (r && r.until > Date.now() && !S.slots[r.slot]) return r.slot;
  for (let i = 1; i < 4; i++) {
    if (S.slots[i]) continue;
    // 다른 사람이 맡아 둔 자리는 건너뛴다
    const held = [...S.reserved.entries()].some(([c, v]) => c !== cid && v.slot === i && v.until > Date.now());
    if (!held) return i;
  }
  return -1;
}

function onGuestMessage(g, msg) {
  if (!msg || typeof msg !== "object") return;
  switch (msg.t) {
    case "hello": {
      g.cid = String(msg.cid || randomId()).slice(0, 40);
      g.name = String(msg.name || "친구").slice(0, 12);
      // 같은 휴대폰이 다시 들어왔으면 예전 연결을 정리한다
      for (let i = 1; i < 4; i++) {
        const o = S.slots[i];
        if (o && o !== g && o.cid === g.cid) { o.replaced = true; try { o.conn.close(); } catch { /* 무시 */ } clearSlot(i); }
      }
      const slot = seatFor(g.cid);
      if (slot > 0) {
        S.slots[slot] = g; g.slot = slot;
        S.reserved.delete(g.cid);
        setHuman(slot);
        send(g, { t: "seat", slot });
        toast(`${g.name} 님이 ${slot + 1}P로 들어왔어요`);
      } else if (S.spectators.size < MAX_SPECTATORS) {
        S.spectators.set(g.conn.peer, g);
        send(g, { t: "seat", slot: -1 });
        toast(`${g.name} 님이 관전으로 들어왔어요`);
      } else {
        send(g, { t: "full" });
        setTimeout(() => { try { g.conn.close(); } catch { /* 무시 */ } }, 500);
        return;
      }
      pushRoster();
      ensureCall(g);
      break;
    }
    case "in":
      if (g.slot > 0 && S.slots[g.slot] === g) { g.lastIn = Date.now(); applyMask(g.slot, (msg.m | 0) & 0xff); }
      break;
    case "ping":
      send(g, { t: "pong", ts: msg.ts });
      break;
    case "video":
      ensureCall(g, true);
      break;
  }
}

function clearSlot(i) {
  applyMask(i, 0);
  S.slots[i] = null;
  S.autoNone[i] = true;
}

function onGuestGone(g) {
  if (g.gone) return;
  g.gone = true;
  g.connected = false;
  if (g.slot > 0 && S.slots[g.slot] === g) {
    clearSlot(g.slot);
    if (!g.replaced && g.cid) S.reserved.set(g.cid, { slot: g.slot, until: Date.now() + 60_000 });
    if (!g.replaced) toast(`${g.name} 님(${g.slot + 1}P) 연결이 끊겼어요. 60초 동안 자리를 맡아 둡니다`);
  }
  if (g.call) { try { g.call.close(); } catch { /* 무시 */ } g.call = null; }
  if (g.conn && S.spectators.get(g.conn.peer) === g) S.spectators.delete(g.conn.peer);
  pushRoster();
}

function send(g, msg) { try { if (g.conn && g.conn.open) g.conn.send(msg); } catch { /* 무시 */ } }

function pushRoster() {
  const list = S.slots.map((s, i) => s ? { slot: i, name: s.name } : null).filter(Boolean);
  const box = $("roster");
  box.innerHTML = "";
  for (let i = 0; i < 4; i++) {
    const s = S.slots[i];
    const chip = document.createElement("span");
    chip.className = "chip" + (s ? " on" : "");
    chip.style.setProperty("--c", PLAYER_COLORS[i]);
    chip.textContent = `${i + 1}P` + (s ? " " + s.name : "");
    box.appendChild(chip);
  }
  if (S.spectators.size) {
    const sp = document.createElement("span");
    sp.className = "chip";
    sp.textContent = `관전 ${S.spectators.size}`;
    box.appendChild(sp);
  }
  for (const g of allGuests()) send(g, { t: "roster", list, spect: S.spectators.size });
}

// 친구 입력이 끊기면(신호 없음) 버튼을 모두 뗀 것으로 처리
setInterval(() => {
  const now = Date.now();
  for (let i = 1; i < 4; i++) {
    const g = S.slots[i];
    if (g && S.masks[i] && now - g.lastIn > INPUT_TIMEOUT) applyMask(i, 0);
  }
}, 300);

// ───────── 5. 화면 조작 ─────────
function openSheet(id) { $(id).classList.remove("hidden"); }
document.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => b.closest(".sheet").classList.add("hidden")));

$("startBtn").addEventListener("click", () => {
  $("startSheet").classList.add("hidden");
  enterFullscreen();
  WakeLock.init();
  // 소리 허용을 위해 사용자 동작 안에서 빈 소리를 한 번 낸다
  try { const c = new (window.AudioContext || window.webkitAudioContext)(); c.resume(); setTimeout(() => c.close(), 500); } catch { /* 무시 */ }
  loadGame();
  openRoom();
  openSheet("inviteSheet");
});
$("inviteBtn").addEventListener("click", () => openSheet("inviteSheet"));
$("menuBtn").addEventListener("click", () => openSheet("menuSheet"));
$("fsBtn").addEventListener("click", toggleFullscreen);
$("muteBtn").addEventListener("click", () => {
  S.muted = !S.muted;
  localStorage.setItem("smwko.hostMuted", S.muted ? "1" : "0");
  AudioTap.setHostMuted(S.muted);
  $("muteBtn").textContent = S.muted ? "🔇" : "🔊";
  toast(S.muted ? "이 휴대폰 소리 끔(친구에게는 들림)" : "이 휴대폰 소리 켬");
});
$("vibeChk").checked = Vibe.get();
$("vibeChk").addEventListener("change", () => { Vibe.set($("vibeChk").checked); Vibe.buzz(30); });
$("qualitySel").value = S.quality;
$("qualitySel").addEventListener("change", () => {
  S.quality = $("qualitySel").value;
  localStorage.setItem("smwko.quality", S.quality);
  for (const g of allGuests()) if (g.call) tuneSender(g.call);
});
$("leaveBtn").addEventListener("click", () => {
  if (!confirm("방을 닫을까요? 친구들 연결도 끊깁니다.")) return;
  sessionStorage.removeItem("smwko.roomCode");
  try { S.peer && S.peer.destroy(); } catch { /* 무시 */ }
  location.href = "index.html";
});
AudioTap.setHostMuted(S.muted);
$("muteBtn").textContent = S.muted ? "🔇" : "🔊";

// 방장 1P 터치 패드(PC 키보드는 게임이 직접 받으므로 패드 쪽 키보드 처리는 끔)
const hostPad = createPad({ root: $("pad"), keyboard: false, onChange: m => applyMask(0, m) });
pushRoster();

document.addEventListener("visibilitychange", () => {
  if (document.hidden && allGuests().length) console.warn("방장 화면이 가려지면 게임이 멈춥니다");
});
