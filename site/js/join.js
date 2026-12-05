// 참가자 화면: 이 휴대폰도 같은 게임을 직접 돌린다(각자 실행). 방장에게 내 버튼 입력을 보내고,
// 방장이 보내는 프레임별 입력 기록대로 게임을 진행한다. 끊기면 자동으로 다시 연결하고, 놓친 프레임부터 이어 받는다.
"use strict";

const J = { code: "", name: "", peer: null, conn: null, seat: null, mask: 0, leaving: false, retry: 0, lastPong: 0, route: "", attempt: 0,
  queue: [], qh: 0,   // 받았지만 아직 돌리지 않은 프레임 입력(Game.frame 번부터 차례대로). qh = 읽을 위치(큰 배열에서 shift가 느려서)
  cmds: new Map(),    // 프레임 → [[slot, control], …] 자리 설정
  hashes: new Map(),  // 프레임 → 방장 상태 요약
  catching: false, asked: 0, desynced: false };
const AUTO_KEY = "smwko.autojoin";
const qlen = () => J.queue.length - J.qh;

function setNet(text, kind) { const n = $("net"); n.textContent = text; n.className = "net " + (kind || ""); }
function showLoading(t) { const l = $("loading"); l.textContent = t; l.classList.toggle("hidden", !t); }

function start(code, name, auto = false) {
  J.code = code; J.name = name;
  localStorage.setItem("smwko.name", name);
  history.replaceState(null, "", "#" + code);
  $("entry").classList.add("hidden");
  $("app").classList.remove("hidden");
  document.body.classList.add("playing");
  if (!auto) enterFullscreen();
  FullscreenKeeper.init();
  WakeLock.init();
  connect();
  loadGame();
}

// ───── 게임(각자 실행) ─────
function loadGame() {
  Game.load({
    canvas: $("canvas"),
    onStatus: t => { if (isConnected()) showLoading(t); },
    onError: t => showLoading(t),
    onReady: () => { showLoading(isConnected() ? "방장 게임에 맞추는 중…" : "방장에게 연결하는 중…"); sendReady(); },
  });
}

// 방장에게 "여기까지 돌렸으니 그다음부터 보내 달라"고 알린다(처음·다시 연결·기록이 끊겼을 때)
function sendReady() {
  if (!Game.ready || !isConnected() || J.seat === null) return;
  J.queue = []; J.qh = 0; J.cmds.clear(); J.hashes.clear();
  J.asked = Date.now();
  try { J.conn.send({ t: "ready", have: Game.started ? Game.frame : 0, seed: Game.started ? Game.seed : 0 }); } catch { /* 무시 */ }
}

// 방장과 페이지 버전이 다르면 기록 형식이 달라 같이 할 수 없다.
// 이 휴대폰이 옛 버전이면 캐시를 피하는 주소로 새로 불러와 같은 방에 다시 들어가고, 방장이 옛 버전이면 안내한다.
function checkVersion(hostBuild) {
  if (hostBuild === APP_BUILD) { try { sessionStorage.removeItem("smwko.verReload"); } catch { /* 무시 */ } return true; }
  J.leaving = true;
  try { J.peer && J.peer.destroy(); } catch { /* 무시 */ }
  if (hostBuild > APP_BUILD) {
    let tried = false;
    try { tried = sessionStorage.getItem("smwko.verReload") === String(hostBuild); } catch { /* 무시 */ }
    if (!tried) {
      showLoading("방장이 새 버전이에요. 새 버전으로 다시 불러오는 중…");
      try { sessionStorage.setItem("smwko.verReload", String(hostBuild)); sessionStorage.setItem(AUTO_KEY, J.code); } catch { /* 무시 */ }
      const q = new URLSearchParams(location.search); q.set("r", Date.now().toString(36));
      setTimeout(() => location.replace(location.pathname + "?" + q + "#" + J.code), 600);
    } else {
      showLoading("방장과 페이지 버전이 달라요. 몇 분 뒤 이 페이지를 새로고침해 주세요(새 버전이 퍼지는 중).");
    }
  } else {
    showLoading("방장 휴대폰이 옛 버전이에요. 방장이 페이지를 새로고침한 뒤 다시 들어와 주세요.");
  }
  return false;
}

// 처음부터 다시 맞추기: 페이지를 새로 불러와 같은 방에 자동으로 다시 들어간다
function rejoin(why) {
  if (J.desynced) return;
  J.desynced = true;
  // 같은 이유로 계속 되풀이되면(2분 안에 3번) 멈추고 알린다
  let recent = [];
  try { recent = JSON.parse(sessionStorage.getItem("smwko.rejoins") || "[]").filter(t => Date.now() - t < 120000); } catch { /* 무시 */ }
  if (recent.length >= 3) {
    showLoading(why + " 여러 번 다시 맞춰도 계속 어긋나요. 방장과 이 휴대폰 모두 페이지를 새로 열어 주세요.");
    try { sessionStorage.removeItem("smwko.rejoins"); } catch { /* 무시 */ }
    return;
  }
  try { recent.push(Date.now()); sessionStorage.setItem("smwko.rejoins", JSON.stringify(recent)); } catch { /* 무시 */ }
  showLoading(why + " 다시 맞추는 중…");
  try { sessionStorage.setItem(AUTO_KEY, J.code); } catch { /* 무시 */ }
  setTimeout(() => location.reload(), 800);
}

function onLs(msg) {
  const seed = msg.seed >>> 0, from = msg.from | 0;
  if (!Game.started) {
    if (from !== 0) return sendReady();
    Game.start(seed);
  } else if (seed !== Game.seed) {
    return rejoin("방장이 게임을 새로 켰어요.");
  } else if (from > Game.frame + qlen()) {
    return sendReady();                                 // 이 휴대폰이 아직 돌리지 않은 곳부터라면 다시 요청
  }
  J.asked = 0;   // 같은 판이면 겹치는 부분은 onFrames가 건너뛴다(재요청 응답이 두 번 와도 안전)
}

function onFrames(msg) {
  if (!Game.started || J.asked && msg.f > Game.frame + qlen()) return;  // 다시 요청한 기록을 기다리는 중
  const m = Array.isArray(msg.m) ? msg.m : [];
  const next = Game.frame + qlen();
  if (msg.f > next) return sendReady();               // 중간이 빠짐 → 이어 받기 요청
  const end = msg.f + m.length;
  if (end <= next) return;                            // 이미 받은 부분(겹친 응답)
  // 새로 붙는 프레임(next 이상)의 명령·요약만 받는다 → 같은 기록이 두 번 와도 명령이 두 번 쌓이지 않음
  for (const c of msg.c || []) { if (c[0] >= next && c[0] < end) { const a = J.cmds.get(c[0]) || []; a.push([c[1], c[2]]); J.cmds.set(c[0], a); } }
  for (const h of msg.h || []) if (h[0] > next && h[0] <= end) J.hashes.set(h[0], h[1] >>> 0);
  for (let i = next - msg.f; i < m.length; i++) J.queue.push(m[i] >>> 0);
}

function runFrame(present) {
  const f = Game.frame;
  const cs = J.cmds.get(f);
  if (cs) { for (const [slot, ctl] of cs) Game.setPlayer(slot, ctl); J.cmds.delete(f); }
  Game.step(J.queue[J.qh++], present);
  if (J.qh > 4096 && J.qh * 2 > qlen()) { J.queue = J.queue.slice(J.qh); J.qh = 0; }
  const want = J.hashes.get(Game.frame);
  if (want !== undefined) {
    J.hashes.delete(Game.frame);
    const got = Game.hash();
    if (got !== want) {
      console.warn("상태 어긋남", Game.frame, got, want);
      try { J.conn && J.conn.send({ t: "desync", f: Game.frame }); } catch { /* 무시 */ }
      rejoin("방장 화면과 어긋났어요.");
    }
  }
}

// 받은 프레임을 돌린다: 평소에는 한 번에 몇 프레임(화면은 마지막만), 많이 밀렸으면 소리를 끄고 빠르게 따라잡는다
function guestLoop() {
  requestAnimationFrame(guestLoop);
  if (!Game.started || J.desynced || !qlen()) return;
  if (!J.catching && qlen() > 45) { J.catching = true; SoundGate.setCatchup(true); }
  if (J.catching) {
    const t0 = performance.now();
    while (qlen() > 1 && performance.now() - t0 < 30) runFrame(false);
    runFrame(true);
    if (qlen() <= 2) { J.catching = false; SoundGate.setCatchup(false); showLoading(""); }
    else showLoading(`방장 게임 따라잡는 중… ${qlen()}프레임 남음`);
    return;
  }
  const n = Math.min(qlen(), 4);
  for (let i = 0; i < n; i++) runFrame(i === n - 1);
  if (!$("loading").classList.contains("hidden") && isConnected()) showLoading("");
}
requestAnimationFrame(guestLoop);

// ───── 연결 ─────
// 시도마다 번호(J.attempt)를 붙이고, 지금 시도의 이벤트만 처리한다(이전 시도·이전 Peer의 늦은 이벤트는 무시).
const CONNECT_TIMEOUT = 40000;  // 한 번의 시도(중개 서버 접속 + 방장까지 길 찾기) 제한. 휴대폰 데이터망은 중계 경로를 찾는 데 오래 걸린다
const PONG_TIMEOUT = 9000;      // 연결된 뒤 방장 응답이 이만큼 없으면 끊긴 것으로 본다
const SIGNAL_ERRORS = ["network", "server-error", "socket-error", "socket-closed", "disconnected"];
let reconnectTimer = 0;
const isConnected = () => !!(J.conn && J.conn.open);

function dropPeer() {
  const p = J.peer, c = J.conn;
  J.peer = null; J.conn = null;
  if (c) { try { c.close(); } catch { /* 무시 */ } }
  if (p && !p.destroyed) { try { p.destroy(); } catch { /* 무시 */ } }
}

async function connect() {
  if (J.leaving) return;
  cancelReconnect();
  const my = ++J.attempt;
  J.seat = null;
  showLoading("방장에게 연결하는 중…");
  setNet("연결 중…", "wait");
  dropPeer();
  const opts = await peerOptions();
  if (my !== J.attempt || J.leaving) return;          // 기다리는 사이 다른 시도가 시작됨
  let peer;
  try { peer = new Peer(opts); } catch (e) { console.warn("Peer 생성 실패", e); return failAttempt(my, "연결을 준비하지 못했어요."); }
  J.peer = peer;
  const mine = () => my === J.attempt && J.peer === peer && !peer.destroyed;

  // 시도 전체 제한 시간 + 경과 표시(중개 서버의 open이 아예 안 와도 멈춰 있지 않게 connect 시작부터 잰다)
  const t0 = Date.now();
  const tick = setInterval(() => {
    if (!mine() || isConnected()) return clearInterval(tick);
    const label = J.conn ? iceLabel(J.conn) : "중개 서버 접속 중";
    if (Date.now() - t0 > CONNECT_TIMEOUT) {
      clearInterval(tick);
      const hint = window.SMW_TURN_OK === false ? " 중계 서버 정보를 받지 못했어요." : J.retry >= 1 ? " 계속 안 되면 방장과 같은 Wi‑Fi에 연결해 보세요." : "";
      return failAttempt(my, `방장 휴대폰까지 연결하지 못했어요(${label}).${hint}`);
    }
    showLoading(`방장에게 연결하는 중… ${Math.round((Date.now() - t0) / 1000)}초 (${label})`);
  }, 1000);

  peer.on("open", () => {
    // 중개 서버에 다시 붙었을 때도 'open'이 온다 → 협상 중이거나 열린 연결이 있으면 그대로 둔다
    if (!mine() || J.conn) return;
    let conn = null;
    try { conn = peer.connect(PEER_PREFIX + J.code, { metadata: { kind: "guest" }, reliable: true }); } catch (e) { console.warn("연결 생성 실패", e); }
    if (!conn) return failAttempt(my, "방장에게 연결을 만들지 못했어요.");
    J.conn = conn;
    conn.on("open", () => {
      if (!mine() || J.conn !== conn) { try { conn.close(); } catch { /* 무시 */ } return; }
      J.lastPong = Date.now();
      setNet("연결됨", "ok");
      conn.send({ t: "hello", cid: myId(), name: J.name, ver: APP_BUILD });
      sendInput();
      setTimeout(() => routeLabel(conn).then(r => { J.route = r; }), 1500);
      // 재시도 간격은 연결이 한동안 유지된 뒤에만 처음으로 되돌린다(입장 직후 끊김이 반복될 때 빠르게 되풀이하지 않게)
      setTimeout(() => { if (J.conn === conn && conn.open) J.retry = 0; }, 15000);
    });
    conn.on("data", msg => { if (J.conn === conn) onHostMessage(msg); });
    conn.on("close", () => { if (mine() && J.conn === conn) failAttempt(my, "방장과 연결이 끊겼어요."); });
    conn.on("error", e => {
      console.warn("연결 오류", e && e.type, e);
      if (mine() && J.conn === conn && !conn.open) failAttempt(my, "방장에게 연결하지 못했어요.");
    });
  });
  peer.on("call", call => { try { call.close(); } catch { /* 무시 */ } });  // 영상은 쓰지 않는다
  peer.on("error", err => {
    console.warn("Peer 오류", err.type, err);
    if (!mine()) return;                                  // 이전 시도의 늦은 오류
    if (isConnected()) return;                            // 조작 연결이 살아 있으면 어떤 오류도 연결을 부수지 않는다
    if (err.type === "peer-unavailable") return failAttempt(my, "방이 없어요. 방장 화면의 방 코드를 확인하세요.");
    if (SIGNAL_ERRORS.includes(err.type)) return;         // 중개 서버만 끊김 → 아래 재접속과 제한 시간에 맡긴다
    failAttempt(my, `연결 오류(${err.type}).`);
  });
  peer.on("disconnected", () => {
    if (!mine()) return;
    setTimeout(() => { if (mine() && peer.disconnected) { try { peer.reconnect(); } catch (e) { console.warn("중개 서버 재접속 실패", e); } } }, 1500);
  });
}

// 지금 시도를 접고 잠시 뒤 처음부터 다시
function failAttempt(my, why) {
  if (my !== J.attempt || J.leaving) return;
  const c = J.conn; J.conn = null;
  if (c) { try { c.close(); } catch { /* 무시 */ } }
  showLoading(why + " 다시 시도 중…");
  reconnectLater();
}

function cancelReconnect() { if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = 0; } }
function iceLabel(conn) {
  const pc = conn && conn.peerConnection;
  const st = pc ? pc.iceConnectionState : "준비";
  return { new: "준비", checking: "길 찾는 중", connected: "연결됨", completed: "연결됨", disconnected: "불안정", failed: "실패", closed: "닫힘" }[st] || st;
}
// 실제로 쓰는 경로: 직접 연결인지 중계(TURN) 서버를 거치는지
async function routeLabel(conn) {
  try {
    const stats = await conn.peerConnection.getStats();
    let pair = null; const cands = new Map();
    stats.forEach(r => { if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded") pair = r; if (r.type === "local-candidate" || r.type === "remote-candidate") cands.set(r.id, r); });
    if (!pair) return "";
    const l = cands.get(pair.localCandidateId), r = cands.get(pair.remoteCandidateId);
    return (l && l.candidateType === "relay") || (r && r.candidateType === "relay") ? "중계" : "직접";
  } catch { return ""; }
}
function reconnectLater() {
  if (J.leaving || reconnectTimer) return;
  setNet("다시 연결 중…", "wait");
  const wait = Math.min(1000 * Math.pow(1.6, J.retry++), 8000);
  reconnectTimer = setTimeout(() => { reconnectTimer = 0; connect(); }, wait);
}

// 연결 감시: 방장 응답이 끊기면 다시 연결, 기록 요청에 답이 없으면 다시 요청
setInterval(() => {
  if (J.leaving || !isConnected()) return;
  if (Date.now() - J.lastPong > PONG_TIMEOUT) return failAttempt(J.attempt, "방장 응답이 없어요(방장 화면이 꺼졌을 수 있어요).");
  if (J.asked && Date.now() - J.asked > 10000) sendReady();
}, 2000);

function onHostMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  J.lastPong = Date.now();   // 긴 기록을 받는 동안 pong이 뒤로 밀려도 끊긴 것으로 보지 않는다
  if (msg.t === "ls") return onLs(msg);
  if (msg.t === "fr") return onFrames(msg);
  if (msg.t === "seat") {
    if (!checkVersion(msg.ver | 0)) return;
    J.seat = msg.slot;
    if (Game.ready) { showLoading("방장 게임에 맞추는 중…"); sendReady(); }
    else showLoading("게임 파일 받는 중…");
    const b = $("seatBadge");
    if (msg.slot >= 0) {
      b.textContent = `${msg.slot + 1}P`;
      b.style.setProperty("--c", PLAYER_COLORS[msg.slot]);
      b.classList.add("on");
      pad.setEnabled(true);
      toast(`${msg.slot + 1}P로 들어왔어요`);
    } else {
      b.textContent = "관전";
      b.classList.remove("on");
      pad.setEnabled(false);
      toast("자리가 차서 관전으로 들어왔어요");
    }
  } else if (msg.t === "full") {
    J.leaving = true;
    showLoading("방이 가득 찼어요(참가 3명 + 관전 3명).");
  } else if (msg.t === "roster") {
    const box = $("roster");
    box.innerHTML = "";
    const by = new Map((msg.list || []).map(x => [x.slot, x.name]));
    for (let i = 0; i < 4; i++) {
      const chip = document.createElement("span");
      chip.className = "chip" + (by.has(i) ? " on" : "");
      chip.style.setProperty("--c", PLAYER_COLORS[i]);
      chip.textContent = `${i + 1}P` + (by.has(i) ? " " + by.get(i) : "");
      box.appendChild(chip);
    }
  } else if (msg.t === "pong") {
    J.lastPong = Date.now();
    const rtt = Math.round(performance.now() - msg.ts);
    setNet(`${rtt}ms${J.route ? " · " + J.route : ""}`, rtt < 80 ? "ok" : rtt < 160 ? "wait" : "bad");
  }
}

function sendInput() {
  try { if (J.conn && J.conn.open) J.conn.send({ t: "in", m: J.mask }); } catch { /* 무시 */ }
}
// 바뀔 때 바로 + 0.25초마다 현재 상태(방장이 끊김을 알아채도록)
setInterval(sendInput, 250);
setInterval(() => { try { if (J.conn && J.conn.open) J.conn.send({ t: "ping", ts: performance.now() }); } catch { /* 무시 */ } }, 2000);

const pad = createPad({ root: $("pad"), keyboard: true, onChange: m => { J.mask = m; sendInput(); } });

// 화면 조작
document.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => b.closest(".sheet").classList.add("hidden")));
$("menuBtn").addEventListener("click", () => $("menuSheet").classList.remove("hidden"));
$("fsBtn").addEventListener("click", toggleFullscreen);
$("soundBtn").addEventListener("click", () => {
  SoundGate.setMuted(!SoundGate.muted);
  SoundGate.resume();
  $("soundBtn").textContent = SoundGate.muted ? "🔇" : "🔊";
});
$("resyncBtn").addEventListener("click", () => {
  $("menuSheet").classList.add("hidden");
  rejoin("요청에 따라");
});
$("leaveBtn").addEventListener("click", () => {
  J.leaving = true;
  try { J.peer && J.peer.destroy(); } catch { /* 무시 */ }
  location.href = "index.html";
});
$("vibeChk").checked = Vibe.get();
$("vibeChk").addEventListener("change", () => { Vibe.set($("vibeChk").checked); Vibe.buzz(30); });


// 시작: 주소의 #코드가 있으면 이름만 받고 바로
$("nameInput").value = localStorage.getItem("smwko.name") || "";
const preset = normalizeCode(location.hash.slice(1));
if (preset) $("codeInput").value = preset;
$("joinForm").addEventListener("submit", e => {
  e.preventDefault();
  const code = normalizeCode($("codeInput").value);
  if (code.length < 4) { toast("방 코드 4글자를 넣어 주세요"); return; }
  // 소리 허용을 위해 사용자 동작 안에서 빈 소리를 한 번 낸다
  try { const c = new (window.AudioContext || window.webkitAudioContext)(); c.resume(); setTimeout(() => c.close(), 500); } catch { /* 무시 */ }
  start(code, ($("nameInput").value || "친구").trim().slice(0, 12));
});
// 어긋나서 새로 불러온 경우: 같은 방에 바로 다시 들어간다
(() => {
  let auto = null;
  try { auto = sessionStorage.getItem(AUTO_KEY); sessionStorage.removeItem(AUTO_KEY); } catch { /* 무시 */ }
  if (auto && preset === auto && $("nameInput").value) start(auto, $("nameInput").value.trim().slice(0, 12), true);
})();
$("verText").textContent = APP_VERSION_TEXT;
