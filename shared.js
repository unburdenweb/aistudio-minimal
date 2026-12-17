// ais-newtab/shared.js
(() => {
  'use strict';

  const SPEED_MODE_KEY = 'tm_aistudio_speed_mode';
  let initialSpeedMode = false;
  try { initialSpeedMode = localStorage.getItem(SPEED_MODE_KEY) === '1'; } catch {}
  window.AI_STUDIO_SPEED_MODE = initialSpeedMode;
  if (initialSpeedMode && document.documentElement) {
    document.documentElement.classList.add('tw-speed-mode');
  }
  window.addEventListener('tm-speed-mode', e => {
    window.AI_STUDIO_SPEED_MODE = Boolean(e.detail);
  });

  const MAX_CODEBLOCK_CHARS = 250000;
  const CODEBLOCK_PASTE_KEY = 'tm_codeblock_paste';
  const ACCOUNT_LAST_USED_KEY = 'tw_account_last_used';
  const ACCOUNT_LAST_MODELS_KEY = 'tm_account_last_models';
  const LOCAL_LAST_MODELS_KEY = 'tm_aistudio_last_models';
  const BLISS_MODE_KEY = 'tm_bliss_mode';
  const BLISS_LAST_MODE_KEY = 'tm_bliss_last_mode';
  const LOCAL_BLISS_MODE_KEY = 'tm_aistudio_bliss_mode';
  const LOCAL_BLISS_LAST_KEY = 'tm_aistudio_bliss_last_mode';
  const syncedStorageModels = new Set();
  let codeblockPasteEnabled = true;
  let isCtrlShiftV = false;
  let ctrlShiftVTimer = 0;

  try {
    if (chrome.runtime?.id && chrome.storage?.local) {
      chrome.storage.local.get({ [CODEBLOCK_PASTE_KEY]: true }, res => {
        if (chrome.runtime?.lastError) return;
        codeblockPasteEnabled = res?.[CODEBLOCK_PASTE_KEY] !== false;
      });
      chrome.storage.onChanged?.addListener((changes, area) => {
        if (area === 'local' && changes[CODEBLOCK_PASTE_KEY]) {
          codeblockPasteEnabled = changes[CODEBLOCK_PASTE_KEY].newValue !== false;
          if (!codeblockPasteEnabled) isCtrlShiftV = false;
        }
      });
    }
  } catch {}

  window.addEventListener('keydown', e => {
    if (window.AI_STUDIO_SPEED_MODE || !codeblockPasteEnabled) return;
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.code === 'KeyV' || e.key.toLowerCase() === 'v')) {
      isCtrlShiftV = true;
      clearTimeout(ctrlShiftVTimer);
      ctrlShiftVTimer = setTimeout(() => { isCtrlShiftV = false; }, 600);
    }
  }, true);

  function setNativeValue(field, val) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, val) ?? (field.value = val);
    field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    field.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  function createAutoResize(textarea) {
    let prevLen = 0;
    const resize = () => {
      const len = textarea.value.length;
      if (len !== prevLen + 1) textarea.style.height = '24px';
      prevLen = len;
      const sh = textarea.scrollHeight;
      textarea.style.height = Math.min(240, Math.max(24, sh)) + 'px';
      textarea.style.overflowY = sh > 240 ? 'auto' : 'hidden';
    };
    textarea.addEventListener('input', resize);
    return resize;
  }

  function getCodeFence(text) {
    let maxTicks = 2;
    const matches = String(text || '').match(/`{3,}/g);
    if (matches) {
      for (const m of matches) {
        if (m.length > maxTicks) maxTicks = m.length;
      }
    }
    return '`'.repeat(maxTicks + 1);
  }

  function isSingleFencedBlock(text) {
    const trimmed = String(text || '').trim();
    const openMatch = trimmed.match(/^(`{3,})[^\n]*\n/);
    if (!openMatch) return false;
    const fence = openMatch[1];
    const lines = trimmed.split('\n');
    if (lines.length < 2) return false;
    if (lines[lines.length - 1].trim() !== fence) return false;
    for (let i = 1; i < lines.length - 1; i++) {
      if (lines[i].trim() === fence) return false;
    }
    return true;
  }

  function wrapWithCodeFence(text, before = '', after = '') {
    if (!text || isSingleFencedBlock(text)) return text;
    const fence = getCodeFence(text);
    const lead = before.length > 0 && !before.endsWith('\n') ? '\n' : '';
    const bodyEnd = text.endsWith('\n') ? '' : '\n';
    const trail = after.length > 0 && !after.startsWith('\n') ? '\n' : '';
    return `${lead}${fence}\n${text}${bodyEnd}${fence}${trail}`;
  }

  function addFencesAround(textarea, startPos, endPos) {
    textarea.focus({ preventScroll: true });
    const val = textarea.value;
    const chunk = val.slice(startPos, endPos);
    const fence = getCodeFence(chunk);
    const prefix = (startPos > 0 && val[startPos - 1] !== '\n' ? '\n' : '') + `${fence}\n`;
    const suffix = (chunk.endsWith('\n') ? '' : '\n') + fence + (endPos < val.length && val[endPos] !== '\n' ? '\n' : '');

    textarea.setSelectionRange(endPos, endPos);
    const suffixOk = document.execCommand('insertText', false, suffix);
    textarea.setSelectionRange(startPos, startPos);
    const prefixOk = document.execCommand('insertText', false, prefix);

    const finalPos = endPos + prefix.length + suffix.length;
    if (suffixOk && prefixOk) {
      textarea.setSelectionRange(finalPos, finalPos);
      return;
    }

    const cur = textarea.value;
    const next = suffixOk
      ? cur.slice(0, startPos) + prefix + cur.slice(startPos)
      : cur.slice(0, startPos) + prefix + cur.slice(startPos, endPos) + suffix + cur.slice(endPos);
    setNativeValue(textarea, next);
    textarea.setSelectionRange(finalPos, finalPos);
  }

  async function recordAccountUsed(indexOverride = null) {
    if (!chrome.runtime?.id || !chrome.storage?.local) return;
    try {
      const m = location.pathname.match(/^\/(?:u|b)\/(\d+)/);
      const idx = indexOverride ?? (m ? parseInt(m[1], 10) : 0);
      const res = await chrome.storage.local.get({ tw_accounts: [], [ACCOUNT_LAST_USED_KEY]: {} });
      const acc = (Array.isArray(res.tw_accounts) ? res.tw_accounts : []).find(a => a.index === idx);
      const key = acc?.email ? acc.email.toLowerCase().trim() : `idx:${idx}`;
      const map = { ...(res[ACCOUNT_LAST_USED_KEY] || {}), [key]: Date.now() };
      if (acc?.email && map[`idx:${idx}`]) delete map[`idx:${idx}`];
      if (!chrome.runtime?.id) return;
      await chrome.storage.local.set({ [ACCOUNT_LAST_USED_KEY]: map });
    } catch {}
  }

  function getUserIndexFromUrl(pathname = location.pathname) {
    const m = String(pathname || '').match(/^\/(?:u|b)\/(\d+)/);
    return m ? parseInt(m[1], 10) : 0;
  }

  function getSavedModelForUser(indexOverride = null) {
    const idx = Number.isInteger(indexOverride) ? indexOverride : getUserIndexFromUrl();
    try {
      const map = JSON.parse(localStorage.getItem(LOCAL_LAST_MODELS_KEY) || '{}');
      const val = map && typeof map === 'object' ? map[String(idx)] : '';
      return typeof val === 'string' ? val.trim() : '';
    } catch {
      return '';
    }
  }

  function saveModelForUser(modelName, indexOverride = null) {
    const cleanName = String(modelName || '').replace(/\s+/g, ' ').trim();
    if (!cleanName) return;
    const idx = Number.isInteger(indexOverride) ? indexOverride : getUserIndexFromUrl();
    const key = String(idx);
    const cacheTag = `${key}:${cleanName}`;
    let changed = false;

    try {
      const raw = JSON.parse(localStorage.getItem(LOCAL_LAST_MODELS_KEY) || '{}');
      const map = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
      if (map[key] !== cleanName) {
        map[key] = cleanName;
        localStorage.setItem(LOCAL_LAST_MODELS_KEY, JSON.stringify(map));
        changed = true;
      }
    } catch {}

    if (!changed && syncedStorageModels.has(cacheTag)) return;
    syncedStorageModels.add(cacheTag);
    try {
      if (chrome.runtime?.id && chrome.storage?.local) {
        chrome.storage.local.get({ [ACCOUNT_LAST_MODELS_KEY]: {} }, res => {
          if (chrome.runtime?.lastError || !chrome.runtime?.id) return;
          const prev = (res?.[ACCOUNT_LAST_MODELS_KEY] && typeof res[ACCOUNT_LAST_MODELS_KEY] === 'object')
            ? res[ACCOUNT_LAST_MODELS_KEY]
            : {};
          if (prev[key] !== cleanName) {
            chrome.storage.local.set({ [ACCOUNT_LAST_MODELS_KEY]: { ...prev, [key]: cleanName } });
          }
        });
      }
    } catch {}
  }

  const normalizeBlissMode = val => {
    const n = Number(val);
    return n === 1 || n === 2 ? n : 0;
  };

  function getCachedBlissMode() {
    try { return normalizeBlissMode(localStorage.getItem(LOCAL_BLISS_MODE_KEY)); } catch { return 0; }
  }

  function getCachedBlissLastMode() {
    try {
      const n = Number(localStorage.getItem(LOCAL_BLISS_LAST_KEY));
      return n === 1 || n === 2 ? n : 1;
    } catch { return 1; }
  }

  function cacheBlissMode(mode) {
    const m = normalizeBlissMode(mode);
    try {
      localStorage.setItem(LOCAL_BLISS_MODE_KEY, String(m));
      if (m > 0) localStorage.setItem(LOCAL_BLISS_LAST_KEY, String(m));
    } catch {}
    return m;
  }

  function saveBlissMode(mode) {
    const m = cacheBlissMode(mode);
    try {
      if (chrome.runtime?.id && chrome.storage?.local) {
        const patch = { [BLISS_MODE_KEY]: m };
        if (m > 0) patch[BLISS_LAST_MODE_KEY] = m;
        chrome.storage.local.set(patch);
      }
    } catch {}
    return m;
  }

  function applyBlissClasses(el, mode) {
    if (!el) return;
    const m = normalizeBlissMode(mode);
    el.classList.toggle('tw-bliss', m > 0);
    el.classList.toggle('tw-bliss-1', m === 1);
    el.classList.toggle('tw-bliss-2', m === 2);
  }

  function resolveBlissCommand(rawText, currentMode) {
    const cmd = String(rawText || '').trim().toLowerCase();
    if (cmd === '1bliss' || cmd === '2bliss') {
      const target = parseInt(cmd[0], 10);
      return currentMode === target ? 0 : target;
    }
    if (cmd === 'bliss') {
      return currentMode > 0 ? 0 : getCachedBlissLastMode();
    }
    return null;
  }

  function getBlissPhotoUrl() {
    try { return chrome.runtime?.id ? chrome.runtime.getURL('bliss.jpg') : ''; } catch { return ''; }
  }

  function showOverlayRefreshPill() {
    const PILL_ID = 'tm-overlay-refresh-pill';
    if (document.getElementById(PILL_ID)) return;

    const host = document.createElement('div');
    host.id = PILL_ID;
    const leftOffset = document.getElementById('tw-channel-switcher-host') ? '62px' : '20px';
    Object.assign(host.style, {
      position: 'fixed', bottom: '28px', left: leftOffset, zIndex: '2147483645',
      display: 'inline-flex', alignItems: 'center'
    });

    const sr = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; }
      .wrap { display: inline-flex; align-items: center; border-radius: 9999px; background: #e8f0fe; border: 1px solid #d2e3fc; box-shadow: 0 2px 8px rgba(26,115,232,0.16); overflow: hidden; }
      button { border: none; background: transparent; color: #1a73e8; font: 500 12px/16px inherit; cursor: pointer; padding: 7px 12px; }
      button:hover { background: #dde8fc; }
      .close { padding: 7px 10px 7px 4px; font-size: 14px; opacity: 0.75; }
      .close:hover { opacity: 1; }
    `;

    const wrap = document.createElement('div');
    wrap.className = 'wrap';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '⟳ Refresh';
    btn.addEventListener('click', e => { e.stopPropagation(); location.reload(); });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'close';
    close.textContent = '×';
    close.addEventListener('click', e => { e.stopPropagation(); host.remove(); });
    wrap.append(btn, close);
    sr.append(style, wrap);
    (document.body || document.documentElement).appendChild(host);
  }

  const OVERLAY_CSS = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
      font-size: 16px;
      line-height: normal;
      -webkit-font-smoothing: antialiased;
      --ov-bg: radial-gradient(ellipse 68% 58% at 50% 45%, #d3e3fd 0%, #e8f0fe 42%, #f8fafd 82%);
      --ov-title: #1f1f1f;
      --ov-title-shadow: none;
      --ov-cap-bg: #ffffff;
      --ov-cap-border: #dfe1e5;
      --ov-cap-radius: 28px;
      --ov-cap-shadow: 0 1px 6px rgba(60, 64, 67, 0.08);
      --ov-cap-focus-border: #1a73e8;
      --ov-cap-focus-shadow: 0 2px 12px rgba(26, 115, 232, 0.18);
      --ov-input-fg: #1f1f1f;
      --ov-placeholder: #5f6368;
      --ov-pill-bg: rgba(255, 255, 255, 0.56);
      --ov-pill-hover-bg: rgba(232, 240, 254, 0.86);
      --ov-pill-border: rgba(66, 133, 244, 0.16);
      --ov-pill-shadow: 0 1px 4px rgba(60, 64, 67, 0.06);
      --ov-pill-fg: #444746;
      --ov-pill-dot: #1a73e8;
      --ov-pill-dot-shadow: none;
      --ov-sys-bg: rgba(232, 240, 254, 0.72);
      --ov-sys-hover-bg: rgba(210, 227, 252, 0.92);
      --ov-sys-border: rgba(26, 115, 232, 0.26);
      --ov-sys-fg: #1967d2;
    }
    @media (prefers-color-scheme: dark) {
      :host(:not(.tw-light)) {
        --ov-bg: radial-gradient(ellipse 68% 58% at 50% 45%, #1c2942 0%, #151b26 46%, #111318 85%);
        --ov-title: #e8eaed;
        --ov-cap-bg: #1e222b;
        --ov-cap-border: #343b4a;
        --ov-cap-shadow: 0 2px 10px rgba(0, 0, 0, 0.28);
        --ov-cap-focus-border: #8ab4f8;
        --ov-cap-focus-shadow: 0 2px 14px rgba(138, 180, 248, 0.22);
        --ov-input-fg: #e8eaed;
        --ov-placeholder: #9aa0a6;
        --ov-pill-bg: rgba(30, 34, 43, 0.62);
        --ov-pill-hover-bg: rgba(38, 53, 77, 0.86);
        --ov-pill-border: rgba(138, 180, 248, 0.2);
        --ov-pill-shadow: 0 2px 6px rgba(0, 0, 0, 0.2);
        --ov-pill-fg: #c4c7c5;
        --ov-pill-dot: #8ab4f8;
        --ov-sys-bg: rgba(38, 53, 77, 0.72);
        --ov-sys-hover-bg: rgba(48, 69, 102, 0.92);
        --ov-sys-border: rgba(138, 180, 248, 0.28);
        --ov-sys-fg: #a8c7fa;
      }
    }
    :host(.tw-dark) {
      --ov-bg: radial-gradient(ellipse 68% 58% at 50% 45%, #1c2942 0%, #151b26 46%, #111318 85%);
      --ov-title: #e8eaed;
      --ov-cap-bg: #1e222b;
      --ov-cap-border: #343b4a;
      --ov-cap-shadow: 0 2px 10px rgba(0, 0, 0, 0.28);
      --ov-cap-focus-border: #8ab4f8;
      --ov-cap-focus-shadow: 0 2px 14px rgba(138, 180, 248, 0.22);
      --ov-input-fg: #e8eaed;
      --ov-placeholder: #9aa0a6;
      --ov-pill-bg: rgba(30, 34, 43, 0.62);
      --ov-pill-hover-bg: rgba(38, 53, 77, 0.86);
      --ov-pill-border: rgba(138, 180, 248, 0.2);
      --ov-pill-shadow: 0 2px 6px rgba(0, 0, 0, 0.2);
      --ov-pill-fg: #c4c7c5;
      --ov-pill-dot: #8ab4f8;
      --ov-sys-bg: rgba(38, 53, 77, 0.72);
      --ov-sys-hover-bg: rgba(48, 69, 102, 0.92);
      --ov-sys-border: rgba(138, 180, 248, 0.28);
      --ov-sys-fg: #a8c7fa;
    }

    /* 1bliss: Windows XP Luna Blue start bar */
    :host(.tw-bliss-1) {
      --ov-bliss-glow: radial-gradient(ellipse 68% 58% at 50% 45%, rgba(10, 36, 94, 0.42) 0%, rgba(15, 48, 118, 0.22) 42%, rgba(15, 48, 118, 0) 82%);
      --ov-title: #ffffff;
      --ov-title-shadow: 0 1px 3px rgba(6, 30, 88, 0.85), 0 2px 12px rgba(6, 30, 88, 0.5);
      --ov-cap-bg: linear-gradient(180deg, #4b94f7 0%, #2b6be6 12%, #245edb 52%, #1d4ec4 88%, #153c9e 100%);
      --ov-cap-border: #0e328a;
      --ov-cap-radius: 14px;
      --ov-cap-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.58), inset 0 -1px 0 rgba(8, 27, 82, 0.45), 0 6px 20px rgba(8, 32, 96, 0.34);
      --ov-cap-focus-border: #8ac0ff;
      --ov-cap-focus-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.72), 0 0 0 2px rgba(255, 255, 255, 0.35), 0 8px 24px rgba(10, 42, 120, 0.42);
      --ov-input-fg: #ffffff;
      --ov-placeholder: rgba(224, 240, 255, 0.82);
      --ov-pill-bg: linear-gradient(180deg, #27a7f8 0%, #1285df 40%, #0b64ba 100%);
      --ov-pill-hover-bg: linear-gradient(180deg, #3db3ff 0%, #1792ee 40%, #0e70ca 100%);
      --ov-pill-border: #094e94;
      --ov-pill-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.48), 0 2px 8px rgba(8, 38, 96, 0.28);
      --ov-pill-fg: #ffffff;
      --ov-pill-dot: #6ef052;
      --ov-pill-dot-shadow: 0 0 4px rgba(110, 240, 82, 0.7);
      --ov-sys-bg: var(--ov-pill-bg);
      --ov-sys-hover-bg: var(--ov-pill-hover-bg);
      --ov-sys-border: var(--ov-pill-border);
      --ov-sys-fg: var(--ov-pill-fg);
    }

    /* 2bliss: Windows Longhorn slate start bar */
    :host(.tw-bliss-2) {
      --ov-bliss-glow: radial-gradient(ellipse 68% 58% at 50% 45%, rgba(12, 18, 32, 0.46) 0%, rgba(18, 26, 44, 0.24) 42%, rgba(18, 26, 44, 0) 82%);
      --ov-title: #ffffff;
      --ov-title-shadow: 0 1px 3px rgba(6, 10, 18, 0.88), 0 2px 12px rgba(6, 10, 18, 0.55);
      --ov-cap-bg: linear-gradient(180deg, rgba(94, 106, 128, 0.92) 0%, rgba(61, 70, 87, 0.94) 14%, rgba(43, 50, 64, 0.95) 54%, rgba(30, 36, 48, 0.96) 90%, rgba(42, 49, 64, 0.95) 100%);
      --ov-cap-border: #141820;
      --ov-cap-radius: 14px;
      --ov-cap-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 -1px 0 rgba(0, 0, 0, 0.45), 0 6px 22px rgba(8, 12, 20, 0.42);
      --ov-cap-focus-border: #7ea3d4;
      --ov-cap-focus-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.36), 0 0 0 2px rgba(170, 202, 242, 0.28), 0 8px 26px rgba(8, 12, 20, 0.5);
      --ov-input-fg: #f4f7fc;
      --ov-placeholder: rgba(206, 218, 236, 0.78);
      --ov-pill-bg: linear-gradient(180deg, rgba(84, 96, 118, 0.94) 0%, rgba(52, 60, 76, 0.96) 40%, rgba(32, 38, 50, 0.96) 100%);
      --ov-pill-hover-bg: linear-gradient(180deg, rgba(98, 112, 136, 0.96) 0%, rgba(62, 72, 92, 0.98) 40%, rgba(38, 46, 60, 0.98) 100%);
      --ov-pill-border: #141820;
      --ov-pill-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), 0 3px 10px rgba(8, 12, 20, 0.36);
      --ov-pill-fg: #eef4ff;
      --ov-pill-dot: #66cc56;
      --ov-pill-dot-shadow: 0 0 4px rgba(102, 204, 86, 0.65);
      --ov-sys-bg: var(--ov-pill-bg);
      --ov-sys-hover-bg: var(--ov-pill-hover-bg);
      --ov-sys-border: var(--ov-pill-border);
      --ov-sys-fg: var(--ov-pill-fg);
    }

    * { box-sizing: border-box; }
    .bg { position: fixed; inset: 0; pointer-events: auto; cursor: default; background: var(--ov-bg); overflow: hidden; }
    :host(.tw-bliss) .bg {
      background-color: #3b93f2;
      background-image: var(--ov-bliss-glow), var(--bliss-photo, none);
      background-position: center center, center center;
      background-size: 100% 100%, cover;
      background-repeat: no-repeat, no-repeat;
    }

    .center { position: absolute; top: 45%; left: 50%; transform: translate(-50%, -50%); width: min(720px, calc(100vw - 48px)); display: flex; flex-direction: column; align-items: center; gap: 20px; pointer-events: none; }
    h1 { margin: 0; padding: 0; font-family: inherit; font-size: 34px; font-weight: 400; line-height: 42px; color: var(--ov-title); text-shadow: var(--ov-title-shadow); letter-spacing: -0.5px; text-align: center; }
    .capsule { width: 100%; display: flex; align-items: flex-end; background: var(--ov-cap-bg); border: 1px solid var(--ov-cap-border); border-radius: var(--ov-cap-radius); padding: 12px 20px; box-shadow: var(--ov-cap-shadow); transition: border-color 0.2s, box-shadow 0.2s, background-color 0.2s; pointer-events: auto; }
    :host(.tw-bliss-2) .capsule { backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); }
    .capsule:focus-within { border-color: var(--ov-cap-focus-border); box-shadow: var(--ov-cap-focus-shadow); }
    .capsule.is-dragover { border-color: var(--ov-cap-focus-border); box-shadow: 0 0 0 3px rgba(26, 115, 232, 0.18), var(--ov-cap-focus-shadow); }
    textarea { flex: 1; border: none; outline: none; background: transparent; margin: 0; padding: 0; font-family: inherit; font-size: 16px; font-weight: 400; line-height: 24px; letter-spacing: normal; color: var(--ov-input-fg); resize: none; height: 24px; max-height: 240px; overflow-y: hidden; }
    textarea::placeholder { color: var(--ov-placeholder); opacity: 1; }
    .overlay-pills {
      align-self: flex-end; display: inline-flex; align-items: center; justify-content: flex-end;
      flex-wrap: wrap; gap: 6px; margin: -11px 16px 0 0; pointer-events: none;
    }
    .model-pill,
    .sysinst-pill {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 3px 10px; border-radius: 9999px;
      font-family: inherit; font-size: 11.5px; line-height: 16px;
      letter-spacing: 0.01em; user-select: none; pointer-events: auto; cursor: pointer;
      transition: opacity 0.15s ease, background 0.15s ease, border-color 0.15s ease;
    }
    .model-pill {
      border: 1px solid var(--ov-pill-border); background: var(--ov-pill-bg); box-shadow: var(--ov-pill-shadow);
      color: var(--ov-pill-fg); opacity: 0.86; font-weight: 600;
    }
    .sysinst-pill {
      gap: 5px; padding: 3px 8px 3px 10px;
      border: 1px solid var(--ov-sys-border); background: var(--ov-sys-bg); box-shadow: var(--ov-pill-shadow);
      color: var(--ov-sys-fg); opacity: 0.9; font-weight: 500;
    }
    :host(.tw-bliss) .model-pill,
    :host(.tw-bliss) .sysinst-pill { opacity: 0.94; }
    :host(.tw-bliss-2) .model-pill,
    :host(.tw-bliss-2) .sysinst-pill { backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); }
    .model-pill:hover { opacity: 1; background: var(--ov-pill-hover-bg); border-color: rgba(66, 133, 244, 0.34); }
    .sysinst-pill:hover { opacity: 1; background: var(--ov-sys-hover-bg); }
    :host(.tw-bliss) .model-pill:hover { border-color: var(--ov-pill-border); }
    .sysinst-pill-x { font-size: 13px; line-height: 14px; opacity: 0.65; padding: 0 1px; }
    .sysinst-pill:hover .sysinst-pill-x { opacity: 1; }
    .model-pill[hidden],
    .sysinst-pill[hidden] { display: none !important; }
    .model-pill-dot { display: none; }
    :host(.tw-bliss) .model-pill-dot { display: block; width: 6px; height: 6px; border-radius: 50%; background: var(--ov-pill-dot); box-shadow: var(--ov-pill-dot-shadow); opacity: 0.9; flex-shrink: 0; }
    .model-pill-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 320px; }
  `;

  window.AI_STUDIO_EXT = {
    MAX_CODEBLOCK_CHARS,
    OVERLAY_CSS,
    STORAGE_KEYS: {
      newTabLauncher: 'tm_newtab_launcher',
      prewarm: 'tm_prewarm_enabled',
      directOverlay: 'tm_direct_nav_overlay',
      autoExpandThinking: 'tm_auto_expand_thinking',
      autoCloseCodeblocks: 'tm_auto_close_codeblocks',
      autoSystemInstructions: 'tm_auto_system_instructions',
      systemInstructionsText: 'tm_system_instructions_text',
      codeblockPaste: CODEBLOCK_PASTE_KEY,
      easterEggs: 'tm_easter_eggs',
      sidebarCollapse: 'tm_sidebar_collapse',
      newTabFocus: 'tm_newtab_focus',
      footerGuideDismissed: 'tm_footer_guide_dismissed',
      accountSwitcher: 'tm_account_switcher',
      googleRedirect: 'tm_google_redirect',
      activeAccountIndex: 'tm_active_account_index',
      accountLastUsed: ACCOUNT_LAST_USED_KEY,
      accountLastModels: ACCOUNT_LAST_MODELS_KEY,
      blissMode: BLISS_MODE_KEY,
      blissLastMode: BLISS_LAST_MODE_KEY
    },
    getAccountPrefix(index) {
      return Number.isInteger(index) && index > 0 ? `/u/${index}` : '';
    },
    getUserIndexFromUrl,
    getSavedModelForUser,
    saveModelForUser,
    normalizeBlissMode,
    getCachedBlissMode,
    getCachedBlissLastMode,
    cacheBlissMode,
    saveBlissMode,
    applyBlissClasses,
    resolveBlissCommand,
    getBlissPhotoUrl,
    isNewChatUrl(urlStr) {
      try {
        const u = new URL(urlStr);
        if (u.hostname !== 'aistudio.google.com') return false;
        const p = u.pathname.replace(/^\/(?:u|b)\/\d+/, '').replace(/\/+$/, '').replace(/^\/app/, '');
        return ['', '/prompts/new_chat', '/prompts/new', '/new_chat'].includes(p) || p.endsWith('/prompts/new_chat');
      } catch {
        return false;
      }
    },
    setNativeValue,
    createAutoResize,
    recordAccountUsed,
    showOverlayRefreshPill,
    wrapWithCodeFence,
    consumeCodeblockPaste() {
      const active = !window.AI_STUDIO_SPEED_MODE && codeblockPasteEnabled && isCtrlShiftV;
      isCtrlShiftV = false;
      return active;
    },
    initFastCodeblockPaste({ getShadowRoot, shouldIgnore } = {}) {
      const getTarget = e => {
        const composed = e.composedPath?.()?.[0];
        if (composed instanceof HTMLTextAreaElement) return composed;
        if (composed instanceof HTMLInputElement || composed?.isContentEditable) return null;
        if (e.target instanceof HTMLTextAreaElement) return e.target;
        if (e.target instanceof HTMLInputElement || e.target?.isContentEditable) return null;
        const sr = getShadowRoot?.();
        if (sr?.activeElement instanceof HTMLTextAreaElement) return sr.activeElement;
        if (document.activeElement instanceof HTMLTextAreaElement) return document.activeElement;
        const container = e.target?.closest?.('ms-prompt-box, ms-chunk-editor, section.chunk-editor-main') || document;
        return container.querySelector('textarea[formcontrolname="promptText"], ms-prompt-box textarea, textarea');
      };

      window.addEventListener('paste', e => {
        if (window.AI_STUDIO_SPEED_MODE || !codeblockPasteEnabled || !isCtrlShiftV) return;
        isCtrlShiftV = false;
        if (shouldIgnore?.()) return;

        const cd = e.clipboardData;
        if (!cd || cd.files?.length) return;
        const text = cd.getData('text/plain') || '';
        if (!text || text.length > MAX_CODEBLOCK_CHARS) return;

        const target = getTarget(e);
        if (!target) return;
        const startPos = target.selectionStart ?? 0;

        requestAnimationFrame(() => {
          const endPos = target.selectionStart ?? (startPos + text.length);
          if (endPos <= startPos) return;
          const chunk = target.value.slice(startPos, endPos);
          if (isSingleFencedBlock(chunk)) return;
          addFencesAround(target, startPos, endPos);
        });
      }, true);
    }
  };
})();
