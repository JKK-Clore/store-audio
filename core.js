(function () {
  'use strict';

  const BASE  = window.CLORE_BASE;
  const GMXHR = window.GM_xmlhttpRequest;
  if (!BASE) { return; }

  fetch(`${BASE}/config.json?t=${Date.now()}`)
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(init)
    .catch(e => void 0);

  function sheetOf(cfg, branch) {
    const by = cfg && cfg.branches;
    if (!branch || !by || typeof by !== 'object' || Array.isArray(by)) return null;
    const key = Object.keys(by).find((k) => String(k).trim().toUpperCase() === branch);
    const s = key === undefined ? null : by[key];
    return s && typeof s === 'object' && !Array.isArray(s) ? s : null;
  }
  function overlay(base, top) {
    const out = Object.assign({}, base);
    Object.keys(top).forEach((k) => {
      const a = out[k], b = top[k];
      out[k] = a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b) ? overlay(a, b) : b;
    });
    return out;
  }

  function effectiveBranch(rawCfg) {
    const own = String(window.CLORE_BRANCH || '').trim().toUpperCase();
    if (own) return own;
    const a = rawCfg && rawCfg.audio;
    const shaped = a && ((a.byBranch && typeof a.byBranch === 'object' && !Array.isArray(a.byBranch)) || (a.global && typeof a.global === 'object' && !Array.isArray(a.global)));
    const ub = shaped && typeof a.unsignedBranch === 'string' ? a.unsignedBranch.trim().toUpperCase() : '';
    return /^[A-Z]{2,6}$/.test(ub) ? ub : '';
  }
  const PROBE = !!window.CLORE_PROBE;

  const SH = (() => {
    const b = window.CLORE_SHARED;
    if (PROBE || !b || typeof b.get !== 'function' || typeof b.set !== 'function') return null;
    return b;
  })();
  const TAB_ID = SH ? String(SH.tabId || (Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2))) : '';

  const IS_SC = typeof location !== 'undefined' && location.hostname === 'soundcloud.com';
  let scMedia = null;
  let scOnPlay = null;
  const scMuted = new Set();
  if (IS_SC && !PROBE) {
    try {
      const origPlay = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (!this.__cloreOwn) { scMedia = this; if (scOnPlay) { try { scOnPlay(this); } catch (_) {} } }
        return origPlay.apply(this, arguments);
      };
    } catch (e) { }
  }
  function siteMedia() {
    return IS_SC ? scMedia : document.querySelector('video');
  }

  function init(rawCfg) {
    const SHEET = sheetOf(rawCfg, effectiveBranch(rawCfg));
    const cfg = SHEET ? overlay(rawCfg, SHEET) : rawCfg;
    if (SHEET) void 0;
    const monoNow = () => performance.now();
    let clockOffsetMs = 0;
    let clockSyncedMono = -Infinity;
    let clockSyncOk = false;
    let clockSyncing = false;
    const CLOCK_RESYNC_MS = 10 * 60 * 1000;
    const nowReal = () => new Date(Date.now() + clockOffsetMs);

    function fetchServerDate() {
      const url = `${BASE}/config.json?clk=${Date.now()}`;
      const t0 = Date.now();
      if (GMXHR) {
        return new Promise((resolve) => {
          GMXHR({
            method: 'HEAD', url, timeout: 8000,
            headers: { 'Cache-Control': 'no-cache' },
            onload: (res) => {
              const m = /^date:\s*(.+)$/im.exec(res.responseHeaders || '');
              resolve(m ? { server: Date.parse(m[1].trim()), t0, t1: Date.now() } : null);
            },
            onerror: () => resolve(null),
            ontimeout: () => resolve(null),
          });
        });
      }
      return fetch(url, { method: 'HEAD', cache: 'no-store' })
        .then(r => ({ server: Date.parse(r.headers.get('date') || ''), t0, t1: Date.now() }))
        .catch(() => null);
    }

    async function syncClock(reason) {
      if (clockSyncing) return false;
      clockSyncing = true;
      clockSyncedMono = monoNow();
      try {
        let best = null;
        for (let i = 0; i < 3; i++) {
          const s = await fetchServerDate();
          if (!s || !Number.isFinite(s.server)) continue;
          if (!best || (s.t1 - s.t0) < (best.t1 - best.t0)) best = s;
        }
        if (!best) {
          clockSyncOk = false;
          return false;
        }
        const rtt = best.t1 - best.t0;
        const next = best.server + 500 + rtt / 2 - best.t1;
        if (Math.abs(next) > 12 * 3600 * 1000) {
          return false;
        }
        const shift = next - clockOffsetMs;
        clockOffsetMs = next;
        clockSyncOk = true;
        if (Math.abs(shift) > 5000) {
        } else {
        }
        return true;
      } finally {
        clockSyncing = false;
        clockSyncedMono = monoNow();
      }
    }

    let jumpWall = Date.now(), jumpMono = monoNow();
    function detectClockJump() {
      const wall = Date.now(), mono = monoNow();
      const skew = (wall - jumpWall) - (mono - jumpMono);
      jumpWall = wall; jumpMono = mono;
      if (Math.abs(skew) <= 5000) return;
      syncClock('clock-jump');
    }

    function kvGet(key) {
      if (SH) {
        try { const v = SH.get(key); if (typeof v === 'string' && v) return v; } catch (_) {}
      }
      try { return localStorage.getItem(key); } catch (_) { return null; }
    }
    function kvSet(key, value) {
      if (SH) { try { SH.set(key, String(value)); } catch (_) {} }
      try { localStorage.setItem(key, String(value)); } catch (_) {}
    }
    function kvRemove(key) {
      if (SH) { try { SH.set(key, ''); } catch (_) {} }
      try { localStorage.removeItem(key); } catch (_) {}
    }

    const CLOSE_LOG_KEY = 'clore_close_log';
    function loadCloseLog(dateKey) {
      try {
        const raw = JSON.parse(kvGet(CLOSE_LOG_KEY) || 'null');
        if (raw && raw.date === dateKey && Array.isArray(raw.done)) return new Set(raw.done);
      } catch (_) {}
      return new Set();
    }
    function saveCloseLog() {
      kvSet(CLOSE_LOG_KEY, JSON.stringify({
        date: state.closeDateKey, done: [...state.playedCloseOffsets],
      }));
    }
    const markClose   = (min) => { state.playedCloseOffsets.add(min);    saveCloseLog(); };
    const unmarkClose = (min) => { state.playedCloseOffsets.delete(min); saveCloseLog(); };

    const PAUSE_LOG_KEY = 'clore_pause_done';
    const loadPauseDone = (dateKey) => kvGet(PAUSE_LOG_KEY) === dateKey;

    const state = {
      storeClosed: null,
      lastDiffMin: null,
      closeDateKey: null,
      playedCloseOffsets: new Set(),
      closeRetryAt: {},
      quiet: null,
      pauseDone: false,
      stopToken: 0,
      adActive: false,
      adManaged: false,

      chainActive: false,
      unitPlaying: false,
      closePlaying: false,

      currentIsFiller: false,
      fillerAudio: null, fillerGain: null, fillerSource: null,
      fillerResolve: null,

      muteHold: false,
      prevVolume: 1,
      handbackPending: false,

      promoActive: null,
      lastPromoType: 2,
      lastFillerUrl: '',
      nextFiller: '',
      lastAudioAt: monoNow(),
      closeSkipLogged: new Set(),
      tickSource: null,
      lastTickAt: 0,
      tickCounts: { interval: 0, audio: 0, visible: 0, manual: 0, boot: 0 },
    };
    const blobCache = {};
    const activeTracks = new Set();

    const LEASE_KEY = 'leader', LAST_KEY = 'lastAudioAt', PTYPE_KEY = 'lastPromoType', DUCK_KEY = 'duck', PAUSE_CMD_KEY = 'pauseCmd';
    const LEASE_MS = 6000, LEASE_RENEW_MS = 2000, DUCK_TTL_MS = 8000, DUCK_RENEW_MS = 1000, PAUSE_CMD_FRESH_MS = 15000;
    const shared = { leader: !SH, ducking: false, duckWroteAt: 0, remoteDuck: false, pauseSeenAt: 0 };
    function readRaw(key) { if (!SH) return ''; try { const v = SH.get(key); return typeof v === 'string' ? v : ''; } catch (_) { return ''; } }
    function readJson(key) { const v = readRaw(key); if (!v) return null; try { return JSON.parse(v); } catch (_) { return null; } }
    function writeJson(key, o) { if (!SH) return; try { SH.set(key, JSON.stringify(o)); } catch (_) {} }
    function mayAnnounce() { return !SH || shared.leader; }
    function mediaPlaying() { const m = siteMedia(); return !!m && !m.paused && !m.ended; }
    function musicOk() { return mediaPlaying() && audioReady(); }
    function leaderTick() {
      if (!SH) return true;
      const now = Date.now();
      const L = readJson(LEASE_KEY);
      const ok = musicOk();
      if (L && L.tab === TAB_ID) {
        if (!shared.leader) {
          shared.leader = true;
          if (state.closeDateKey) { state.playedCloseOffsets = loadCloseLog(state.closeDateKey); state.pauseDone = loadPauseDone(state.closeDateKey); }
        }
        if (now - (Number(L.at) || 0) >= LEASE_RENEW_MS || !!L.ok !== ok) writeJson(LEASE_KEY, { tab: TAB_ID, at: now, ok });
        return true;
      }
      if (shared.leader) { shared.leader = false; }
      const expired = !L || !(now - Number(L.at) < LEASE_MS);
      if (expired || (ok && !L.ok)) writeJson(LEASE_KEY, { tab: TAB_ID, at: now, ok });
      return false;
    }
    function duckTick() {
      if (!SH) return;
      const now = Date.now();
      const announcing = state.unitPlaying || state.closePlaying;
      if (announcing) {
        if (!shared.ducking || now - shared.duckWroteAt >= DUCK_RENEW_MS) {
          writeJson(DUCK_KEY, { tab: TAB_ID, until: now + DUCK_TTL_MS });
          shared.ducking = true;
          shared.duckWroteAt = now;
        }
      } else if (shared.ducking) {
        shared.ducking = false;
        const mine = readJson(DUCK_KEY);
        if (mine && mine.tab === TAB_ID) writeJson(DUCK_KEY, { tab: TAB_ID, until: 0 });
      }
      const d = readJson(DUCK_KEY);
      const remote = !!d && d.tab !== TAB_ID && Number(d.until) > now;
      if (remote && !shared.remoteDuck) {
        if (!mediaPlaying() && !state.muteHold) return;
        shared.remoteDuck = true;
        engageMute();
      } else if (!remote && shared.remoteDuck) {
        shared.remoteDuck = false;
        if (state.adActive) {
          if (state.adManaged && !state.chainActive && !state.quiet) runAdChain(true);
          return;
        }
        if (!state.chainActive && !state.unitPlaying && !state.closePlaying && !state.handbackPending) restoreVideo(CROSS_MS());
      }
    }
    function followPauseCmd() {
      if (!SH) return;
      const c = readJson(PAUSE_CMD_KEY);
      if (!c || c.tab === TAB_ID || c.date !== state.closeDateKey) return;
      const at = Number(c.at) || 0;
      if (at === shared.pauseSeenAt || Date.now() - at > PAUSE_CMD_FRESH_MS) return;
      shared.pauseSeenAt = at;
      state.pauseDone = true;
      const video = siteMedia();
      if (video && !video.paused) {
        try { video.pause(); } catch (_) {}
      }
    }
    function sinceLastAudioMs() {
      if (SH) {
        const t = Number(readRaw(LAST_KEY));
        if (Number.isFinite(t) && t > 0) return Date.now() - t;
      }
      return monoNow() - state.lastAudioAt;
    }
    function markAudioNow() {
      state.lastAudioAt = monoNow();
      if (SH) { try { SH.set(LAST_KEY, String(Date.now())); } catch (_) {} }
    }
    function seedAudioClock() {
      state.lastAudioAt = monoNow();
      if (!SH) return;
      const t = Number(readRaw(LAST_KEY));
      const age = Date.now() - t;
      if (Number.isFinite(t) && t > 0 && age >= 0 && age < (Number(cfg.audio?.intervalMin) || 0) * 60 * 1000) return;
      try { SH.set(LAST_KEY, String(Date.now())); } catch (_) {}
    }
    if (SH) {
      if (typeof SH.on === 'function') { try { SH.on(DUCK_KEY, () => { try { duckTick(); } catch (_) {} }); } catch (_) {} }
      if (typeof window.addEventListener === 'function') {
        window.addEventListener('pagehide', () => {
          if (shared.leader) writeJson(LEASE_KEY, { tab: '', at: 0, ok: false });
          if (shared.ducking) writeJson(DUCK_KEY, { tab: TAB_ID, until: 0 });
        });
      }
    }
    const CLOSE_LATE_MAX_MIN = 3;
    const TICK_MIN_GAP_MS = 400;
    const CLOSE_LOCK_MIN = 30;
    const QUIET_FROM_MIN = Number.isFinite(Number(cfg.closing?.quietFromMin ?? cfg.closing?.promoOffMin))
      ? Number(cfg.closing.quietFromMin ?? cfg.closing.promoOffMin) : 40;
    const PAUSE_AT_MIN = Number.isFinite(Number(cfg.closing?.pauseAtMin))
      ? Number(cfg.closing.pauseAtMin) : 15;
    const CROSS_MIN_MS = 1500;
    const CROSS_MS = () => Math.min(5000, Math.max(CROSS_MIN_MS, Number(cfg.muteDuringAd?.crossfadeMs) || 0));
    const HANDBACK_WAIT_MAX_MS = 3000;

    let sharedCtx = null;
    function getCtx() {
      if (!sharedCtx || sharedCtx.state === 'closed') {
        sharedCtx = new (window.AudioContext || window.webkitAudioContext)();
        try {
          if (typeof sharedCtx.addEventListener === 'function') {
            sharedCtx.addEventListener('statechange', () => armHeartbeat());
          }
        } catch (_) {}
      }
      if (sharedCtx.state === 'suspended') sharedCtx.resume().catch(() => {});
      return sharedCtx;
    }

    function silentSource(durSec, onEnded) {
      const ctx = sharedCtx;
      if (!ctx || ctx.state !== 'running') return null;
      try {
        const src = ctx.createConstantSource ? ctx.createConstantSource() : ctx.createOscillator();
        const g = ctx.createGain();
        g.gain.value = 0;
        src.connect(g);
        g.connect(ctx.destination);
        let fired = false;
        const done = () => {
          if (fired) return;
          fired = true;
          try { src.disconnect(); g.disconnect(); } catch (_) {}
          onEnded();
        };
        src.addEventListener('ended', done, { once: true });
        const t = ctx.currentTime;
        src.start(t);
        src.stop(t + durSec);
        return { cancel: () => { fired = true; try { src.disconnect(); g.disconnect(); } catch (_) {} } };
      } catch (e) {
        return null;
      }
    }
    function audioWait(ms) {
      return new Promise((resolve) => {
        let done = false;
        let timer;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        const hb = silentSource(ms / 1000, finish);
        timer = setTimeout(finish, hb ? ms + 2500 : ms);
      });
    }

    const hbState = { token: 0, armed: false, armedAt: 0, beats: 0 };
    function armHeartbeat() {
      const ctx = sharedCtx;
      if (!ctx || ctx.state !== 'running') return;
      if (hbState.armed && monoNow() - hbState.armedAt < 3000) return;
      const my = ++hbState.token;
      hbState.armed = true;
      hbState.armedAt = monoNow();
      const ok = silentSource(1, () => {
        if (my !== hbState.token) return;
        hbState.armed = false;
        hbState.beats += 1;
        armHeartbeat();
        runTick('audio');
      });
      if (!ok) hbState.armed = false;
    }
    const STORE_AUDIO_LEVEL_GAIN_ = { 1: 0.35, 2: 0.6, 3: 1, 4: 1.6, 5: 2.5 };
    const STORE_AUDIO_LEVEL_DEFAULT_ = 3;
    const levelOk = (v) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5 ? v : null);
    const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
    const levelFromOldPromo = (v) => { const n = typeof v === 'number' ? v : NaN; return Number.isFinite(n) && n > 0 ? (n < 1.5 ? 3 : n < 2.5 ? 4 : 5) : null; };
    const levelFromOldGain = (v) => { const n = num(v); return Number.isFinite(n) && n > 0 ? (n < 0.458 ? 1 : n < 0.775 ? 2 : n < 1.265 ? 3 : n <= 2 ? 4 : 5) : null; };
    const elementLevel = (t) => {
      if (!t || typeof t !== 'object') return null;
      const lv = levelOk(t.level);
      if (lv !== null) return lv;
      return levelOk(t.volume) !== null ? levelFromOldPromo(t.volume) : null;
    };
    const safeGain = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : 1;
    };
    const STORE_AUDIO_TARGET_LUFS_ = -20;
    const normGain = (url) => {
      const m = cfg.audio && cfg.audio.loudness;
      const v = m && typeof m === 'object' ? m[url] : undefined;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < -70 || v > 0) return 1;
      const db = Math.min(20, Math.max(-12, STORE_AUDIO_TARGET_LUFS_ - v));
      return Math.pow(10, db / 20);
    };
    const withTimeout = (p, ms, fallback) =>
      Promise.race([p, new Promise(r => setTimeout(() => r(fallback), ms))]);

    function closeGain(r, c) {
      const lv = levelOk(r && r.level) ?? (r ? levelFromOldGain(r.volume) : null) ?? levelFromOldGain(c && c.volume) ?? STORE_AUDIO_LEVEL_DEFAULT_;
      return STORE_AUDIO_LEVEL_GAIN_[lv];
    }
    function closePlan() {
      const c = cfg.closing || {};
      const out = [];
      if (Array.isArray(c.recordings)) {
        const seen = new Set();
        for (const r of c.recordings) {
          const min = Number(r && r.offsetMin);
          const url = r && typeof r.url === 'string' ? r.url : '';
          if (!url || !Number.isFinite(min) || min <= 0 || seen.has(min)) continue;
          seen.add(min);
          out.push({ min, url, repeat: Number(r.repeat) === 1 ? 1 : 2, volume: closeGain(r, c) });
        }
        return out;
      }
      for (const m of (Array.isArray(c.offsetsMin) ? c.offsetsMin : [])) {
        out.push({ min: m, url: `${c.baseUrl}${m}m.mp3`, repeat: m === 30 ? 1 : 2, volume: closeGain(null, c) });
      }
      return out;
    }
    function closeSpec(min) {
      const hit = closePlan().find(x => x.min === min);
      if (hit) return hit;
      const c = cfg.closing || {};
      return { min, url: `${c.baseUrl}${min}m.mp3`, repeat: min === 30 ? 1 : 2, volume: closeGain(null, c) };
    }
    const allTracks = [
      ...promoEntries().map(e => e.url),
      ...closePlan().map(x => x.url),
    ];
    if (!PROBE) allTracks.forEach(preload);
    state.nextFiller = pickFiller();
    if (state.nextFiller && !PROBE) preload(state.nextFiller);
    function preload(url) {
      if (!GMXHR) { blobCache[url] = url; return; }
      GMXHR({
        method: 'GET', url, responseType: 'arraybuffer',
        onload: (res) => {
          blobCache[url] = URL.createObjectURL(new Blob([res.response], { type: 'audio/mpeg' }));
        },
        onerror: () => void 0,
      });
    }

    const FADE_AUDIO_STEP_SEC = 0.03;
    const fadeSteps = new Set();
    function stepFades() { [...fadeSteps].forEach((f) => f()); }
    function fadeTo(el, target, ms, onDone) {
      const token = (el.__cloreFade = (el.__cloreFade || 0) + 1);
      el.__cloreFadeActive = true;
      const start = el.volume;
      const t0 = performance.now();
      let timer = null;
      const cancel = () => { fadeSteps.delete(step); clearTimeout(timer); };
      const step = () => {
        if (!fadeSteps.has(step)) return;
        if (el.__cloreFade !== token) { cancel(); return; }
        const p = Math.min((performance.now() - t0) / ms, 1);
        const eased = Math.sin(p * Math.PI / 2);
        el.volume = Math.min(1, Math.max(0, start + (target - start) * eased));
        if (p < 1) return;
        cancel();
        el.__cloreFadeActive = false;
        onDone?.();
      };
      const loop = () => {
        if (!fadeSteps.has(step)) return;
        step();
        if (fadeSteps.has(step)) timer = setTimeout(loop, 25);
      };
      const audioLoop = () => {
        if (!fadeSteps.has(step)) return;
        step();
        if (fadeSteps.has(step)) silentSource(FADE_AUDIO_STEP_SEC, audioLoop);
      };
      fadeSteps.add(step);
      loop();
      if (fadeSteps.has(step)) silentSource(FADE_AUDIO_STEP_SEC, audioLoop);
    }
    function fadeGainTo(gainNode, target, ms, onDone) {
      if (!gainNode) { onDone?.(); return; }
      const ctx = getCtx();
      const g = gainNode.gain;
      const t0 = ctx.currentTime;
      try {
        g.cancelScheduledValues(t0);
        g.setValueAtTime(Math.max(g.value, 0.0001), t0);
        g.linearRampToValueAtTime(Math.max(target, 0.0001), t0 + ms / 1000);
      } catch (e) { g.value = target; }
      if (onDone) setTimeout(onDone, ms + 60);
    }
    function fadeOutGain(gainNode, ms, onDone) {
      if (!gainNode) { onDone?.(); return; }
      const ctx = getCtx();
      const g = gainNode.gain;
      const t0 = ctx.currentTime;
      try {
        const from = Math.max(g.value, 0);
        g.cancelScheduledValues(t0);
        const n = 64;
        const curve = new Float32Array(n);
        for (let i = 0; i < n; i++) curve[i] = from * Math.cos((i / (n - 1)) * Math.PI / 2);
        curve[n - 1] = 0;
        g.setValueCurveAtTime(curve, t0, ms / 1000);
      } catch (e) {
        fadeGainTo(gainNode, 0, ms);
      }
      if (onDone) setTimeout(onDone, ms + 60);
    }

    function engageMute() {
      const video = siteMedia();
      if (!video) return;
      if (!state.muteHold) {
        if (!video.__cloreFadeActive) {
          state.prevVolume = video.volume > 0 ? video.volume : 1;
        }
        state.muteHold = true;
      }
      video.muted = true;
      if (IS_SC) scMuted.add(video);
    }
    if (IS_SC) scOnPlay = (el) => {
      if (!state.muteHold) return;
      el.muted = true;
      scMuted.add(el);
    };
    function restoreVideo(ms, force) {
      if (!state.muteHold) return;
      if (state.handbackPending && !force) return;
      state.muteHold = false;
      const video = siteMedia();
      if (IS_SC) { scMuted.forEach((el) => { if (el !== video) el.muted = false; }); scMuted.clear(); }
      if (!video) return;
      video.volume = 0;
      video.muted = false;
      fadeTo(video, state.prevVolume, ms || CROSS_MS());
    }

    function videoAudible(video, lastCt) {
      return !!video && !video.paused && !video.ended && (video.readyState === undefined || video.readyState >= 3)
        && typeof video.currentTime === 'number' && lastCt !== null && video.currentTime !== lastCt;
    }
    function waitVideoAudible(maxMs, abort) {
      return new Promise((resolve) => {
        const t0 = monoNow();
        let lastCt = null;
        let done = false;
        const finish = (why) => { if (done) return; done = true; resolve(why); };
        const poll = () => {
          if (done) return;
          if (abort()) { finish('abort'); return; }
          const video = siteMedia();
          if (!video) { finish('no-video'); return; }
          if (videoAudible(video, lastCt)) { finish('playing'); return; }
          lastCt = typeof video.currentTime === 'number' ? video.currentTime : null;
          if (monoNow() - t0 >= maxMs) { finish('timeout'); return; }
          if (!silentSource(0.1, poll)) setTimeout(poll, 100);
        };
        poll();
        setTimeout(() => { if (!done) finish(abort() ? 'abort' : 'timeout'); }, maxMs + 2500);
      });
    }
    function handBackFromAd() {
      const held = state.currentIsFiller && state.fillerAudio
        ? { g: state.fillerGain, a: state.fillerAudio, s: state.fillerSource } : null;
      const wake = state.fillerResolve;
      if (wake) wake();
      const fadeHeld = (ms) => {
        if (!held) return;
        fadeOutGain(held.g, ms, () => {
          held.a.pause();
          try { held.g.disconnect(); held.s.disconnect(); } catch (_) {}
        });
      };
      if (state.closePlaying || state.unitPlaying) { fadeHeld(CROSS_MS()); return; }
      const token = state.stopToken;
      const aborted = () => state.adActive || token !== state.stopToken || state.closePlaying || state.unitPlaying;
      state.handbackPending = true;
      waitVideoAudible(HANDBACK_WAIT_MAX_MS, aborted).then((why) => {
        state.handbackPending = false;
        const ms = CROSS_MS();
        if (aborted()) {
          fadeHeld(ms);
          return;
        }
        fadeHeld(ms);
        restoreVideo(ms, true);
      });
    }

    function playChime(volume) {
      return new Promise((resolve) => {
        const ctx = getCtx();
        const peak = Math.min(0.4 * safeGain(volume), 1.0);
        const notes = [523, 659, 784];
        let timer;
        const finish = () => { clearTimeout(timer); resolve(); };
        notes.forEach((freq, i) => {
          const osc  = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.type = 'sine';
          osc.frequency.value = freq;
          const t = ctx.currentTime + i * 0.35;
          gain.gain.setValueAtTime(peak, t);
          gain.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
          osc.start(t);
          osc.stop(t + 0.6);
          osc.addEventListener('ended', () => {
            try { gain.disconnect(); } catch (_) {}
            if (i === notes.length - 1) finish();
          }, { once: true });
        });
        timer = setTimeout(finish, notes.length * 350 + 500 + (ctx.state === 'running' ? 2500 : 0));
      });
    }

    function createTrack(url, volume, fadeInMs = 0, kind = 'generic') {
      return new Promise((resolve) => {
        const ctx = getCtx();
        const a = new Audio();
        a.__cloreOwn = true;
        a.crossOrigin = 'anonymous';
        a.preload = 'auto';
        a.src = blobCache[url] || url;
        if (!blobCache[url]) void 0;

        let source, gain, limiter = null;
        const effGain = (kind === 'promo' || kind === 'close') ? safeGain(volume) * normGain(url) : safeGain(volume);
        try {
          source = ctx.createMediaElementSource(a);
          gain   = ctx.createGain();
          source.connect(gain);
          if (effGain > 1) {
            limiter = ctx.createDynamicsCompressor();
            limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.003; limiter.release.value = 0.1;
            gain.connect(limiter);
            limiter.connect(ctx.destination);
          } else gain.connect(ctx.destination);
        } catch (e) { resolve(null); return; }

        const targetGain = effGain;
        gain.gain.value = fadeInMs > 0 ? 0.0001 : targetGain;

        let settled = false;
        let track = null;
        const cleanup = () => {
          try { gain.disconnect(); source.disconnect(); if (limiter) limiter.disconnect(); } catch (_) {}
          if (track) activeTracks.delete(track);
        };
        const fail = (why) => {
          try { a.pause(); } catch (_) {}
          cleanup();
          resolve(null);
        };
        const start = () => {
          if (settled) return;
          settled = true;
          (async () => {
            await withTimeout(Promise.resolve(ctx.resume()).catch(() => {}), 1500, null);
            if (ctx.state !== 'running') return fail('AudioContext ' + ctx.state);
            const played = await withTimeout(
              a.play().then(() => true, (e) => { return false; }),
              3000, false);
            if (!played) return fail('play() did not start');
            if (fadeInMs > 0) fadeGainTo(gain, targetGain, fadeInMs);
            track = {
              audio: a, gain, source, cleanup, kind,
              stopped: false,
              stop() {
                if (this.stopped) return;
                this.stopped = true;
                try { a.pause(); } catch (_) {}
                cleanup();
                try { a.dispatchEvent(new Event('clorestop')); } catch (_) {}
              },
            };
            activeTracks.add(track);
            resolve(track);
          })();
        };
        a.addEventListener('ended', cleanup, { once: true });
        a.addEventListener('error', () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(null);
        }, { once: true });
        if (a.readyState >= 3) start();
        else {
          ['canplaythrough', 'canplay', 'loadeddata'].forEach((ev) => a.addEventListener(ev, start, { once: true }));
        }
        setTimeout(start, 3000);
      });
    }

    function waitTrackEnded(audio, maxMs) {
      return new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        audio.addEventListener('ended', finish, { once: true });
        audio.addEventListener('clorestop', finish, { once: true });
        const timer = setTimeout(() => {
          try { audio.pause(); } catch (_) {}
          finish();
        }, maxMs);
      });
    }

    const isPromoActive = () => {
      if (cfg.audio?.enabled === false) return false;
      const from = cfg.audio?.activeFrom;
      if (from && !(nowReal() >= new Date(`${from}T00:00:00`))) return false;
      const until = cfg.audio?.activeUntil;
      if (!until) return true;
      return nowReal() <= new Date(`${until}T23:59:59`);
    };

    const MY_BRANCH = effectiveBranch(rawCfg);
    function promoEntries(list) {
      const src = Array.isArray(list) ? list : [];
      return src.map((t) => (typeof t === 'string' ? { url: t } : t)).filter((t) => t && typeof t.url === 'string' && t.url);
    }
    function promoDay() {
      const d = nowReal();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    function promoAudience(e) {
      const a = String(e.audience == null ? '' : e.audience).trim().toUpperCase();
      return a === 'ALL' || a === '*' ? '' : a;
    }
    const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
    function promoLive(e, day) {
      if (e.from && !(DAY_RE.test(e.from) && day >= e.from)) return false;
      if (e.until && !(DAY_RE.test(e.until) && day <= e.until)) return false;
      return true;
    }
    const promoWarned = {};
    function promoFirstTime(key) {
      if (promoWarned[key]) return false;
      promoWarned[key] = true;
      return true;
    }
    function promoBranchList() {
      const by = cfg.audio?.byBranch;
      if (!by || typeof by !== 'object' || Array.isArray(by)) return null;
      if (!MY_BRANCH) return null;
      const key = Object.keys(by).find((k) => String(k).trim().toUpperCase() === MY_BRANCH);
      if (key === undefined || !Array.isArray(by[key])) {
        if (promoFirstTime('nolist:' + MY_BRANCH)) { }
        return [];
      }
      return promoEntries(by[key]);
    }
    function storeAudioGlobalView_(global, lists) {
      var DAY = /^\d{4}-\d{2}-\d{2}$/;
      var out = {};
      var pick = function (cur, v, max) { if (!v) return cur; if (!DAY.test(v) || !cur) return v; if (!DAY.test(cur)) return cur; return (max ? v > cur : v < cur) ? v : cur; };
      if (global && typeof global === 'object' && !Array.isArray(global)) {
        Object.keys(global).forEach(function (u) {
          var g = global[u];
          if (!g || typeof g !== 'object') return;
          out[u] = { from: typeof g.from === 'string' ? g.from : '', until: typeof g.until === 'string' ? g.until : '' };
          if (g.dormant === true) out[u].dormant = true;
        });
        return out;
      }
      Object.keys(lists || {}).sort().forEach(function (c) {
        (lists[c] || []).forEach(function (e) {
          if (!e || typeof e.url !== 'string' || !e.url) return;
          var v = out[e.url] || (out[e.url] = { from: '', until: '' });
          v.from = pick(v.from, e.from, true);
          v.until = pick(v.until, e.until, false);
        });
      });
      return out;
    }
    function storeAudioFillPool_(lists, branch, day, global, off) {
      var DAY = /^\d{4}-\d{2}-\d{2}$/;
      var g = global && typeof global === 'object' ? global : {};
      var offs = Array.isArray(off) ? off : [];
      var isG = function (u) { return Object.prototype.hasOwnProperty.call(g, u) && !!g[u]; };
      var live = function (e) { var d = isG(e.url) ? g[e.url] : e; return (!d.from || (DAY.test(d.from) && day >= d.from)) && (!d.until || (DAY.test(d.until) && day <= d.until)); };
      var own = (lists[branch] || []).filter(live).slice(0, 2);
      var skip = function (u) { return !isG(u) || g[u].dormant === true || offs.indexOf(u) !== -1 || own.some(function (e) { return e.url === u; }); };
      var count = {}, pool = [];
      Object.keys(lists).filter(function (c) { return c !== branch; }).sort().forEach(function (c) {
        (lists[c] || []).filter(live).slice(0, 2).forEach(function (e) {
          if (skip(e.url)) return;
          if (!count[e.url]) { count[e.url] = 0; pool.push({ e: e, src: c, at: pool.length }); }
          count[e.url]++;
        });
      });
      pool.sort(function (a, b) { return (count[b.e.url] - count[a.e.url]) || (a.at - b.at); });
      Object.keys(g).forEach(function (u) {
        var e = { url: u, from: g[u].from || '', until: g[u].until || '' };
        if (!count[u] && !skip(u) && live(e)) pool.push({ e: e, src: '*', at: pool.length });
      });
      return pool.map(function (p) { return { e: p.e, src: p.src }; });
    }
    function storeAudioPlanOn_(lists, branch, day, global, off) {
      var DAY = /^\d{4}-\d{2}-\d{2}$/;
      var g = global && typeof global === 'object' ? global : {};
      var isG = function (u) { return Object.prototype.hasOwnProperty.call(g, u) && !!g[u]; };
      var live = function (e) { var d = isG(e.url) ? g[e.url] : e; return (!d.from || (DAY.test(d.from) && day >= d.from)) && (!d.until || (DAY.test(d.until) && day <= d.until)); };
      var slots = (lists[branch] || []).filter(live).slice(0, 2).map(function (e) { return { e: e, src: '' }; });
      if (slots.length >= 2) return slots;
      return slots.concat(storeAudioFillPool_(lists, branch, day, global, off).slice(0, 2 - slots.length));
    }
    function promoLists() {
      const by = cfg.audio?.byBranch;
      const out = {};
      if (!by || typeof by !== 'object' || Array.isArray(by)) return out;
      Object.keys(by).forEach((k) => {
        const code = String(k).trim().toUpperCase();
        if (!/^[A-Z]{2,6}$/.test(code) || !Array.isArray(by[k])) return;
        if (code !== MY_BRANCH) {
          const sh = sheetOf(rawCfg, code);
          const en = sh && sh.audio && sh.audio.enabled !== undefined ? sh.audio.enabled : rawCfg.audio?.enabled;
          if (en === false) return;
        }
        out[code] = promoEntries(by[k]);
      });
      return out;
    }
    function branchLevel(code) {
      const sa = (code === MY_BRANCH ? SHEET : sheetOf(rawCfg, code))?.audio;
      const lv = levelOk(sa?.level);
      if (lv !== null) return lv;
      const fromSheet = levelFromOldPromo(sa?.volume);
      if (fromSheet !== null) return fromSheet;
      const by = rawCfg.audio?.volumeByBranch;
      if (code && by && typeof by === 'object' && !Array.isArray(by)) {
        const key = Object.keys(by).find((k) => String(k).trim().toUpperCase() === code);
        const v = key === undefined ? null : levelFromOldPromo(by[key]);
        if (v !== null) return v;
      }
      return levelFromOldPromo(num(rawCfg.audio?.volume)) ?? STORE_AUDIO_LEVEL_DEFAULT_;
    }
    function promoGlobal() {
      const by = cfg.audio?.byBranch;
      const all = {};
      if (by && typeof by === 'object' && !Array.isArray(by)) Object.keys(by).forEach((k) => { if (Array.isArray(by[k])) all[String(k).trim().toUpperCase()] = promoEntries(by[k]); });
      return storeAudioGlobalView_(rawCfg.audio?.global, all);
    }
    function promoOff() {
      const po = SHEET?.audio?.promoOff;
      return Array.isArray(po) ? po.filter((u) => typeof u === 'string') : [];
    }
    function borrowLevel(url) {
      const bl = SHEET?.audio?.borrowLevels;
      return (bl && typeof bl === 'object' && !Array.isArray(bl) ? levelOk(bl[url]) : null) ?? STORE_AUDIO_LEVEL_DEFAULT_;
    }
    function anyLevel(url, src) {
      const lists = promoLists();
      const codes = Object.keys(lists).sort();
      if (src && lists[src]) codes.unshift(src);
      for (const c of codes) {
        const line = (lists[c] || []).find((e) => e.url === url);
        const lv = line ? elementLevel(line) : null;
        if (lv !== null) return lv;
      }
      return STORE_AUDIO_LEVEL_DEFAULT_;
    }
    function promoMode() {
      if (promoBranchList() !== null) return 'branch';
      const a = cfg.audio || {};
      const shaped = (a.byBranch && typeof a.byBranch === 'object' && !Array.isArray(a.byBranch)) || (rawCfg.audio?.global && typeof rawCfg.audio.global === 'object' && !Array.isArray(rawCfg.audio.global));
      if (!MY_BRANCH && shaped) return 'any';
      return 'tracks';
    }
    function promoPlan() {
      const day = promoDay();
      const mode = promoMode();
      if (mode === 'tracks') return { mode, own: promoTrackEntries(day), pool: [], need: 0 };
      const lists = promoLists();
      const global = promoGlobal();
      if (mode === 'any') {
        const pool = storeAudioFillPool_(lists, '', day, global, []).map((s) => Object.assign({}, s.e, { borrowGain: STORE_AUDIO_LEVEL_GAIN_[anyLevel(s.e.url, s.src)] }));
        return { mode, own: [], pool, need: 2 };
      }
      const own = storeAudioPlanOn_(lists, MY_BRANCH, day, global, promoOff()).filter((s) => !s.src).map((s) => s.e);
      const need = 2 - own.length;
      const pool = need > 0 ? storeAudioFillPool_(lists, MY_BRANCH, day, global, promoOff()).map((s) => Object.assign({}, s.e, { borrowGain: STORE_AUDIO_LEVEL_GAIN_[borrowLevel(s.e.url)] })) : [];
      return { mode, own, pool, need };
    }
    const PROMO_RR_KEY = 'clore_promo_rotation';
    function rrRead() {
      try {
        const o = JSON.parse(kvGet(PROMO_RR_KEY) || 'null');
        return { p: o && Number.isInteger(o.p) && o.p >= 0 ? o.p : 0, last: o && typeof o.last === 'string' ? o.last : '' };
      } catch (_) { return { p: 0, last: '' }; }
    }
    function rrWrite(s) { kvSet(PROMO_RR_KEY, JSON.stringify(s)); }
    function rrIndex(pool, s) {
      let i = s.p % pool.length;
      if (pool.length > 1 && pool[i].url === s.last) i = (i + 1) % pool.length;
      return i;
    }
    function promoActiveEntries() {
      const plan = promoPlan();
      if (plan.pool.length <= plan.need) return plan.own.concat(plan.pool).slice(0, 2);
      const s = rrRead();
      const i = rrIndex(plan.pool, s);
      const turn = plan.pool.slice(i).concat(plan.pool.slice(0, i));
      return plan.own.concat(turn.slice(0, plan.need));
    }
    function promoTake(n) {
      const plan = promoPlan();
      if (n <= plan.own.length) return plan.own[n - 1];
      if (plan.pool.length <= plan.need) return plan.own.concat(plan.pool)[n - 1];
      const s = rrRead();
      const i = rrIndex(plan.pool, s);
      const e = plan.pool[i];
      rrWrite({ p: i + 1, last: e.url });
      return e;
    }
    function promoTrackEntries(day) {
      const general = [];
      const mine = [];
      for (const e of promoEntries(cfg.audio?.tracks)) {
        if (!promoLive(e, day)) continue;
        const aud = promoAudience(e);
        if (!aud) general.push(e);
        else if (MY_BRANCH && aud === MY_BRANCH) mine.push(e);
      }
      if (!mine.length) return general.slice(0, 2);
      if (!general.length) return mine.slice(0, 2);
      return [general[0], mine[0]];
    }
    function promoActiveUrls() { return promoActiveEntries().map((e) => e.url); }
    function entryVolume(e) {
      if (e && typeof e.borrowGain === 'number') return e.borrowGain;
      const lv = elementLevel(e);
      return STORE_AUDIO_LEVEL_GAIN_[lv !== null ? lv : branchLevel(MY_BRANCH)];
    }
    function promoVolume() {
      return STORE_AUDIO_LEVEL_GAIN_[branchLevel(MY_BRANCH)];
    }

    if (PROBE) {
      const probeTarget = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
      const nameOf = (u) => { const last = String(u).split('/').pop(); try { return decodeURIComponent(last); } catch (_) { return last; } };
      let probeTrack = null, probeStopAsked = false;
      probeTarget.CLORE_PROBE_API = {
        summary() {
          const plan = promoPlan();
          const rotating = plan.pool.length > plan.need;
          const list = rotating ? plan.own.concat(plan.pool) : plan.own.concat(plan.pool).slice(0, 2);
          return { mode: plan.mode, branch: MY_BRANCH, on: isPromoActive(), count: list.length, names: list.map((e) => nameOf(e.url)), rotating };
        },
        async test() {
          if (!isPromoActive()) return { ok: false, error: 'Announcements are off for this computer today.' };
          const e = promoActiveEntries()[0];
          if (!e || !e.url) return { ok: false, error: 'No recording plays on this computer today.' };
          if (probeTrack) probeTrack.stop();
          probeStopAsked = false;
          const t = await createTrack(e.url, entryVolume(e), 0, 'promo');
          if (!t) return { ok: false, name: nameOf(e.url), error: "The recording didn't start. Check the speakers and try again." };
          if (probeStopAsked) { t.stop(); return { ok: true, stopped: true, name: nameOf(e.url) }; }
          probeTrack = t;
          await waitTrackEnded(t.audio, 60000);
          if (probeTrack === t) probeTrack = null;
          return { ok: true, stopped: t.stopped, name: nameOf(e.url) };
        },
        stop() {
          probeStopAsked = true;
          const t = probeTrack;
          if (!t) return false;
          fadeOutGain(t.gain, 150, () => t.stop());
          return true;
        },
      };
      return;
    }

    async function playPromoUnit(n) {
      if (state.quiet) {
        return;
      }
      const token = state.stopToken;
      const entry = promoTake(n);
      const url = entry && entry.url;
      if (!url) {
        markAudioNow();
        return;
      }
      state.unitPlaying = true;
      markAudioNow();
      engageMute();
      duckTick();
      const volume = entryVolume(entry);
      await playChime(volume);
      if (state.quiet || token !== state.stopToken) {
        state.unitPlaying = false;
        return;
      }
      const t = await createTrack(url, volume, 0, 'promo');
      if (t) await waitTrackEnded(t.audio, 60000);
      if (state.quiet || token !== state.stopToken) {
        state.unitPlaying = false;
        return;
      }
      state.lastPromoType = n;
      if (SH) { try { SH.set(PTYPE_KEY, String(n)); } catch (_) {} }
      markAudioNow();
      state.unitPlaying = false;
    }

    async function playClose(min) {
      const spec = closeSpec(min);
      const repeat = spec.repeat;
      let finished = false;
      const body = (async () => {
        const url = spec.url;
        stopNonCloseAudio(`close-${min}`);
        state.closePlaying = true;
        engageMute();
        duckTick();
        let heard = 0;
        try {
          for (let i = 0; i < repeat; i++) {
            await playChime(spec.volume);
            const t = await createTrack(url, spec.volume, 0, 'close');
            if (t) { heard++; await waitTrackEnded(t.audio, 60000); }
            if (i < repeat - 1) await audioWait(1000);
          }
        } catch (e) {
          heard = 0;
        }
        return heard;
      })();
      const t0 = monoNow();
      const guard = new Promise((resolve) => {
        const check = () => {
          if (finished) return;
          if (monoNow() - t0 >= 180000) { resolve(-1); return; }
          setTimeout(check, 5000);
        };
        setTimeout(check, 5000);
      });
      const heard = await Promise.race([body, guard]);
      finished = true;
      state.closePlaying = false;
      if (isAdShowing()) {
        state.adActive = true;
        state.adManaged = cfg.muteDuringAd?.enabled !== false;
      } else {
        restoreVideo(CROSS_MS());
      }
      if (heard < 0) { return false; }
      if (!heard) { return false; }
      return true;
    }

    function fillerUrls() {
      const f = cfg.filler || {};
      const toUrl = (x) => (/^https?:\/\//.test(x) ? x : `${BASE}/audio/filler/${x}`);
      if (Array.isArray(f.tracks)) {
        const list = f.tracks.filter((x) => typeof x === 'string' && x).map(toUrl);
        if (list.length) return list;
      }
      return f.track ? [f.track] : [];
    }
    function pickFiller() {
      const list = fillerUrls();
      if (list.length <= 1) return list[0] || '';
      const pool = list.filter((u) => u !== state.lastFillerUrl);
      return pool[Math.floor(Math.random() * pool.length)];
    }

    function playFillerOnce() {
      return new Promise(async (resolve) => {
        const url = state.nextFiller || pickFiller();
        if (!url) { resolve(false); return; }
        state.lastFillerUrl = url;
        state.nextFiller = pickFiller();
        if (state.nextFiller && !blobCache[state.nextFiller]) preload(state.nextFiller);
        const t = await createTrack(url, 1, cfg.muteDuringAd?.fadeMs || 300, 'filler');
        if (!t) { setTimeout(() => resolve(false), 3000); return; }
        if (!state.adActive || state.quiet) { t.stop(); resolve(true); return; }
        state.currentIsFiller = true;
        state.fillerAudio = t.audio;
        state.fillerGain  = t.gain;
        state.fillerSource = t.source;
        let timer;
        const finish = () => {
          clearTimeout(timer);
          state.currentIsFiller = false;
          state.fillerAudio = null; state.fillerGain = null; state.fillerSource = null;
          state.fillerResolve = null;
          resolve(true);
        };
        state.fillerResolve = finish;
        t.audio.addEventListener('ended', finish, { once: true });
        timer = setTimeout(() => {
          try { t.audio.pause(); } catch (_) {}
          finish();
        }, 300000);
      });
    }

    async function runAdChain(startAtFiller = false) {
      if (state.chainActive || state.quiet) return;
      const token = state.stopToken;
      state.chainActive = true;

      if (!startAtFiller && isPromoActive() && mayAnnounce() && !state.quiet) {
        await playPromoUnit(1);
        if (state.quiet || token !== state.stopToken) { finishChain(); return; }
        if (!state.adActive) { restoreVideo(CROSS_MS()); finishChain(); return; }
      }

      let promo2Done = false;
      let fillerFails = 0;
      while (state.adActive && !state.quiet && token === state.stopToken) {
        const ok = await playFillerOnce();
        if (!ok && ++fillerFails >= 2) {
          break;
        }
        if (!state.adActive || state.quiet || token !== state.stopToken) break;
        if (!promo2Done && isPromoActive() && mayAnnounce() && !state.quiet) {
          await playPromoUnit(2);
          promo2Done = true;
          if (state.quiet || token !== state.stopToken) break;
          if (!state.adActive) { restoreVideo(CROSS_MS()); break; }
        }
      }

      if (!state.adActive && !state.closePlaying && !state.unitPlaying) restoreVideo(CROSS_MS());
      finishChain();
    }
    function finishChain() {
      state.chainActive = false;
    }

    async function watchdogFire() {
      let lastType = state.lastPromoType;
      if (SH) { const t = Number(readRaw(PTYPE_KEY)); if (t === 1 || t === 2) lastType = t; }
      let n = lastType === 1 ? 2 : 1;
      if (n === 2 && promoActiveUrls().length < 2) n = 1;
      await playPromoUnit(n);
      if (state.adActive && state.adManaged && !state.quiet) {
        runAdChain(true);
        return;
      }
      if (state.adActive) return;
      if (!state.closePlaying) restoreVideo(CROSS_MS());
    }

    const wiredVideos = new WeakSet();
    function wireMuteGuard(video) {
      if (wiredVideos.has(video)) return;
      wiredVideos.add(video);
      const forceMute = () => { if (state.muteHold && !video.muted) video.muted = true; };
      video.addEventListener('volumechange', forceMute);
      video.addEventListener('play', forceMute);
      video.addEventListener('loadeddata', forceMute);
      video.addEventListener('playing', forceMute);
    }

    function isAdShowing() {
      if (IS_SC) return !!document.querySelector('.playbackSoundBadge.is-adPlaying');
      return !!document.querySelector('#movie_player.ad-showing, .html5-video-player.ad-showing');
    }
    function syncAdState() {
      const video = siteMedia();
      if (!video) return;
      wireMuteGuard(video);
      if (state.storeClosed === null) return;
      const adShowing = isAdShowing();

      if (adShowing && !state.adActive) {
        state.adActive = true;
        state.adManaged = cfg.muteDuringAd?.enabled !== false;
        if (state.adManaged) {
          if (state.unitPlaying || state.chainActive || state.closePlaying) {
          } else {
            engageMute();
            if (!state.quiet && !shared.remoteDuck) runAdChain(false);
          }
        }
      } else if (!adShowing && state.adActive) {
        state.adActive = false;
        state.adManaged = false;
        handBackFromAd();
      }
    }
    const adObserver = new MutationObserver(syncAdState);
    adObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });

    function firstMonday(year, monthIdx) {
      const d = new Date(year, monthIdx, 1);
      while (d.getDay() !== 1) d.setDate(d.getDate() + 1);
      return d;
    }
    function isSummerSeason(now) {
      const y = now.getFullYear();
      return now >= firstMonday(y, 4) && now < firstMonday(y, 8);
    }
    function getCloseTime(now) {
      const mode = isSummerSeason(now) ? cfg.closing.hours.summer : cfg.closing.hours.winter;
      const day = now.getDay();
      const hm = day === 0 ? mode.sun : day === 6 ? mode.sat : mode.monFri;
      const [h, m] = hm.split(':').map(Number);
      const t = new Date(now);
      t.setHours(h, m, 0, 0);
      return t;
    }
    function getOpenTime(now) {
      const hm = now.getDay() === 0 ? cfg.closing.open.sun : (now.getDay() === 6 && cfg.closing.open.sat) ? cfg.closing.open.sat : cfg.closing.open.monSat;
      const [h, m] = hm.split(':').map(Number);
      const t = new Date(now);
      t.setHours(h, m, 0, 0);
      return t;
    }
    function minsToClose(now) {
      return (getCloseTime(now) - now) / 60000;
    }
    function localDateKey(now) {
      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, '0');
      const d = String(now.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    function syncCloseDate(now) {
      const key = localDateKey(now);
      if (state.closeDateKey === key) return;
      state.closeDateKey = key;
      state.playedCloseOffsets = loadCloseLog(key);
      state.closeRetryAt = {};
      state.pauseDone = loadPauseDone(key);
      state.closeSkipLogged = new Set();
      state.lastDiffMin = null;
      const season = isSummerSeason(now) ? 'summer' : 'winter';
      const ct = getCloseTime(now);
      const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      if (state.playedCloseOffsets.size) {
      }
    }
    function stopPlaybackOnce(reason) {
      if (state.pauseDone) return;
      state.pauseDone = true;
      kvSet(PAUSE_LOG_KEY, state.closeDateKey);
      if (SH) writeJson(PAUSE_CMD_KEY, { date: state.closeDateKey, at: Date.now(), tab: TAB_ID });
      const video = siteMedia();
      if (video && !video.paused) {
        try { video.pause(); } catch (_) {}
      } else {
      }
    }
    function stopNonCloseAudio(reason) {
      state.stopToken += 1;
      for (const t of [...activeTracks]) {
        if (t.kind !== 'close') t.stop();
      }
      if (state.fillerResolve) state.fillerResolve();
      state.adActive = false;
      state.adManaged = false;
      state.chainActive = false;
      state.unitPlaying = false;
      state.currentIsFiller = false;
    }
    function fireCloseOnce(min, reason) {
      if (state.playedCloseOffsets.has(min)) return;
      markClose(min);
      Promise.resolve(playClose(min)).then((ok) => {
        if (ok) { delete state.closeRetryAt[min]; return; }
        unmarkClose(min);
        state.closeRetryAt[min] = monoNow() + 20000;
      });
    }
    function evaluateClosingBroadcasts(diff) {
      if (diff <= 0) return;
      const offsets = closePlan().map(x => x.min).sort((a, b) => b - a);
      let due = null;
      for (const min of offsets) {
        if (state.playedCloseOffsets.has(min)) continue;
        const nextSmaller = offsets.filter(m => m < min)[0] ?? 0;
        const lo = Math.max(min - CLOSE_LATE_MAX_MIN, nextSmaller);
        if (diff > min) continue;
        if (diff > lo) {
          const retryAt = state.closeRetryAt[min];
          if (retryAt && monoNow() < retryAt) continue;
          if (due === null) due = min;
          continue;
        }
        delete state.closeRetryAt[min];
        if (!state.closeSkipLogged.has(min)) {
          state.closeSkipLogged.add(min);
        }
      }
      if (due !== null && !state.closePlaying) fireCloseOnce(due, 'window');
    }

    function evaluateTick(source, force) {
      try { cwGuard(); } catch (e) { }
      const mono = monoNow();
      if (!force && state.lastTickMono !== undefined && mono - state.lastTickMono < TICK_MIN_GAP_MS) return;
      state.lastTickMono = mono;
      state.lastTickAt = Date.now();
      const src = source || 'manual';
      state.tickSource = src;
      state.tickCounts[src] = (state.tickCounts[src] || 0) + 1;
      stepFades();
      detectClockJump();
      if (monoNow() - clockSyncedMono >= CLOCK_RESYNC_MS) syncClock('periodic-resync');
      const now = nowReal();
      syncCloseDate(now);
      leaderTick();
      duckTick();
      const diff = minsToClose(now);

      const override = localStorage.getItem('clore_test_closed');
      let closed;
      if (override === 'closed') closed = true;
      else if (override === 'open') closed = false;
      else closed = (diff <= CLOSE_LOCK_MIN) || (now < getOpenTime(now));

      const quiet = override === 'open' ? false : (closed || diff <= QUIET_FROM_MIN);
      if (quiet !== state.quiet) {
        const first = state.quiet === null;
        state.quiet = quiet;
        if (quiet) {
        } else {
          if (first) seedAudioClock(); else markAudioNow();
        }
      }

      if (closed && state.storeClosed !== true) {
        state.storeClosed = true;
        stopNonCloseAudio('storeClosed=true');
      } else if (!closed && state.storeClosed !== false) {
        const wasClosed = state.storeClosed === true;
        state.storeClosed = false;
        if (wasClosed) {
          markAudioNow();
        } else {
        }
      }

      if (mayAnnounce() && diff > 0 && diff <= PAUSE_AT_MIN) {
        stopPlaybackOnce(`${PAUSE_AT_MIN} min before close`);
      }
      followPauseCmd();

      if (mayAnnounce()) evaluateClosingBroadcasts(diff);
      state.lastDiffMin = diff;

      const promoActive = isPromoActive();
      if (promoActive !== state.promoActive) {
        const first = state.promoActive === null;
        const from = cfg.audio?.activeFrom;
        const until = cfg.audio?.activeUntil;
        state.promoActive = promoActive;
        if (promoActive) {
        } else if (cfg.audio?.enabled === false) {
        } else if (from && !(nowReal() >= new Date(`${from}T00:00:00`))) {
          const badFrom = Number.isNaN(new Date(`${from}T00:00:00`).getTime());
        } else {
          const malformed = !!until && Number.isNaN(new Date(`${until}T23:59:59`).getTime());
        }
      }

      if (cfg.audio?.enabled && promoActive
          && !state.quiet && !state.adActive
          && !state.chainActive && !state.unitPlaying && !state.closePlaying
          && mayAnnounce()
          && sinceLastAudioMs() >= cfg.audio.intervalMin * 60 * 1000) {
        watchdogFire();
      }

    }

    const CW_RESUME_GAP_MS = 30000;
    const CW_USER_ACT_MS = 3000;
    state.cwResumes = 0;
    state.cwLastResumeMono = null;
    state.cwUserActMono = null;
    state.cwUserPaused = false;
    state.cwSawPlaying = false;
    function noteUserAct(ev) {
      if (ev && ev.isTrusted === false) return;
      state.cwUserActMono = monoNow();
    }
    ['pointerdown', 'mousedown', 'click', 'keydown', 'touchstart'].forEach(ev =>
      document.addEventListener(ev, noteUserAct, { capture: true, passive: true }));
    document.addEventListener('pause', (ev) => {
      if (ev && ev.target && ev.target.tagName && String(ev.target.tagName).toUpperCase() !== 'VIDEO') return;
      state.cwUserPaused = state.cwUserActMono !== null && monoNow() - state.cwUserActMono <= CW_USER_ACT_MS;
    }, true);
    ['play', 'playing'].forEach(name => document.addEventListener(name, (ev) => {
      if (ev && ev.target && ev.target.tagName && String(ev.target.tagName).toUpperCase() !== 'VIDEO') return;
      state.cwUserPaused = false;
      state.cwSawPlaying = true;
    }, true));

    function cwActive() {
      return !IS_SC && !!cfg.continueWatchingDialog?.enabled;
    }
    function keepYouTubeAwake() {
      if (!cwActive() || state.quiet === true) return;
      try { window._lact = Date.now(); } catch (_) {}
    }
    function dismissContinueWatching() {
      if (!cwActive()) return false;
      const official = document.querySelector('.ytp-confirm-dialog-renderer-button-primary');
      if (official) { official.click(); return true; }
      const fallback = [...document.querySelectorAll('button')].find(b =>
        /^(yes|\uC608)$/i.test((b.textContent || '').trim())
      );
      if (fallback && /paused|continue watching|\uC77C\uC2DC\uC815\uC9C0/i.test(document.body.innerText || '')) {
        fallback.click();
        return true;
      }
      return false;
    }
    function resumeIfStalled() {
      if (!cwActive()) return;
      const video = siteMedia();
      if (!video) return;
      if (!video.paused) { state.cwSawPlaying = true; return; }
      if (!state.cwSawPlaying || state.cwUserPaused || video.ended) return;
      if (state.quiet !== false || state.storeClosed !== false || state.pauseDone) return;
      if (state.muteHold || state.adActive || state.closePlaying || state.unitPlaying || state.chainActive) return;
      if (state.cwUserActMono !== null && monoNow() - state.cwUserActMono <= CW_USER_ACT_MS) return;
      if (state.cwLastResumeMono !== null && monoNow() - state.cwLastResumeMono < CW_RESUME_GAP_MS) return;
      state.cwLastResumeMono = monoNow();
      state.cwResumes += 1;
      try {
        const p = video.play();
        if (p && p.catch) p.catch(() => {});
      } catch (_) {}
    }
    function cwGuard() {
      keepYouTubeAwake();
      if (dismissContinueWatching()) return;
      resumeIfStalled();
    }

    function evaluateMuteTick() {
      renderUnlockBadge();
      stepFades();
      duckTick();
      const video = siteMedia();
      if (state.muteHold && video && !video.muted) { video.muted = true; if (IS_SC) scMuted.add(video); }
      if (IS_SC) syncAdState();
      if (state.adActive && state.adManaged) {
        const skipBtn = document.querySelector(
          '.ytp-skip-ad-button, .ytp-ad-skip-button, button.ytp-ad-skip-button-modern'
        );
        if (skipBtn) skipBtn.click();
      }
    }

    let unlockBadge = null;
    function audioReady() { return !!sharedCtx && sharedCtx.state === 'running'; }
    function renderUnlockBadge() {
      if (audioReady()) {
        if (unlockBadge) { unlockBadge.remove(); unlockBadge = null; }
        return;
      }
      if (unlockBadge) return;
      unlockBadge = document.createElement('div');
      unlockBadge.textContent = '🔇 Click to enable store audio';
      unlockBadge.style.cssText = [
        'position:fixed', 'z-index:2147483647', 'right:16px', 'bottom:16px',
        'padding:10px 16px', 'border-radius:8px', 'background:#c0392b', 'color:#fff',
        'font:bold 14px/1.2 system-ui,sans-serif', 'cursor:pointer',
        'box-shadow:0 2px 12px rgba(0,0,0,.5)',
      ].join(';');
      unlockBadge.addEventListener('click', unlockAudio);
      (document.body || document.documentElement).appendChild(unlockBadge);
    }
    function unlockAudio() {
      const ctx = getCtx();
      Promise.resolve(ctx.resume()).catch(() => {}).finally(() => { renderUnlockBadge(); armHeartbeat(); });
      setTimeout(renderUnlockBadge, 300);
    }
    ['pointerdown', 'keydown', 'touchstart'].forEach(ev =>
      document.addEventListener(ev, unlockAudio, { capture: true, passive: true }));
    unlockAudio();

    const runTick = (source, force) => {
      try { evaluateTick(source, force); } catch (e) { }
    };
    const runMuteTick = () => {
      try { cwGuard(); } catch (e) { }
      try { evaluateMuteTick(); } catch (e) { }
    };

    syncClock('boot').then(() => runTick('boot', true));

    runTick('boot', true);
    runMuteTick();
    syncAdState();

    setInterval(() => { armHeartbeat(); runTick('interval'); }, 1000);
    setInterval(runMuteTick, 250);
    armHeartbeat();

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      try { cwGuard(); } catch (e) { }
      if (monoNow() - clockSyncedMono > 60000) syncClock('tab-visible').then(() => runTick('visible', true));
      runTick('visible', true);
      const video = siteMedia();
      if (!video) return;
      wireMuteGuard(video);
      if (!state.muteHold && !state.adActive && video.muted) {
        video.muted = false;
      }
    });

    const globalTarget = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    const logBadge = (icon, label, bg) => {
    };

    globalTarget.testClosed = () => {
      localStorage.setItem('clore_test_closed', 'closed');
      runTick('manual', true);
    };
    globalTarget.testOpen = () => {
      localStorage.setItem('clore_test_closed', 'open');
      runTick('manual', true);
    };
    globalTarget.testClear = () => {
      localStorage.removeItem('clore_test_closed');
      runTick('manual', true);
    };

    globalTarget.playPromo = (n) => {
      (async () => {
        await playPromoUnit(n === 2 ? 2 : 1);
        if (!state.adActive && !state.closePlaying) restoreVideo(CROSS_MS());
      })();
    };
    globalTarget.playClose = (m) => {
      if (![30, 15, 5, 2].includes(m) && !closePlan().some(x => x.min === m)) { return; }
      playClose(m);
    };

    globalTarget.simulateAd = (on) => {
      if (on) {
        if (state.adActive) { return; }
        state.adActive = true;
        state.adManaged = cfg.muteDuringAd?.enabled !== false;
        if (state.adManaged && !state.unitPlaying && !state.chainActive && !state.closePlaying) {
          engageMute();
          if (!state.quiet) runAdChain(false);
        }
      } else {
        if (!state.adActive) { return; }
        state.adActive = false;
        state.adManaged = false;
        handBackFromAd();
      }
    };
    globalTarget.syncClock = () => syncClock('manual').then(() => globalTarget.stateNow());
    globalTarget.forceCloseLogClear = () => {
      kvRemove(CLOSE_LOG_KEY);
      kvRemove(PAUSE_LOG_KEY);
      state.playedCloseOffsets.clear();
      state.closeRetryAt = {};
      state.closeSkipLogged = new Set();
      state.pauseDone = false;
    };
    globalTarget.forceWatchdog = () => {
      state.lastAudioAt = monoNow() - (cfg.audio.intervalMin * 60 * 1000) - 1000;
      if (SH) { try { SH.set(LAST_KEY, String(Date.now() - (cfg.audio.intervalMin * 60 * 1000) - 1000)); } catch (_) {} }
    };
    globalTarget.stateNow = () => {
    };

  }
})();
