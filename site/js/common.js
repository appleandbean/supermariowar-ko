// 슈퍼 마리오 워 모바일 — 공통 코드(Z-Arcade 의 연결·QR·진동 코드를 가져와 줄임)
"use strict";

// 패드 비트 = 게임 안 smw_pad 의 버튼 번호(0 왼쪽 1 오른쪽 2 위 3 아래 4 A 5 B 6 X 7 시작)
const PB = { LEFT: 0, RIGHT: 1, UP: 2, DOWN: 3, A: 4, B: 5, X: 6, START: 7 };
const PLAYER_COLORS = ["#ff4d4d", "#3ddc5a", "#ffd23f", "#4c8dff"]; // 게임 속 팀 색(빨강·초록·노랑·파랑)

// 페이지 버전(정수, 올릴 때마다 1씩). 방장과 참가자가 다르면 참가자가 알아서 새로 불러온다.
const APP_BUILD = 3;
const APP_VERSION_TEXT = "2026-12-06 #" + APP_BUILD + " (각자 실행)";
// 게임 파일(smw.js·smw.wasm) 버전: 다시 빌드하면 바꾼다(휴대폰에 남은 옛 파일을 쓰지 않게)
const GAME_BUILD = "ls2";

const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 헷갈리는 0/O, 1/I/L 제외
const PEER_PREFIX = "smwko-v1-";

const $ = id => document.getElementById(id);

const Vibe = {
  KEY: "smwko.vibe",
  supported: typeof navigator !== "undefined" && typeof navigator.vibrate === "function",
  get() { try { return localStorage.getItem(this.KEY) === "1"; } catch { return false; } },
  set(on) { try { localStorage.setItem(this.KEY, on ? "1" : "0"); } catch { /* 무시 */ } },
  buzz(ms = 8) { if (this.supported && this.get()) { try { navigator.vibrate(ms); } catch { /* 무시 */ } } },
};

// 연결 설정: 처음 서로를 찾을 때만 PeerJS 공개 중개 서버, STUN 공개 서버, TURN 은 js/turn.js
const STUN_SERVERS = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];
let iceCache = null;

function normalizeIce(list) {
  const out = [];
  for (const s of Array.isArray(list) ? list : list ? [list] : []) {
    if (!s || !s.urls) continue;
    const urls = (Array.isArray(s.urls) ? s.urls : [s.urls])
      .filter(u => typeof u === "string" && /^(stun|turns?):/i.test(u) && !/:53(\?|$)/.test(u));
    if (!urls.length) continue;
    const e = { urls };
    if (s.username) e.username = String(s.username);
    if (s.credential) e.credential = String(s.credential);
    out.push(e);
  }
  return out;
}

// TURN 항목이 실제로 쓸 수 있는지: turn(s): 주소 + 사용자명 + 비밀번호가 모두 있어야 한다
const usableTurn = s => [].concat(s.urls).some(u => /^turns?:/i.test(u)) && !!s.username && !!s.credential;

async function turnServers() {
  if (iceCache && iceCache.until > Date.now()) return iceCache.servers;
  let servers = normalizeIce(window.SMW_TURN).filter(s => !/^turns?:/i.test([].concat(s.urls)[0]) || usableTurn(s));
  const url = window.SMW_TURN_URL;
  if (url) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(url, { signal: ctl.signal, cache: "no-store" });
      if (r.ok) {
        const j = await r.json();
        const got = normalizeIce(j && j.iceServers !== undefined ? j.iceServers : j);
        servers = servers.concat(got.filter(s => !/^turns?:/i.test([].concat(s.urls)[0]) || usableTurn(s)));
      }
    } catch (e) { console.warn("TURN 설정을 받지 못함", e); }
    clearTimeout(timer);
  }
  // 쓸 수 있는 TURN이 있을 때만 기억한다(없으면 다음 연결 시도 때 다시 받는다: 중계 없이는 휴대폰 데이터망에서 연결이 안 됨)
  const ok = servers.some(usableTurn);
  iceCache = ok ? { servers, until: Date.now() + 30 * 60e3 } : null;
  window.SMW_TURN_OK = ok;
  return servers;
}

async function peerOptions() {
  const servers = await turnServers();
  const config = { iceServers: STUN_SERVERS.concat(servers), sdpSemantics: "unified-plan" };
  // 시험용: 주소에 ?relay=1 → 직접 연결을 막고 중계(TURN)만 쓴다(휴대폰 데이터망 흉내)
  if (/[?&]relay=1/.test(location.search)) config.iceTransportPolicy = "relay";
  return { debug: 1, config };
}

function randomCode(n = 4) {
  const a = new Uint32Array(n);
  crypto.getRandomValues(a);
  let s = "";
  for (let i = 0; i < n; i++) s += CODE_CHARS[a[i] % CODE_CHARS.length];
  return s;
}
function randomId(n = 12) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, b => b.toString(16).padStart(2, "0")).join("");
}
function normalizeCode(s) { return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8); }
function baseUrl() { return location.origin + location.pathname.replace(/[^/]*$/, ""); }
function joinUrl(code) { return baseUrl() + "join.html#" + code; }

function myId() {
  let id = localStorage.getItem("smwko.cid");
  if (!id) { id = randomId(); localStorage.setItem("smwko.cid", id); }
  return id;
}

const WakeLock = {
  lock: null,
  async on() {
    try { if ("wakeLock" in navigator && document.visibilityState === "visible") this.lock = await navigator.wakeLock.request("screen"); }
    catch { /* 미지원·거부 시 무시 */ }
  },
  init() {
    this.on();
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") this.on(); });
  },
};

function fullscreenSupported() { return !!(document.fullscreenEnabled || document.webkitFullscreenEnabled); }
function isFullscreen() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
async function enterFullscreen() {
  if (!fullscreenSupported() || isFullscreen()) return;
  const el = document.documentElement;
  try {
    if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: "hide" });
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  } catch { /* 무시 */ }
  try { if (screen.orientation && screen.orientation.lock) await screen.orientation.lock("landscape"); } catch { /* 무시 */ }
}
function toggleFullscreen() {
  if (!isFullscreen()) { FullscreenKeeper.userLeft = false; return enterFullscreen(); }
  FullscreenKeeper.userLeft = true;   // 직접 끈 경우에는 다시 켜지 않는다
  if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
  else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
}
// 홈 화면에 추가해서 연 경우(주소창이 원래 없음)
function isStandalone() {
  try { return matchMedia("(display-mode: fullscreen)").matches || matchMedia("(display-mode: standalone)").matches || navigator.standalone === true; }
  catch { return false; }
}

// 게임 중 전체 화면 유지: 브라우저는 '화면을 만진 순간'에만 전체 화면을 허락한다(게임패드 버튼은 해당 안 됨).
// → 전체 화면이 아니면 게임 화면을 만질 때 다시 켜고, 패드만 쓰는 사람을 위해 화면 위에 안내 단추를 띄운다.
const FullscreenKeeper = {
  userLeft: false,
  init() {
    if (!fullscreenSupported() || isStandalone() || this.btn) return;
    const btn = this.btn = document.createElement("button");
    btn.type = "button"; btn.id = "fsHint"; btn.className = "fs-hint hidden";
    btn.textContent = "⛶ 여기를 눌러 전체 화면(주소창 숨기기)";
    btn.addEventListener("click", () => { this.userLeft = false; enterFullscreen(); });
    document.body.appendChild(btn);
    const playing = () => document.body.classList.contains("playing") && !document.querySelector(".sheet:not(.hidden)");
    const update = () => btn.classList.toggle("hidden", isFullscreen() || this.userLeft || !playing());
    document.addEventListener("fullscreenchange", update);
    document.addEventListener("webkitfullscreenchange", update);
    window.addEventListener("pointerup", e => {
      if (this.userLeft || isFullscreen() || !playing()) return;
      if (e.target.closest && e.target.closest(".tb, .sheet, #fsHint")) return;
      enterFullscreen();
    }, true);
    setInterval(update, 1000);
    update();
  },
};

function toast(msg, ms = 2200) {
  let t = $("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), ms);
}

function qrSvg(text, cell = 6) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
}

// H.264 우선(휴대폰 하드웨어 인코더)
function preferH264(sdp) {
  try {
    const lines = sdp.split("\r\n");
    const mIdx = lines.findIndex(l => l.startsWith("m=video"));
    if (mIdx < 0) return sdp;
    const h264 = new Set();
    for (const l of lines) { const m = l.match(/^a=rtpmap:(\d+) H264\/90000/i); if (m) h264.add(m[1]); }
    if (!h264.size) return sdp;
    const parts = lines[mIdx].split(" ");
    const pts = parts.slice(3);
    lines[mIdx] = parts.slice(0, 3).concat(pts.filter(p => h264.has(p)), pts.filter(p => !h264.has(p))).join(" ");
    return lines.join("\r\n");
  } catch { return sdp; }
}

// 소리를 영상과 다른 스트림으로 표시(받는 쪽이 립싱크용으로 영상을 붙잡아 두지 않게)
function splitAvSync(sdp) {
  try {
    const parts = sdp.split(/\r\n(?=m=)/);
    for (let i = 0; i < parts.length; i++) {
      if (!parts[i].startsWith("m=audio")) continue;
      parts[i] = parts[i].replace(/^a=msid:\S+ /gm, "a=msid:smwko-sound ").replace(/^(a=ssrc:\d+ msid:)\S+ /gm, "$1smwko-sound ");
    }
    return parts.join("\r\n");
  } catch { return sdp; }
}
