// 방장 화면: 방을 열고, 이 휴대폰에서 게임을 돌리며 프레임마다 모든 플레이어의 버튼 입력을 친구들에게 보낸다.
// 친구 휴대폰도 같은 게임을 직접 돌리며 이 기록대로 진행한다(각자 실행). 영상은 보내지 않는다.
"use strict";

// ───────── 1. 상태 ─────────
const S = {
  peer: null, code: null,
  slots: [{ host: true, name: "방장" }, null, null, null],
  masks: [0, 0, 0, 0],      // 친구들의 지금 버튼(다음 프레임에 들어감)
  latch: [0, 0, 0, 0],      // 지난 프레임 이후 한 번이라도 눌린 버튼(프레임 사이의 짧은 탭도 한 프레임은 들어가게)
  autoNone: [false, false, false, false],
  spectators: new Map(),
  reserved: new Map(),      // cid → { slot, until } 잠깐 끊긴 친구 자리 맡아 두기
  cmdQueue: [],             // 다음 프레임 앞에 넣을 자리 설정 [slot, control]
  log: [],                  // 프레임별 입력(packMasks)
  cmds: [],                 // [frame, slot, control] — 모든 휴대폰이 같은 프레임에 같은 설정을 넣는다
  hashes: [],               // hashes[k] = (k+1)*HASH_EVERY 프레임을 마친 뒤의 상태 요약
  muted: localStorage.getItem("smwko.hostMuted") === "1",
};
const MAX_SPECTATORS = 3;
const INPUT_TIMEOUT = 1200;
let hostPadMask = 0, hostLatch = 0;

// ───────── 2. 게임 진행(원작 속도 1000/16 = 62.5프레임/초) ─────────
function startGame() {
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];
  Game.start(seed);
  $("loading").classList.add("hidden");
  for (let i = 1; i < 4; i++) { if (S.slots[i]) setHuman(i); else S.autoNone[i] = true; }
  setInterval(tidySeats, 1000);
  for (const g of allGuests()) if (g.wantSync) syncGuest(g, g.wantSync.have, g.wantSync.seed);
  requestAnimationFrame(hostLoop);
}

let last = 0, acc = 0;
function hostLoop(now) {
  requestAnimationFrame(hostLoop);
  if (!last) last = now - 16;
  acc += now - last;
  last = now;
  if (acc > 16 * 6) acc = 16 * 6;  // 화면이 멈췄다 돌아온 경우 따라잡기 상한
  if (acc < 16) return;
  const f0 = Game.frame, ms = [], cs = [], hs = [];
  while (acc >= 16) {
    acc -= 16;
    const f = Game.frame;
    while (S.cmdQueue.length) {
      const [slot, ctl] = S.cmdQueue.shift();
      Game.setPlayer(slot, ctl);
      const c = [f, slot, ctl];
      S.cmds.push(c); cs.push(c);
    }
    const m = packMasks([hostPadMask | hostLatch, S.masks[1] | S.latch[1], S.masks[2] | S.latch[2], S.masks[3] | S.latch[3]]);
    hostLatch = 0; S.latch = [0, 0, 0, 0];
    S.log.push(m); ms.push(m);
    Game.step(m, acc < 16);
    if (Game.frame % HASH_EVERY === 0) {
      const h = Game.hash();
      S.hashes[Game.frame / HASH_EVERY - 1] = h;
      hs.push([Game.frame, h]);
    }
  }
  const msg = { t: "fr", f: f0, m: ms };
  if (cs.length) msg.c = cs;
  if (hs.length) msg.h = hs;
  for (const g of allGuests()) if (g.synced) send(g, msg);
}

// 친구가 준비되면(게임 파일을 다 받음) 시드와 지금까지의 기록을 보낸다. 친구 휴대폰은 이를 빠르게 다시 돌려 따라온다.
// 다시 연결된 친구는 이미 돌린 데까지(have)는 건너뛴다.
function syncGuest(g, have, seed) {
  if (!Game.started) { g.wantSync = { have, seed }; return; }
  g.wantSync = null;
  if (seed !== Game.seed || have > S.log.length) have = 0;  // 다른 판(방장이 새로 켬)이면 처음부터
  send(g, { t: "ls", seed: Game.seed, from: have });
  for (let f = have; f < S.log.length; f += CHUNK) {
    const n = Math.min(CHUNK, S.log.length - f);
    const msg = { t: "fr", f, m: S.log.slice(f, f + n) };
    const cs = S.cmds.filter(c => c[0] >= f && c[0] < f + n);
    if (cs.length) msg.c = cs;
    const hs = [];
    for (let k = Math.ceil((f + 1) / HASH_EVERY); k * HASH_EVERY <= f + n; k++) if (S.hashes[k - 1] !== undefined) hs.push([k * HASH_EVERY, S.hashes[k - 1]]);
    if (hs.length) msg.h = hs;
    send(g, msg);
  }
  g.synced = true;
}

function setHuman(slot) {
  S.autoNone[slot] = false;
  if (Game.started && Game.getPlayer(slot) !== 1) S.cmdQueue.push([slot, 1]);
}

// 친구가 없는 자리가 '사람'으로 남아 있으면(원작 기본값은 2P도 사람) 아무도 조작할 수 없어 팀 선택에서 막힌다.
// 방장 혼자 켰을 때와 친구가 완전히 나갔을 때만 '없음'으로 바꾼다(경기 중이면 메뉴로 돌아온 뒤). 봇·직접 바꾼 값은 건드리지 않는다.
// 바꾸는 것은 모두 기록(cmdQueue)을 거쳐 친구 휴대폰에서도 같은 프레임에 일어난다.
function tidySeats() {
  if (!Game.started || Game.inGame() || S.cmdQueue.length) return;
  for (let i = 1; i < 4; i++) {
    if (S.slots[i]) { if (Game.getPlayer(i) !== 1) S.cmdQueue.push([i, 1]); continue; }
    if (!S.autoNone[i]) continue;
    // 게임은 메인 메뉴에서만 바꿔 주므로, '없음'이 된 것을 확인할 때까지 다시 시도한다
    if (Game.getPlayer(i) === 1) S.cmdQueue.push([i, 0]);
    else S.autoNone[i] = false;
  }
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
  const g = { conn, name: "친구", cid: null, connected: false, gone: false, slot: -1, lastIn: 0, synced: false, wantSync: null };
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
      if ((msg.ver | 0) > APP_BUILD) toast(`${g.name} 님 휴대폰이 더 새 버전이에요. 이 휴대폰 페이지를 새로고침해 주세요`, 6000);
      // 같은 휴대폰이 다시 들어왔으면 예전 연결을 정리한다
      for (let i = 1; i < 4; i++) {
        const o = S.slots[i];
        if (o && o !== g && o.cid === g.cid) { o.replaced = true; try { o.conn.close(); } catch { /* 무시 */ } clearSlot(i); }
      }
      for (const [k, o] of S.spectators) if (o !== g && o.cid === g.cid) { o.replaced = true; S.spectators.delete(k); try { o.conn.close(); } catch { /* 무시 */ } }
      const slot = seatFor(g.cid);
      if (slot > 0) {
        S.slots[slot] = g; g.slot = slot;
        S.reserved.delete(g.cid);
        setHuman(slot);
        send(g, { t: "seat", slot, ver: APP_BUILD });
        toast(`${g.name} 님이 ${slot + 1}P로 들어왔어요`);
      } else if (S.spectators.size < MAX_SPECTATORS) {
        S.spectators.set(g.conn.peer, g);
        send(g, { t: "seat", slot: -1, ver: APP_BUILD });
        toast(`${g.name} 님이 관전으로 들어왔어요`);
      } else {
        send(g, { t: "full" });
        setTimeout(() => { try { g.conn.close(); } catch { /* 무시 */ } }, 500);
        return;
      }
      pushRoster();
      break;
    }
    case "ready":   // 친구 게임이 준비됨(또는 다시 연결됨/기록이 끊겨 다시 요청): have = 친구가 이미 돌린 프레임 수
      if (g.cid) syncGuest(g, Math.max(0, msg.have | 0), (msg.seed >>> 0) || 0);
      break;
    case "in":
      if (g.slot > 0 && S.slots[g.slot] === g) { g.lastIn = Date.now(); S.masks[g.slot] = (msg.m | 0) & 0xff; S.latch[g.slot] |= S.masks[g.slot]; }
      break;
    case "ping":
      send(g, { t: "pong", ts: msg.ts });
      break;
    case "desync":
      console.warn(`${g.name} 님 화면이 어긋남(프레임 ${msg.f})`);
      break;
  }
}

function clearSlot(i) {
  S.masks[i] = 0;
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
    if (g && S.masks[i] && now - g.lastIn > INPUT_TIMEOUT) S.masks[i] = 0;
  }
}, 300);

// ───────── 5. 화면 조작 ─────────
function openSheet(id) { $(id).classList.remove("hidden"); }
document.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => b.closest(".sheet").classList.add("hidden")));

$("startBtn").addEventListener("click", () => {
  $("startSheet").classList.add("hidden");
  enterFullscreen();
  FullscreenKeeper.init();
  WakeLock.init();
  // 소리 허용을 위해 사용자 동작 안에서 빈 소리를 한 번 낸다
  try { const c = new (window.AudioContext || window.webkitAudioContext)(); c.resume(); setTimeout(() => c.close(), 500); } catch { /* 무시 */ }
  Game.load({
    canvas: $("canvas"),
    onStatus: t => { $("loading").textContent = t; },
    onError: t => { $("loading").textContent = t; },
    onReady: startGame,
  });
  openRoom();
  openSheet("inviteSheet");
});
$("inviteBtn").addEventListener("click", () => openSheet("inviteSheet"));
$("menuBtn").addEventListener("click", () => openSheet("menuSheet"));
$("fsBtn").addEventListener("click", toggleFullscreen);
$("muteBtn").addEventListener("click", () => {
  S.muted = !S.muted;
  localStorage.setItem("smwko.hostMuted", S.muted ? "1" : "0");
  SoundGate.setMuted(S.muted);
  $("muteBtn").textContent = S.muted ? "🔇" : "🔊";
  toast(S.muted ? "이 휴대폰 소리 끔" : "이 휴대폰 소리 켬");
});
$("vibeChk").checked = Vibe.get();
$("vibeChk").addEventListener("change", () => { Vibe.set($("vibeChk").checked); Vibe.buzz(30); });
$("leaveBtn").addEventListener("click", () => {
  if (!confirm("방을 닫을까요? 친구들 연결도 끊깁니다.")) return;
  sessionStorage.removeItem("smwko.roomCode");
  try { S.peer && S.peer.destroy(); } catch { /* 무시 */ }
  location.href = "index.html";
});
SoundGate.setMuted(S.muted);
$("muteBtn").textContent = S.muted ? "🔇" : "🔊";

// 방장 1P 터치 패드(블루투스 게임패드·PC 키보드 포함). 게임은 실제 키보드를 직접 받지 않는다(모든 입력이 기록을 거침).
const hostPad = createPad({ root: $("pad"), keyboard: true, onChange: m => { hostPadMask = m; hostLatch |= m; } });
pushRoster();

document.addEventListener("visibilitychange", () => {
  if (document.hidden && allGuests().length) console.warn("방장 화면이 가려지면 모두의 게임이 멈춥니다");
});
$("verText").textContent = APP_VERSION_TEXT;
