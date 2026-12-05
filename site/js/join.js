// 참가자 화면: 방장 휴대폰에 연결해 게임 화면·소리를 받고, 터치 패드 입력을 보낸다. 끊기면 자동으로 다시 연결.
"use strict";

const J = { code: "", name: "", peer: null, conn: null, seat: null, mask: 0, leaving: false, retry: 0, lastPong: 0, route: "", attempt: 0, lastVideoAsk: 0 };

function setNet(text, kind) { const n = $("net"); n.textContent = text; n.className = "net " + (kind || ""); }
function showLoading(t) { const l = $("loading"); l.textContent = t; l.classList.toggle("hidden", !t); }

function start(code, name) {
  J.code = code; J.name = name;
  localStorage.setItem("smwko.name", name);
  history.replaceState(null, "", "#" + code);
  $("entry").classList.add("hidden");
  $("app").classList.remove("hidden");
  document.body.classList.add("playing");
  enterFullscreen();
  WakeLock.init();
  connect();
}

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
      conn.send({ t: "hello", cid: myId(), name: J.name });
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
  peer.on("call", call => {
    if (!mine()) { try { call.close(); } catch { /* 무시 */ } return; }
    call.answer();
    // 영상과 소리는 따로 묶여 온다(splitAvSync: 소리가 영상 지연에 끌려가지 않게) → 받은 트랙을 한 스트림에 모아 재생
    const ms = new MediaStream();
    const addTrack = t => {
      if (!t || ms.getTracks().includes(t)) return;
      for (const old of ms.getTracks().filter(x => x.kind === t.kind)) ms.removeTrack(old);
      ms.addTrack(t);
      const v = $("video");
      if (v.srcObject !== ms) v.srcObject = ms;
      v.play().catch(() => {});
      if (t.kind === "video") showLoading("");
    };
    const pc = call.peerConnection;
    if (pc) pc.addEventListener("track", e => addTrack(e.track));
    call.on("stream", stream => stream.getTracks().forEach(addTrack));
    call.on("error", e => { console.warn("화면 수신 오류", e); J.lastVideoAsk = 0; });
  });
  peer.on("error", err => {
    console.warn("Peer 오류", err.type, err);
    if (!mine()) return;                                  // 이전 시도의 늦은 오류
    if (isConnected()) {                                  // 조작 연결이 살아 있으면 어떤 오류도 연결을 부수지 않는다
      if (err.type === "webrtc") J.lastVideoAsk = 0;      // 영상 협상 실패 → 곧 방장에게 다시 걸어 달라고 한다
      return;
    }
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

// 연결 감시: 방장 응답이 끊기면 다시 연결, 화면이 안 오면 방장에게 다시 걸어 달라고 한다
setInterval(() => {
  if (J.leaving || !isConnected()) return;
  if (Date.now() - J.lastPong > PONG_TIMEOUT) return failAttempt(J.attempt, "방장 응답이 없어요(방장 화면이 꺼졌을 수 있어요).");
  const v = $("video");
  const hasVideo = v.srcObject && v.srcObject.getVideoTracks().some(t => t.readyState === "live") && v.videoWidth > 0;
  if (J.seat !== null && !hasVideo && Date.now() - J.lastVideoAsk > 12000) {
    J.lastVideoAsk = Date.now();
    try { J.conn.send({ t: "video" }); } catch { /* 무시 */ }
  }
}, 2000);

function onHostMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.t === "seat") {
    J.seat = msg.slot;
    J.lastVideoAsk = Date.now();   // 방장이 지금 화면을 걸고 있으니 12초 기다린 뒤에만 다시 요청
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
  const v = $("video");
  v.muted = !v.muted;
  v.play().catch(() => {});
  $("soundBtn").textContent = v.muted ? "🔇" : "🔊";
});
$("videoBtn").addEventListener("click", () => {
  try { J.conn && J.conn.send({ t: "video" }); } catch { /* 무시 */ }
  $("menuSheet").classList.add("hidden");
});
$("leaveBtn").addEventListener("click", () => {
  J.leaving = true;
  try { J.peer && J.peer.destroy(); } catch { /* 무시 */ }
  location.href = "index.html";
});
$("vibeChk").checked = Vibe.get();
$("vibeChk").addEventListener("change", () => { Vibe.set($("vibeChk").checked); Vibe.buzz(30); });

// 첫 화면에서 처음 만지면 소리를 켠다(휴대폰은 사용자 동작이 있어야 소리를 낼 수 있음)
window.addEventListener("pointerdown", function once() {
  const v = $("video");
  if (v.srcObject && v.muted) { v.muted = false; v.play().catch(() => {}); $("soundBtn").textContent = "🔊"; }
  if (!v.muted) window.removeEventListener("pointerdown", once, true);
}, true);

// 시작: 주소의 #코드가 있으면 이름만 받고 바로
$("nameInput").value = localStorage.getItem("smwko.name") || "";
const preset = normalizeCode(location.hash.slice(1));
if (preset) $("codeInput").value = preset;
$("joinForm").addEventListener("submit", e => {
  e.preventDefault();
  const code = normalizeCode($("codeInput").value);
  if (code.length < 4) { toast("방 코드 4글자를 넣어 주세요"); return; }
  start(code, ($("nameInput").value || "친구").trim().slice(0, 12));
});
