// ==UserScript==
// @name         [Clore] Store Audio Loader
// @namespace    http://tampermonkey.net/clore
// @version      3.7
// @description  Loads the Cloré store audio player (core.js and config.json). The same file for every store; a store's own file differs only in one baked store code.
// @updateURL    https://raw.githubusercontent.com/JKK-Clore/store-audio/main/loader-SCB.user.js
// @downloadURL  https://raw.githubusercontent.com/JKK-Clore/store-audio/main/loader-SCB.user.js
// @match        https://www.youtube.com/*
// @match        https://soundcloud.com/*
// @match        https://monumental-lolly-6fc2b3.netlify.app/modules/store_tools.html*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @grant        unsafeWindow
// @connect      raw.githubusercontent.com
// @run-at       document-end
// ==/UserScript==

(function () {
  'use strict';

  const LOADER_VERSION = '3.7';
  const QCN_STORE_BRANCH = 'SCB';
  const BASE = 'https://raw.githubusercontent.com/JKK-Clore/store-audio/main';
  const LAST_YT_KEY = 'qcnLastYouTubeAt';

  if (location.hostname !== 'www.youtube.com' && location.hostname !== 'soundcloud.com') {
    let probing = null;
    const probe = () => {
      if (probing) return probing;
      probing = new Promise((resolve, reject) => {
        unsafeWindow.CLORE_BASE = BASE;
        unsafeWindow.CLORE_BRANCH = QCN_STORE_BRANCH;
        unsafeWindow.GM_xmlhttpRequest = GM_xmlhttpRequest;
        unsafeWindow.CLORE_PROBE = true;
        fetch(`${BASE}/core.js?t=${Date.now()}`)
          .then((r) => { if (!r.ok) throw new Error('http_' + r.status); return r.text(); })
          .then((code) => {
            const script = document.createElement('script');
            script.textContent = code;
            (document.head || document.documentElement).appendChild(script);
            script.remove();
            let tries = 0;
            const wait = () => {
              const api = unsafeWindow.CLORE_PROBE_API;
              if (api) { resolve(api); return; }
              if (++tries > 100) { reject(new Error('probe_timeout')); return; }
              setTimeout(wait, 100);
            };
            wait();
          })
          .catch(reject);
      });
      probing.catch(() => { probing = null; });
      return probing;
    };
    const lastYouTubeAt = () => { const v = Number(GM_getValue(LAST_YT_KEY, 0)); return Number.isFinite(v) && v > 0 ? v : 0; };
    unsafeWindow.qcnAudioPlayer = {
      version: LOADER_VERSION,
      branch: QCN_STORE_BRANCH,
      get lastYouTubeAt() { return lastYouTubeAt(); },
      onYouTube: (cb) => {
        if (typeof GM_addValueChangeListener !== 'function') return false;
        GM_addValueChangeListener(LAST_YT_KEY, (key, oldValue, newValue) => { const v = Number(newValue); if (Number.isFinite(v) && v > 0) cb(v); });
        return true;
      },
      check: () => probe().then((api) => Object.assign({ ok: true, lastYouTubeAt: lastYouTubeAt() }, api.summary()), () => ({ ok: false, error: "Couldn't read the store audio settings." })),
      test: () => probe().then((api) => api.test(), () => ({ ok: false, error: "Couldn't load the player. Check the internet and try again." })),
      stop: () => (probing ? probing.then((api) => (typeof api.stop === 'function' ? api.stop() : false), () => false) : Promise.resolve(false)),
    };
    document.documentElement.dataset.qcnAudioPlayer = LOADER_VERSION;
    return;
  }

  unsafeWindow.CLORE_BASE = BASE;
  unsafeWindow.CLORE_BRANCH = QCN_STORE_BRANCH;
  unsafeWindow.GM_xmlhttpRequest = GM_xmlhttpRequest;

  const SHARED_PREFIX = 'qcnShared.';
  unsafeWindow.CLORE_SHARED = {
    tabId: Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2),
    get: (k) => { const v = GM_getValue(SHARED_PREFIX + k, ''); return typeof v === 'string' ? v : ''; },
    set: (k, v) => { GM_setValue(SHARED_PREFIX + k, String(v)); },
    on: (k, cb) => {
      if (typeof GM_addValueChangeListener !== 'function') return false;
      GM_addValueChangeListener(SHARED_PREFIX + k, (name, oldValue, newValue, remote) => { try { cb(typeof newValue === 'string' ? newValue : '', !!remote); } catch (_) {} });
      return true;
    },
  };

  const beat = () => { if (typeof unsafeWindow.stateNow === 'function') { GM_setValue(LAST_YT_KEY, Date.now()); return true; } return false; };
  let firstTries = 0;
  const firstBeat = () => { if (beat() || ++firstTries >= 120) return; setTimeout(firstBeat, 1000); };
  setTimeout(firstBeat, 1000);
  setInterval(beat, 60000);

  let ttPolicy = null;
  if (window.trustedTypes && trustedTypes.createPolicy) {
    try {
      ttPolicy = trustedTypes.createPolicy('clore-loader', {
        createScript: (s) => s,
      });
    } catch (e) {
    }
  } else {
  }

  function runCode(code) {
    const script = document.createElement('script');
    script.textContent = ttPolicy ? ttPolicy.createScript(code) : code;
    (document.head || document.documentElement).appendChild(script);
    script.remove();
  }

  fetch(`${BASE}/core.js?t=${Date.now()}`)
    .then(r => { if (!r.ok) throw new Error(r.status); return r.text(); })
    .then(code => { runCode(code); })
    .catch(e => void 0);
})();
