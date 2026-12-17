(() => {
  'use strict';

  const STORAGE_KEY = 'tm_aistudio_pruner_cfg';
  const SPEED_MODE_KEY = 'tm_aistudio_speed_mode';
  const PANEL_ID = 'tm-pruner-panel';
  const SPEED_OFF_ID = 'tm-speed-off-btn';
  const SPEED_LINE_ID = 'tm-speed-line';
  const PRUNED_CLASS = 'tw-pruned-active';
  const HISTORY_1_CLASS = 'tw-history-1';
  const HISTORY_2_CLASS = 'tw-history-2';
  const HISTORY_3_CLASS = 'tw-history-3';
  const PREV_RESP_CLASS = 'tw-prev-response-only';
  let lastHistoryModeKey = '';
  const MODEL_SEL = '.chat-turn-container.model, [data-turn-role="Model" i]';
  const USER_SEL = '.chat-turn-container.user, [data-turn-role="User" i]';
  const IGNORED_APP_SEL = 'div.chat-session-content, ms-prompt-box, .cdk-overlay-container, ms-playground-toolbar, ms-navbar-v2';
  const BLOCK_TAGS = new Set([
    'P', 'DIV', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'PRE', 'BLOCKQUOTE', 'MS-CODE-BLOCK', 'MS-TEXT-CHUNK', 'MS-PROMPT-CHUNK', 'MS-CMARK-NODE', 'BR', 'HR'
  ]);
  const MODE_LABELS = { 1: 'Latest reply', 2: 'Latest prompt', 3: 'Prev response' };

  let cfg = { enabled: true, speedMode: false, keepN: 1, collapsed: false, speedRect: null };
  try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') }; } catch {}
  if (![1, 2, 3].includes(cfg.keepN)) cfg.keepN = 1;
  cfg.speedMode = cfg.speedMode === true;
  const saveCfg = () => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg)); } catch {} };

  let pruneTimer = null;
  let scrollTopTimers = [];
  let pendingScrollTop = false;
  let observedContainer = null;
  let observedTurnsHosts = new Set();
  let observedTurnsSubtree = false;
  let observedContainerParent = null;
  let observedPanelHost = null;
  let observedLastTurn = null;
  let lastPath = location.pathname;
  let isMutatingDom = false;
  let appObserverConnected = false;
  let syncTimer = 0;
  let speedLineTimer = 0;
  let streamWatchTimer = 0;

  const stashFrag = document.createDocumentFragment();
  const stashList = [];

  const runWhenIdle = (fn, timeout = 300) => (
    typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout }) : setTimeout(fn, 16)
  );
  const matchesSel = (node, sel) => Boolean(node && (node.matches?.(sel) || node.querySelector(sel)));
  const syncPrunedClass = (resetFold = false) => {
    const root = document.documentElement;
    if (!root) return;
    const activeMode = cfg.enabled && !cfg.speedMode ? cfg.keepN : 0;
    root.classList.toggle(PRUNED_CLASS, stashList.length > 0);
    root.classList.toggle(HISTORY_1_CLASS, Boolean(cfg.enabled && cfg.keepN === 1));
    root.classList.toggle(HISTORY_2_CLASS, activeMode === 2);
    root.classList.toggle(HISTORY_3_CLASS, activeMode === 3);
    const key = String(activeMode);
    if (resetFold || key !== lastHistoryModeKey) {
      lastHistoryModeKey = key;
      window.dispatchEvent(new CustomEvent('tm-history-mode', {
        detail: { enabled: activeMode > 0, keepN: cfg.keepN, reset: Boolean(resetFold) }
      }));
    }
  };

  const notifyPrunedSync = () => {
    if (cfg.enabled && !cfg.speedMode && (cfg.keepN === 2 || cfg.keepN === 3)) {
      window.dispatchEvent(new CustomEvent('tm-pruned-sync'));
    }
  };

  const css = `
    #${PANEL_ID} { display: flex; flex-direction: column; gap: 10px; width: 100%; margin-top: 14px; box-sizing: border-box; font-family: 'Google Sans Text', 'Google Sans', Roboto, Inter, sans-serif; }
    #${PANEL_ID} .tm-pruner-header { display: flex; align-items: center; justify-content: space-between; width: 100%; padding: 2px 0; border: none; background: transparent; color: #565b61d6; font: 400 12px/16px inherit; cursor: pointer; box-sizing: border-box; }
    #${PANEL_ID} .tm-pruner-header:hover, #${PANEL_ID} .tm-pruner-header:hover .tm-pruner-title-wrap { color: #202124; }
    #${PANEL_ID} .tm-pruner-title-wrap { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #565b61d6; }
    #${PANEL_ID} .tm-pruner-badge { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 16px; padding: 0 5px; border-radius: 9999px; background: #f0f4f9; border: 1px solid #dce2ea; color: #5f6368; font: 500 10.5px/14px inherit; font-variant-numeric: tabular-nums; box-sizing: border-box; }
    #${PANEL_ID} .tm-pruner-chevron { width: 15px; height: 15px; stroke: rgb(86 91 97); stroke-width: 1.9; fill: none; stroke-linecap: round; stroke-linejoin: round; transition: transform 0.15s ease; margin-right: 9px; flex-shrink: 0; }
    #${PANEL_ID}:not(.is-collapsed) .tm-pruner-chevron { transform: rotate(180deg); }
    #${PANEL_ID} .tm-pruner-body { display: flex; flex-direction: column; gap: 8px; width: 100%; }
    #${PANEL_ID}.is-collapsed .tm-pruner-body { display: none; }
    #${PANEL_ID} .tm-pruner-toggle { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; min-height: 38px; padding: 8px 12px; border: 1px solid var(--color-v3-outline, #747775); border-radius: 12px; background: transparent; color: var(--color-v3-text, #202124); font: 500 13px/18px Inter, sans-serif; cursor: pointer; box-sizing: border-box; transition: background 0.15s ease, border-color 0.15s ease; }
    #${PANEL_ID} .tm-pruner-toggle[aria-pressed="true"] { background: #e8f0fe; color: #1a73e8; border-color: #d2e3fc; }
    #${PANEL_ID} .tm-pruner-label { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: left; }
    #${PANEL_ID} .tm-pruner-state { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.4px; opacity: 0.7; flex-shrink: 0; }
    #${PANEL_ID} .tm-pruner-toggle[aria-pressed="true"] .tm-pruner-state { opacity: 1; }
    #${PANEL_ID} .tm-pruner-seg { display: grid; grid-template-columns: 1fr 1fr 1fr 2fr; gap: 2px; padding: 3px; border-radius: 10px; background: #f0f4f9; border: 1px solid #e3e8ef; box-sizing: border-box; transition: opacity 0.15s ease; }
    #${PANEL_ID}.is-off .tm-pruner-seg { opacity: 0.72; }
    #${PANEL_ID} .tm-pruner-seg-btn { border: none; border-radius: 7px; height: 26px; padding: 0 4px; background: transparent; color: #5f6368; font: 500 12px/26px inherit; font-variant-numeric: tabular-nums; white-space: nowrap; cursor: pointer; transition: background 0.15s ease, color 0.15s ease, box-shadow 0.15s ease; }
    #${PANEL_ID} .tm-pruner-seg-btn:hover:not([aria-pressed="true"]) { color: #202124; background: rgba(60, 64, 67, 0.05); }
    #${PANEL_ID} .tm-pruner-seg-btn[aria-pressed="true"] { background: #ffffff; color: #1a73e8; box-shadow: 0 1px 2px rgba(60, 64, 67, 0.16); }
    #${PANEL_ID} .tm-seg-speed[aria-pressed="true"] { color: #b45309; background: #fef3c7; }
    #${SPEED_OFF_ID} {
      position: fixed;
      z-index: 2147483645;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 0 4px;
      border-radius: 7px;
      border: 1px solid #fcd34d;
      background: #fef3c7;
      color: #b45309;
      font: 500 12px/26px 'Google Sans Text', 'Google Sans', Roboto, Inter, sans-serif;
      white-space: nowrap;
      cursor: pointer;
      box-sizing: border-box;
      box-shadow: 0 1px 2px rgba(60, 64, 67, 0.16);
    }
    #${SPEED_OFF_ID}:hover { background: #fde68a; }
    #${SPEED_LINE_ID} {
      position: fixed;
      left: 50%;
      top: 44%;
      transform: translate(-50%, -50%);
      z-index: 2147483644;
      width: min(720px, calc(100vw - 48px));
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 11px 16px;
      border-radius: 14px;
      border: 1px solid #d2e3fc;
      background: #ffffff;
      color: #202124;
      font: 400 13px/18px 'Google Sans Text', 'Google Sans', Roboto, Inter, sans-serif;
      box-shadow: 0 2px 10px rgba(60, 64, 67, 0.08);
      contain: layout style paint;
      cursor: pointer;
      box-sizing: border-box;
    }
    #${SPEED_LINE_ID}:hover { border-color: #8ab4f8; }
    #${SPEED_LINE_ID}[hidden] { display: none !important; }
    html.dark-theme #${SPEED_LINE_ID},
    body.dark-theme #${SPEED_LINE_ID} {
      background: #1e1f20;
      border-color: #3c4657;
      color: #e8eaed;
      box-shadow: 0 2px 12px rgba(0, 0, 0, 0.35);
    }
    #${SPEED_LINE_ID} .tm-speed-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex-shrink: 0;
      background: #9aa0a6;
    }
    #${SPEED_LINE_ID}.is-streaming .tm-speed-dot {
      background: #1a73e8;
      animation: tm-speed-pulse 1s ease-in-out infinite;
    }
    #${SPEED_LINE_ID} .tm-speed-text {
      flex: 1;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12.5px;
    }
    #${SPEED_LINE_ID}.is-empty .tm-speed-text {
      font-family: inherit;
      color: #5f6368;
    }
    html.dark-theme #${SPEED_LINE_ID}.is-empty .tm-speed-text,
    body.dark-theme #${SPEED_LINE_ID}.is-empty .tm-speed-text {
      color: #9aa0a6;
    }
    @keyframes tm-speed-pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.35; }
    }
  `;
  (document.head || document.documentElement).appendChild(Object.assign(document.createElement('style'), { textContent: css }));

  const el = (tag, props = {}, ...children) => {
    const n = Object.assign(document.createElement(tag), props);
    if (children.length) n.append(...children);
    return n;
  };

  function chevronIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'tm-pruner-chevron');
    poly.setAttribute('points', '6 9 12 15 18 9');
    svg.appendChild(poly);
    return svg;
  }

  function saveSpeedBtnRect(btn) {
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    if (r.width >= 20 && r.height >= 16) {
      cfg.speedRect = {
        right: Math.round(window.innerWidth - r.right),
        top: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height)
      };
      saveCfg();
    }
  }

  function positionSpeedOffButton(btn = document.getElementById(SPEED_OFF_ID)) {
    if (!btn) return;
    const r = cfg.speedRect;
    if (r && Number.isFinite(r.right) && Number.isFinite(r.top) && r.width > 0 && r.height > 0) {
      const w = Math.max(48, r.width);
      const h = Math.max(24, r.height);
      const right = Math.max(8, Math.min(window.innerWidth - w - 8, r.right));
      const top = Math.max(8, Math.min(window.innerHeight - h - 8, r.top));
      btn.style.right = `${right}px`;
      btn.style.top = `${top}px`;
      btn.style.left = 'auto';
      btn.style.bottom = 'auto';
      btn.style.width = `${w}px`;
      btn.style.height = `${h}px`;
      btn.style.padding = '0 4px';
    } else {
      btn.style.left = 'auto';
      btn.style.top = 'auto';
      btn.style.right = '18px';
      btn.style.bottom = '18px';
      btn.style.width = 'auto';
      btn.style.height = '28px';
      btn.style.padding = '0 12px';
    }
  }

  function isStreaming() {
    const runNodes = document.querySelectorAll('ms-run-button, ms-run-button button, button.run-button, [data-test-id="run-button"], button.stop-button');
    for (const node of runNodes) {
      if (node.classList.contains('stoppable') || node.classList.contains('stop-button')) return true;
      const aria = `${node.getAttribute('aria-label') || ''} ${node.getAttribute('mattooltip') || ''}`;
      if (/\b(?:stop|cancel|interrupt)\b/i.test(aria)) return true;
      const txt = (node.textContent || '').trim();
      if (/\b(?:stop|stop_circle|cancel)\b/i.test(txt)) return true;
    }
    return false;
  }

  function isIgnoredTailEl(node) {
    return (
      node.tagName === 'MS-THOUGHT-CHUNK' ||
      node.tagName === 'MS-AGENT-ACTIVITY-STEPS' ||
      node.tagName === 'MS-GROUNDING-SOURCES' ||
      node.tagName === 'MS-SEARCH-ENTRY-POINT' ||
      node.tagName === 'BUTTON' ||
      node.tagName === 'MAT-ICON' ||
      node.tagName === 'SVG' ||
      node.tagName === 'STYLE' ||
      node.tagName === 'SCRIPT' ||
      node.classList.contains('code-block-header') ||
      node.classList.contains('turn-footer') ||
      node.classList.contains('actions-container')
    );
  }

  function extractLastGeneratedLine(turn) {
    if (!matchesSel(turn, MODEL_SEL)) return '';
    const chunks = [...turn.querySelectorAll('ms-text-chunk, ms-prompt-chunk.text-chunk')].filter(c =>
      !c.closest('ms-thought-chunk, ms-agent-activity-steps') &&
      [...c.childNodes].some(n =>
        (n.nodeType === 3 && n.nodeValue?.trim()) ||
        (n.nodeType === 1 && n.tagName !== 'MS-THOUGHT-CHUNK' && n.tagName !== 'MS-AGENT-ACTIVITY-STEPS')
      )
    );
    const root = chunks.at(-1) || turn.querySelector('.turn-content, ms-cmark-node');
    if (!root) return '';

    let raw = '';
    let hasText = false;
    let done = false;

    function walk(node) {
      if (done) return;
      if (node.nodeType === 3) {
        let txt = node.nodeValue || '';
        if (!hasText) {
          txt = txt.replace(/\s+$/, '');
          if (!txt) return;
          hasText = true;
        }
        const nl = txt.lastIndexOf('\n');
        if (nl !== -1) {
          raw = txt.slice(nl + 1) + raw;
          done = true;
          return;
        }
        raw = txt + raw;
        if (raw.length >= 240) done = true;
        return;
      }
      if (node.nodeType !== 1 || isIgnoredTailEl(node)) return;
      if (node.tagName === 'BR' || node.tagName === 'HR') {
        if (hasText) done = true;
        return;
      }
      for (let c = node.lastChild; c && !done; c = c.previousSibling) {
        walk(c);
      }
      if (hasText && BLOCK_TAGS.has(node.tagName)) done = true;
    }

    walk(root);
    const line = raw.replace(/\s+/g, ' ').trim();
    return line.length > 160 ? `…${line.slice(-159)}` : line;
  }

  function stopSpeedLineWatchers() {
    lastTurnObserver.disconnect();
    observedLastTurn = null;
    clearTimeout(speedLineTimer);
    speedLineTimer = 0;
    clearTimeout(streamWatchTimer);
    streamWatchTimer = 0;
  }

  function ensureSpeedLineEl() {
    let box = document.getElementById(SPEED_LINE_ID);
    if (box) return box;
    box = el('div', {
      id: SPEED_LINE_ID,
      role: 'button',
      tabIndex: 0,
      title: 'Click to exit Speed mode and show full output'
    },
      el('span', { className: 'tm-speed-dot' }),
      el('span', { className: 'tm-speed-text' })
    );
    box.addEventListener('click', exitSpeedMode);
    box.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); exitSpeedMode(); }
    });
    (document.body || document.documentElement).appendChild(box);
    return box;
  }

  function updateSpeedLine() {
    if (!cfg.speedMode) return;
    const container = document.querySelector('div.chat-session-content');
    const turns = getDomTurns(container);
    const lastTurn = turns.at(-1) || null;
    const streaming = isStreaming();
    const box = ensureSpeedLineEl();

    if (!lastTurn && !streaming) {
      box.hidden = true;
      return;
    }

    const line = extractLastGeneratedLine(lastTurn);
    const textEl = box.querySelector('.tm-speed-text');
    box.hidden = false;
    box.classList.toggle('is-streaming', streaming);
    box.classList.toggle('is-empty', !line);
    textEl.textContent = line || (streaming ? 'Streaming response…' : 'Output hidden in Speed mode (click to show)');

    if (streaming && !streamWatchTimer) {
      streamWatchTimer = setTimeout(() => {
        streamWatchTimer = 0;
        if (cfg.speedMode) updateSpeedLine();
      }, 250);
    }
  }

  function attachLastTurnObserver(turn) {
    if (!cfg.speedMode) {
      stopSpeedLineWatchers();
      return;
    }
    if (!turn || !turn.isConnected) {
      lastTurnObserver.disconnect();
      observedLastTurn = null;
      return;
    }
    if (observedLastTurn !== turn) {
      lastTurnObserver.disconnect();
      observedLastTurn = turn;
      lastTurnObserver.observe(turn, { childList: true, subtree: true, characterData: true });
    }
  }

  const lastTurnObserver = new MutationObserver(() => {
    if (!cfg.speedMode) return;
    lastTurnObserver.disconnect();
    if (speedLineTimer) return;
    speedLineTimer = setTimeout(() => {
      speedLineTimer = 0;
      if (!cfg.speedMode) return;
      updateSpeedLine();
      const turns = getDomTurns();
      observedLastTurn = null;
      attachLastTurnObserver(turns.at(-1) || null);
    }, 100);
  });

  function syncSpeedOffButton() {
    let existingBtn = document.getElementById(SPEED_OFF_ID);
    const existingLine = document.getElementById(SPEED_LINE_ID);
    if (!cfg.speedMode) {
      existingBtn?.remove();
      existingLine?.remove();
      stopSpeedLineWatchers();
      return;
    }
    if (!existingBtn) {
      existingBtn = el('button', {
        id: SPEED_OFF_ID,
        type: 'button',
        textContent: 'Speed',
        title: 'Speed mode active — click to restore full UI & output'
      });
      existingBtn.addEventListener('click', exitSpeedMode);
      (document.body || document.documentElement).appendChild(existingBtn);
    }
    positionSpeedOffButton(existingBtn);
    const turns = getDomTurns();
    attachLastTurnObserver(turns.at(-1) || null);
    updateSpeedLine();
  }

  function applyGlobalSpeedMode(on) {
    const active = Boolean(on);
    try {
      if (active) localStorage.setItem(SPEED_MODE_KEY, '1');
      else localStorage.removeItem(SPEED_MODE_KEY);
    } catch {}
    const changed = Boolean(window.AI_STUDIO_SPEED_MODE) !== active;
    window.AI_STUDIO_SPEED_MODE = active;
    document.documentElement?.classList.toggle('tw-speed-mode', active);
    syncSpeedOffButton();
    if (changed) {
      window.dispatchEvent(new CustomEvent('tm-speed-mode', { detail: active }));
    }
  }

  function findChatScrollers() {
    const scrollers = [];
    const content = document.querySelector('div.chat-session-content');
    for (let p = content; p; p = p.parentElement) {
      if (p.scrollHeight <= p.clientHeight + 2) continue;
      const oy = getComputedStyle(p).overflowY;
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay' || p === document.scrollingElement) {
        scrollers.push(p);
      }
    }
    return scrollers;
  }

  function clearScrollTopTimers() {
    for (const id of scrollTopTimers) clearTimeout(id);
    scrollTopTimers = [];
  }

  function jumpChatToTopNow() {
    const scrollers = findChatScrollers();
    if (scrollers.length) {
      for (const s of scrollers) {
        try { s.scrollTo({ top: 0, behavior: 'instant' }); }
        catch { s.scrollTop = 0; }
      }
      return;
    }
    const firstTurn = getDomTurns()[0];
    if (firstTurn) {
      try { firstTurn.scrollIntoView({ behavior: 'instant', block: 'start' }); }
      catch { firstTurn.scrollIntoView({ block: 'start' }); }
    }
  }

  function scrollChatToTop() {
    clearScrollTopTimers();
    jumpChatToTopNow();
    requestAnimationFrame(jumpChatToTopNow);
    scrollTopTimers.push(setTimeout(jumpChatToTopNow, 80));
  }

  function exitSpeedMode() {
    if (!cfg.speedMode) return;
    cfg.speedMode = false;
    cfg.enabled = true;
    pendingScrollTop = false;
    clearScrollTopTimers();
    saveCfg();
    applyGlobalSpeedMode(false);
    if (cfg.keepN > 1) restoreStashed();
    startObserver();
    updatePanelUI();
    schedulePrune(0);
    requestAnimationFrame(() => {
      for (const s of findChatScrollers()) s.scrollTop = s.scrollHeight;
    });
  }

  applyGlobalSpeedMode(cfg.speedMode);
  syncPrunedClass();

  function getDomTurns(container = document.querySelector('div.chat-session-content')) {
    if (!container) return [];
    const direct = [];
    for (const n of container.children) {
      if (n.tagName === 'MS-CHAT-TURN') direct.push(n);
    }
    if (direct.length) return direct;
    return [...container.querySelectorAll('ms-chat-turn')].filter(t => !t.parentElement?.closest('ms-chat-turn'));
  }

  const getTurnRole = t => (matchesSel(t, MODEL_SEL) ? 'model' : matchesSel(t, USER_SEL) ? 'user' : 'other');

  function getTurnGroups(turns) {
    const groups = [];
    for (let i = 0; i < turns.length; i++) {
      const role = getTurnRole(turns[i]);
      const prev = groups.at(-1);
      if (prev && (prev.role === role || role === 'other')) prev.end = i;
      else groups.push({ role, start: i, end: i });
    }
    return groups;
  }

  function findPrevResponseIndex(turns) {
    const groups = getTurnGroups(turns);
    if (!groups.length) return -1;
    const modelGroups = groups.filter(g => g.role === 'model');
    if (!modelGroups.length) return -1;
    const last = groups.at(-1);
    if (last.role === 'model') {
      return modelGroups.length >= 2 ? modelGroups.at(-2).end : -1;
    }
    return modelGroups.at(-1).end;
  }

  function syncPrevResponseClass(turns = getDomTurns()) {
    const active = Boolean(cfg.enabled && !cfg.speedMode && cfg.keepN === 3);
    const prevIdx = active ? findPrevResponseIndex(turns) : -1;
    const targetTurn = prevIdx >= 0 ? (turns[prevIdx] || null) : null;
    for (const node of document.querySelectorAll(`div.chat-session-content .${PREV_RESP_CLASS}`)) {
      if (node !== targetTurn) node.classList.remove(PREV_RESP_CLASS);
    }
    for (const item of stashList) {
      item.turn.classList.remove(PREV_RESP_CLASS);
    }
    if (targetTurn) targetTurn.classList.add(PREV_RESP_CLASS);
  }

  function findCutoffIndex(turns) {
    if (cfg.speedMode || cfg.keepN === 1) {
      if (cfg.speedMode) return turns.length - 1;
      const groups = getTurnGroups(turns);
      if (!groups.length) return -1;
      const last = groups.at(-1);
      return last.role === 'model' ? last.end : last.start;
    }
    if (cfg.keepN === 3) {
      const prevIdx = findPrevResponseIndex(turns);
      return prevIdx >= 0 ? prevIdx : 0;
    }
    const groups = getTurnGroups(turns);
    if (!groups.length) return -1;
    let seenUsers = 0;
    for (let g = groups.length - 1; g >= 0; g--) {
      if (groups[g].role === 'user' && ++seenUsers === cfg.keepN - 1) return groups[g].start;
    }
    return 0;
  }

  function restoreStashed(silent = false) {
    if (!stashList.length) {
      if (!silent) {
        syncPrevResponseClass();
        syncPrunedClass();
      }
      return;
    }
    isMutatingDom = true;
    try {
      for (const item of stashList) {
        item.turn.classList.remove(PREV_RESP_CLASS);
        if (item.anchor.isConnected && item.anchor.parentNode) {
          item.anchor.parentNode.insertBefore(item.turn, item.anchor);
          item.anchor.remove();
        }
      }
      stashList.length = 0;
      stashFrag.textContent = '';
    } finally {
      isMutatingDom = false;
      if (!silent) {
        syncPrevResponseClass();
        syncPrunedClass();
      }
    }
  }

  function syncTurnsObserver(container, turns) {
    if (!container) {
      turnsObserver.disconnect();
      containerRootObserver.disconnect();
      observedTurnsHosts.clear();
      observedTurnsSubtree = false;
      return;
    }

    const parents = new Set();
    for (const child of container.children) {
      if (child.tagName !== 'MS-CHAT-TURN') parents.add(child);
    }
    for (const t of turns) {
      if (t.parentElement && t.parentElement !== container) parents.add(t.parentElement);
    }

    const needSubtree = parents.size === 0;
    const targetSet = needSubtree ? new Set([container]) : parents;

    let same = observedTurnsSubtree === needSubtree && observedTurnsHosts.size === targetSet.size;
    if (same) {
      for (const p of targetSet) {
        if (!p.isConnected || !observedTurnsHosts.has(p)) { same = false; break; }
      }
    }
    if (same) return;

    turnsObserver.disconnect();
    observedTurnsHosts.clear();
    observedTurnsSubtree = needSubtree;
    for (const p of targetSet) {
      turnsObserver.observe(p, { childList: true, subtree: needSubtree });
      observedTurnsHosts.add(p);
    }
  }

  function pruneTurns() {
    pruneTimer = null;
    const shouldScrollTop = pendingScrollTop;

    if (!cfg.enabled && !cfg.speedMode) {
      pendingScrollTop = false;
      restoreStashed();
      updatePanelUI();
      return;
    }
    const container = document.querySelector('div.chat-session-content');
    if (!container) {
      pendingScrollTop = false;
      if (cfg.speedMode) syncSpeedOffButton();
      updatePanelUI();
      return;
    }
    if (container.querySelector('ms-chat-turn textarea')) {
      pendingScrollTop = false;
      if (shouldScrollTop) scrollChatToTop();
      return;
    }

    const turns = getDomTurns(container);
    syncTurnsObserver(container, turns);
    syncPrevResponseClass(turns);

    if (turns.length <= 1) {
      pendingScrollTop = false;
      updatePanelUI();
      notifyPrunedSync();
      if (cfg.speedMode) {
        attachLastTurnObserver(turns[0] || null);
        updateSpeedLine();
      } else if (shouldScrollTop) {
        scrollChatToTop();
      }
      return;
    }

    pendingScrollTop = false;

    const cutoff = findCutoffIndex(turns);
    if (cutoff <= 0) {
      updatePanelUI();
      notifyPrunedSync();
      if (cfg.speedMode) {
        attachLastTurnObserver(turns.at(-1) || null);
        updateSpeedLine();
      } else if (shouldScrollTop) {
        scrollChatToTop();
      }
      return;
    }

    const scroller = cfg.speedMode ? null : (findChatScrollers()[0] || null);
    const distFromBottom = scroller ? scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight : 0;

    isMutatingDom = true;
    try {
      for (let i = 0; i < cutoff; i++) {
        const turn = turns[i];
        const parent = turn.parentNode;
        if (!parent) continue;
        const anchor = document.createComment('tm-prune-slot');
        parent.insertBefore(anchor, turn);
        stashFrag.appendChild(turn);
        stashList.push({ turn, anchor });
      }
    } finally {
      isMutatingDom = false;
      syncPrevResponseClass(getDomTurns(container));
      syncPrunedClass();
      notifyPrunedSync();
    }

    if (shouldScrollTop) scrollChatToTop();
    else if (scroller && distFromBottom < 120) scroller.scrollTop = scroller.scrollHeight;

    if (cfg.speedMode) {
      attachLastTurnObserver(turns.at(-1) || null);
      updateSpeedLine();
    }
    updatePanelUI();
  }

  function schedulePrune(delay = 450) {
    if (!cfg.enabled && !cfg.speedMode) return;
    clearTimeout(pruneTimer);
    pruneTimer = setTimeout(pruneTurns, delay);
  }

  function updatePanelUI(resetFold = false) {
    syncPrunedClass(resetFold);
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    const isPruningActive = cfg.enabled || cfg.speedMode;
    panel.classList.toggle('is-off', !isPruningActive);
    panel.classList.toggle('is-collapsed', cfg.collapsed);

    const hiddenTotal = stashList.length;
    panel.querySelector('.tm-pruner-header').setAttribute('aria-expanded', String(!cfg.collapsed));
    const badge = panel.querySelector('.tm-pruner-badge');
    badge.textContent = String(hiddenTotal);
    badge.style.display = hiddenTotal > 0 ? '' : 'none';

    const toggle = panel.querySelector('.tm-pruner-toggle');
    const toggleLabel = panel.querySelector('.tm-pruner-label');
    if (toggleLabel) {
      toggleLabel.textContent = cfg.enabled ? (MODE_LABELS[cfg.keepN] || 'Auto-hide') : 'Auto-hide';
    }
    toggle.setAttribute('aria-pressed', String(isPruningActive));
    panel.querySelector('.tm-pruner-state').textContent = cfg.enabled ? 'On' : 'Off';
    panel.querySelectorAll('.tm-seg-n').forEach(b => b.setAttribute('aria-pressed', String(!cfg.speedMode && Number(b.dataset.n) === cfg.keepN)));
    panel.querySelector('.tm-seg-speed').setAttribute('aria-pressed', String(cfg.speedMode));
  }

  function mountRightBarPanel() {
    if (cfg.speedMode) return;
    const area = document.querySelector('ms-right-side-panel ms-run-settings > .settings-items-wrapper > .scrollable-area');
    if (!area || document.getElementById(PANEL_ID)) return;

    const headerBtn = el('button', { type: 'button', className: 'tm-pruner-header', ariaLabel: 'Expand or collapse history' },
      el('span', { className: 'tm-pruner-title-wrap' }, el('span', { textContent: 'History' }), el('span', { className: 'tm-pruner-badge', title: 'Hidden older messages' })),
      chevronIcon()
    );
    headerBtn.addEventListener('click', () => { cfg.collapsed = !cfg.collapsed; saveCfg(); updatePanelUI(); });

    const toggleBtn = el('button', { type: 'button', className: 'tm-pruner-toggle' },
      el('span', { className: 'tm-pruner-label', textContent: 'Auto-hide' }),
      el('span', { className: 'tm-pruner-state' })
    );
    toggleBtn.addEventListener('click', () => {
      if (cfg.speedMode) {
        exitSpeedMode();
        return;
      }
      cfg.enabled = !cfg.enabled;
      pendingScrollTop = false;
      clearScrollTopTimers();
      saveCfg();
      if (!cfg.enabled) restoreStashed(true);
      updatePanelUI(cfg.enabled && (cfg.keepN === 2 || cfg.keepN === 3));
      if (cfg.enabled) {
        clearTimeout(pruneTimer);
        pruneTurns();
      }
    });

    const nTitles = { 1: 'Latest reply only', 2: 'Current prompt & reply', 3: 'Previous response onward' };
    const nBtns = [1, 2, 3].map(n => {
      const b = el('button', { type: 'button', className: 'tm-pruner-seg-btn tm-seg-n', textContent: String(n), title: nTitles[n] });
      b.dataset.n = String(n);
      b.addEventListener('click', () => {
        const wasSpeed = cfg.speedMode;
        const prevKeepN = cfg.keepN;
        cfg.speedMode = false;
        cfg.enabled = true;
        cfg.keepN = n;
        pendingScrollTop = true;
        saveCfg();
        if (wasSpeed) applyGlobalSpeedMode(false);
        if (n > prevKeepN || (wasSpeed && n > 1)) restoreStashed(true);
        updatePanelUI(n === 2 || n === 3);
        if (wasSpeed) startObserver();
        clearTimeout(pruneTimer);
        pruneTurns();
      });
      return b;
    });

    const speedBtn = el('button', {
      type: 'button',
      className: 'tm-pruner-seg-btn tm-seg-speed',
      textContent: 'Speed',
      title: 'Keep latest reply + hide output (shows last generated line only) for fastest streaming'
    });
    speedBtn.addEventListener('click', () => {
      if (cfg.speedMode) return;
      saveSpeedBtnRect(speedBtn);
      cfg.speedMode = true;
      cfg.enabled = true;
      pendingScrollTop = false;
      clearScrollTopTimers();
      saveCfg();
      panelObserver.disconnect();
      observedPanelHost = null;
      applyGlobalSpeedMode(true);
      syncObservers();
      schedulePrune(0);
    });

    const body = el('div', { className: 'tm-pruner-body' },
      toggleBtn,
      el('div', { className: 'tm-pruner-seg' }, ...nBtns, speedBtn)
    );
    (area.querySelector('.settings-content') || area).appendChild(el('div', { id: PANEL_ID }, headerBtn, body));
    updatePanelUI();
    if (!cfg.speedRect) requestAnimationFrame(() => saveSpeedBtnRect(speedBtn));
  }

  function getStashedTurnForMarker(btn) {
    const rail = btn.closest('ms-scroll-rail');
    if (!rail) return null;
    const markers = [...rail.querySelectorAll('button.marker')];
    const markerIdx = markers.indexOf(btn);
    if (markerIdx === -1) return null;

    const stashedSet = new Set(stashList.map(s => s.turn));
    const allTurns = [...stashList.map(s => s.turn), ...getDomTurns()];
    const userGroups = getTurnGroups(allTurns).filter(g => g.role === 'user');
    if (!userGroups.length) return null;

    if (userGroups.length === markers.length) {
      const target = allTurns[userGroups[markerIdx].start];
      return stashedSet.has(target) ? target : null;
    }

    const rawLabel = (btn.getAttribute('aria-label') || '').trim();
    const labelText = rawLabel.replace(/^Jump to:\s*/i, '').replace(/…$/, '').trim().replace(/\s+/g, ' ').toLowerCase();

    if (markerIdx < userGroups.length) {
      const candidate = allTurns[userGroups[markerIdx].start];
      if (!labelText) return stashedSet.has(candidate) ? candidate : null;
      const candText = (candidate.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (candText.includes(labelText.slice(0, 60))) {
        return stashedSet.has(candidate) ? candidate : null;
      }
    }

    if (labelText) {
      const needle = labelText.slice(0, 60);
      for (const g of userGroups) {
        const turn = allTurns[g.start];
        const txt = (turn.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (txt.includes(needle)) return stashedSet.has(turn) ? turn : null;
      }
    }
    return null;
  }

  document.addEventListener('click', e => {
    if (cfg.speedMode) {
      if (!observedContainer?.isConnected) setTimeout(syncObservers, 120);
      else setTimeout(updateSpeedLine, 80);
    } else if (
      e.target instanceof Element &&
      !document.getElementById(PANEL_ID) &&
      (e.target.closest('ms-playground-toolbar, ms-right-side-panel') || (observedContainer && !observedContainer.isConnected))
    ) {
      setTimeout(syncObservers, 120);
    }
    if (stashList.length === 0 || !(e.target instanceof Element)) return;

    let targetTurn = null;
    const marker = e.target.closest('ms-scroll-rail button.marker');
    if (marker) {
      targetTurn = getStashedTurnForMarker(marker);
    } else {
      const item = e.target.closest('.items-scrollbar-item');
      const btn = e.target.closest('button[aria-controls]') || item?.querySelector('button[aria-controls]');
      const turnId = btn?.getAttribute('aria-controls');
      if (turnId && !document.getElementById(turnId)) {
        targetTurn = stashList.find(s => s.turn.id === turnId)?.turn || null;
      }
    }

    if (targetTurn) {
      e.preventDefault();
      e.stopImmediatePropagation();
      cfg.enabled = false;
      if (cfg.speedMode) {
        cfg.speedMode = false;
        applyGlobalSpeedMode(false);
      }
      saveCfg();
      restoreStashed();
      startObserver();
      updatePanelUI();
      requestAnimationFrame(() => {
        targetTurn.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }, true);

  function handleTurnsMutation() {
    if (isMutatingDom) return;
    const container = observedContainer;
    const turns = getDomTurns(container);
    if (container) syncTurnsObserver(container, turns);
    if (cfg.speedMode) {
      attachLastTurnObserver(turns.at(-1) || null);
      updateSpeedLine();
    }
    schedulePrune(cfg.speedMode || cfg.keepN === 1 ? 100 : 350);
  }

  const turnsObserver = new MutationObserver(handleTurnsMutation);
  const containerRootObserver = new MutationObserver(handleTurnsMutation);
  const containerParentObserver = new MutationObserver(() => {
    if (!observedContainer?.isConnected && !syncTimer) {
      syncTimer = setTimeout(() => {
        syncTimer = 0;
        startObserver();
      }, 120);
    }
  });
  const panelObserver = new MutationObserver(() => {
    if (!cfg.speedMode && !document.getElementById(PANEL_ID)) mountRightBarPanel();
  });

  function syncObservers() {
    if (!cfg.speedMode) {
      mountRightBarPanel();
      const panelHost = document.querySelector('ms-right-side-panel');
      if (panelHost !== observedPanelHost) {
        panelObserver.disconnect();
        observedPanelHost = panelHost;
        if (panelHost) panelObserver.observe(panelHost, { childList: true, subtree: true });
      }
    } else if (observedPanelHost) {
      panelObserver.disconnect();
      observedPanelHost = null;
    }

    const container = document.querySelector('div.chat-session-content');
    if (container !== observedContainer) {
      turnsObserver.disconnect();
      containerRootObserver.disconnect();
      observedContainer = container;
      observedTurnsHosts.clear();
      observedTurnsSubtree = false;
      stashList.length = 0;
      stashFrag.textContent = '';
      syncPrunedClass();
      if (container) {
        const turns = getDomTurns(container);
        syncTurnsObserver(container, turns);
        containerRootObserver.observe(container, { childList: true });
        schedulePrune(cfg.speedMode ? 120 : 450);
      }
    } else if (container && (!observedTurnsHosts.size || [...observedTurnsHosts].some(p => !p.isConnected))) {
      syncTurnsObserver(container, getDomTurns(container));
    }

    const parent = observedContainer?.parentElement || null;
    if (cfg.speedMode && parent) {
      if (observedContainerParent !== parent) {
        containerParentObserver.disconnect();
        observedContainerParent = parent;
        containerParentObserver.observe(parent, { childList: true });
      }
    } else if (observedContainerParent) {
      containerParentObserver.disconnect();
      observedContainerParent = null;
    }

    if (cfg.speedMode && observedContainer?.isConnected && appObserverConnected) {
      appObserver.disconnect();
      appObserverConnected = false;
    }
    syncSpeedOffButton();
  }

  const appObserver = new MutationObserver(recs => {
    if (syncTimer) return;
    if (cfg.speedMode) {
      if (observedContainer?.isConnected) return;
    } else if (observedContainer?.isConnected && observedPanelHost?.isConnected && document.getElementById(PANEL_ID)) {
      return;
    }
    const hasRelevantAdd = recs.some(r =>
      r.addedNodes.length > 0 &&
      !(r.target instanceof Element && r.target.closest(IGNORED_APP_SEL))
    );
    if (!hasRelevantAdd) return;
    const delay = observedContainer?.isConnected ? 500 : 200;
    syncTimer = setTimeout(() => {
      syncTimer = 0;
      syncObservers();
    }, delay);
  });

  function startObserver() {
    if (!document.body) return;
    syncObservers();
    if (!appObserverConnected && !(cfg.speedMode && observedContainer?.isConnected)) {
      appObserver.observe(document.body, { childList: true, subtree: true });
      appObserverConnected = true;
    }
  }

  const scheduleBoot = () => runWhenIdle(startObserver, 300);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleBoot, { once: true });
  } else {
    scheduleBoot();
  }

  window.addEventListener('resize', () => {
    if (cfg.speedMode) positionSpeedOffButton();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') startObserver();
  });

  const onRouteChange = () => {
    const currentContainer = document.querySelector('div.chat-session-content');
    if (observedContainer?.isConnected && currentContainer === observedContainer) {
      lastPath = location.pathname;
      if (cfg.enabled || cfg.speedMode) schedulePrune(150);
      return;
    }
    if (location.pathname === lastPath && observedContainer?.isConnected) return;
    lastPath = location.pathname;
    pendingScrollTop = false;
    clearScrollTopTimers();
    clearTimeout(pruneTimer);
    clearTimeout(syncTimer);
    syncTimer = 0;
    turnsObserver.disconnect();
    containerRootObserver.disconnect();
    containerParentObserver.disconnect();
    observedTurnsHosts.clear();
    observedTurnsSubtree = false;
    observedContainerParent = null;
    observedContainer = null;
    stopSpeedLineWatchers();
    stashList.length = 0;
    stashFrag.textContent = '';
    syncPrunedClass();
    updatePanelUI();
    runWhenIdle(startObserver, 200);
  };
  window.addEventListener('tm-route-change', onRouteChange);
  window.addEventListener('popstate', onRouteChange);
})();
