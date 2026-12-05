// 참가자 화면: 방장 휴대폰에 연결해 게임 화면·소리를 받고, 터치 패드 입력을 보낸다. 끊기면 자동으로 다시 연결.
"use strict";

const J = { code: "", name: "", peer: null, conn: null, seat: null, mask: 0, leaving: false, retry: 0, lastPong: 0 };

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

async function connect() {
  if (J.leaving) return;
  showLoading("방장에게 연결하는 중…");
  setNet("연결 중…", "wait");
  if (J.peer && !J.peer.destroyed) { try { J.peer.destroy(); } catch { /* 무시 */ } }
  const peer = new Peer(await peerOptions());
  J.peer = peer;
  peer.on("open", () => {
    const conn = peer.connect(PEER_PREFIX + J.code, { metadata: { kind: "guest" }, reliable: true });
    J.conn = conn;
    const timer = setTimeout(() => { if (!conn.open) { showLoading("방을 찾지 못했어요. 방 코드를 확인하세요. 다시 시도 중…"); reconnectLater(); } }, 15000);
    conn.on("open", () => {
      clearTimeout(timer);
      J.retry = 0;
      setNet("연결됨", "ok");
      conn.send({ t: "hello", cid: myId(), name: J.name });
      sendInput();
    });
    conn.on("data", onHostMessage);
    conn.on("close", () => { if (J.conn === conn) reconnectLater(); });
    conn.on("error", () => { if (J.conn === conn) reconnectLater(); });
  });
  peer.on("call", call => {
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
  });
  peer.on("error", err => {
    console.warn("Peer 오류", err.type, err);
    if (err.type === "peer-unavailable") showLoading("방이 없어요. 방장 화면의 방 코드를 확인하세요. 다시 시도 중…");
    reconnectLater();
  });
  peer.on("disconnected", () => { if (!peer.destroyed) setTimeout(() => peer.reconnect(), 1500); });
}

let reconnectTimer = 0;
function reconnectLater() {
  if (J.leaving || reconnectTimer) return;
  setNet("다시 연결 중…", "wait");
  const wait = Math.min(1000 * Math.pow(1.6, J.retry++), 8000);
  reconnectTimer = setTimeout(() => { reconnectTimer = 0; connect(); }, wait);
}

function onHostMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.t === "seat") {
    J.seat = msg.slot;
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
    setNet(`${rtt}ms`, rtt < 80 ? "ok" : rtt < 160 ? "wait" : "bad");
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
