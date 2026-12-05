// 각자 실행: 방장·참가자 휴대폰이 모두 같은 게임(웹어셈블리)을 직접 돌린다.
// 같은 시드 + 같은 프레임별 버튼 입력 → 모든 휴대폰에서 같은 장면. 영상을 보내지 않으므로 지연은 입력이 오가는 시간뿐이다.
"use strict";

// ───────── 소리 크기(이 휴대폰 소리 끄기 + 따라잡기 중 잠깐 끄기) ─────────
// 게임이 만드는 소리를 휴대폰 스피커 앞의 음량 노드 하나로 모은다(게임이 소리를 만들기 전에 설치).
const SoundGate = (() => {
  const gains = new Map(); // AudioContext → GainNode
  let userMuted = false, catchup = false;
  const origConnect = AudioNode.prototype.connect;
  const origDisconnect = AudioNode.prototype.disconnect;
  const isDest = d => typeof AudioDestinationNode !== "undefined" && d instanceof AudioDestinationNode;
  const level = () => (userMuted || catchup ? 0 : 1);
  function gainFor(ctx) {
    let g = gains.get(ctx);
    if (!g) {
      g = ctx.createGain();
      g.gain.value = level();
      origConnect.call(g, ctx.destination);
      gains.set(ctx, g);
    }
    return g;
  }
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (isDest(dest) && this !== gains.get(dest.context)) {
      origConnect.call(this, gainFor(dest.context), ...rest);
      return dest;
    }
    return origConnect.call(this, dest, ...rest);
  };
  AudioNode.prototype.disconnect = function (dest, ...rest) {
    if (isDest(dest)) {
      const g = gains.get(dest.context);
      if (g && this !== g) { try { origDisconnect.call(this, g); } catch { /* 무시 */ } return; }
    }
    return origDisconnect.call(this, dest, ...rest);
  };
  const apply = () => { for (const g of gains.values()) g.gain.value = level(); };
  // 휴대폰은 사용자가 화면을 만질 때만 소리를 켤 수 있으므로, 만질 때마다 멈춘 소리를 다시 켠다
  const resume = () => { for (const c of gains.keys()) if (c.state === "suspended") c.resume().catch(() => {}); };
  ["pointerdown", "touchend", "keydown"].forEach(ev => window.addEventListener(ev, resume, { capture: true, passive: true }));
  return {
    setMuted(m) { userMuted = !!m; apply(); },
    get muted() { return userMuted; },
    setCatchup(c) { if (catchup !== !!c) { catchup = !!c; apply(); } },
    resume,
  };
})();

// ───────── 게임 ─────────
const Game = {
  ready: false,    // 게임 파일을 다 받고 frame 0에서 기다리는 중
  started: false,  // 시드를 받아 진행을 시작함
  seed: 0,
  frame: 0,        // 지금까지 진행한 프레임 수(다음에 진행할 프레임 번호)

  load({ canvas, onStatus, onReady, onError }) {
    if (window.Module) return;
    canvas.addEventListener("contextmenu", e => e.preventDefault());
    window.Module = {
      canvas,
      locateFile: f => "game/" + f + (f.endsWith(".data") ? "" : "?v=" + GAME_BUILD),  // 데이터(50MB)는 바뀔 때만 이름표를 바꾼다
      print: t => console.log(t),
      printErr: t => console.warn(t),
      setStatus: t => {
        if (Game.ready || !onStatus) return;
        const m = /\((\d+)\/(\d+)\)/.exec(t || "");
        onStatus(m ? `게임 파일 받는 중… ${Math.floor(m[1] / m[2] * 100)}%` : (t ? "게임 준비 중…" : ""));
      },
      // 각자 실행 켜기(게임이 시작 시드를 고정하고, 스스로 진행하지 않으며, 실제 키보드·게임패드 이벤트를 버림).
      // 설정 파일도 휴대폰마다 다르면 장면이 갈라지므로 저장된 설정을 불러오지 않는다(모두 기본 설정).
      preRun: [() => { ENV.SMW_LS = "1"; }],
      // onRuntimeInitialized는 게임 초기화(main)보다 먼저 불린다 → 게임이 frame 0에서 기다리는 상태가 된 것을 확인한 뒤 준비 완료
      onRuntimeInitialized: () => {
        const wait = setInterval(() => {
          let mode = 0;
          try { mode = Module._smw_ls_mode(); } catch { /* 아직 */ }
          if (mode !== 1) return;
          clearInterval(wait);
          Game.ready = true;
          // 창이 640×480으로 만들어지면 화면 맞춤(CSS 크기)을 다시 건다
          const unboot = setInterval(() => { if (canvas.width >= 640 && canvas.height >= 480) { canvas.classList.remove("boot"); clearInterval(unboot); } }, 100);
          if (onReady) onReady();
        }, 50);
      },
    };
    window.addEventListener("error", e => { if (!Game.ready && onError) onError("게임을 켜지 못했어요: " + (e.message || e)); });
    const sc = document.createElement("script");
    sc.src = "game/smw.js?v=" + GAME_BUILD;
    sc.onerror = () => { if (onError) onError("게임 파일을 찾지 못했어요(game/smw.js)."); };
    document.body.appendChild(sc);
  },

  start(seed) {
    if (!this.ready || this.started) return false;
    this.seed = seed >>> 0;
    if (!Module._smw_ls_start(this.seed)) { console.warn("게임 시작 실패(대기 상태가 아님)"); return false; }
    this.started = true;
    this.frame = 0;
    return true;
  },

  // packed = 1P | 2P<<8 | 3P<<16 | 4P<<24 (각 8비트 = 패드 비트)
  step(packed, present) {
    Module._smw_ls_frame(packed & 255, (packed >>> 8) & 255, (packed >>> 16) & 255, packed >>> 24, present ? 1 : 0);
    this.frame++;
  },
  hash() { return Module._smw_ls_hash() >>> 0; },
  inGame() { return !!Module._smw_in_game(); },
  getPlayer(i) { return Module._smw_get_player(i); },
  setPlayer(i, c) { return Module._smw_set_player(i, c); },
};

const HASH_EVERY = 60;     // 이 간격(프레임)마다 방장이 상태 요약을 함께 보내 어긋남을 확인한다
const CHUNK = 1500;        // 따라잡기용 기록을 나눠 보내는 크기(프레임)
const packMasks = m => ((m[0] & 255) | ((m[1] & 255) << 8) | ((m[2] & 255) << 16) | ((m[3] & 255) << 24)) >>> 0;
