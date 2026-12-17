// ais-newtab/launcher.js
(() => {
  'use strict';

  const {
    STORAGE_KEYS, createAutoResize, showOverlayRefreshPill, initFastCodeblockPaste,
    normalizeBlissMode, getCachedBlissMode, cacheBlissMode, saveBlissMode,
    applyBlissClasses, resolveBlissCommand, getBlissPhotoUrl
  } = window.AI_STUDIO_EXT;
  const isForcedFocus = new URLSearchParams(location.search).get('focus') === '1';

  let currentBlissMode = getCachedBlissMode();
  let sysInstSkipped = false;
  const applyBliss = mode => {
    currentBlissMode = normalizeBlissMode(mode);
    applyBlissClasses(document.documentElement, currentBlissMode);
  };
  applyBliss(currentBlissMode);

  function initLauncher(shouldFocusPrompt, focusMode, showFooterGuide, skipPromptReopen = false) {
    const bg = document.getElementById('bg');
    const capsule = document.getElementById('capsule');
    const textarea = document.getElementById('prompt');
    const modelPill = document.getElementById('modelPill');
    const sysInstPill = document.getElementById('sysInstPill');
    const ntpGuide = document.getElementById('ntpGuide');
    const ntpGuideDone = document.getElementById('ntpGuideDone');

    if (bg) {
      const blissUrl = getBlissPhotoUrl();
      if (blissUrl) bg.style.setProperty('--bliss-photo', `url("${blissUrl}")`);
    }

    const clickTwiceMode = focusMode !== 'prompt' || skipPromptReopen;
    let prewarmed = false;
    let submitting = false;
    let guideActive = showFooterGuide;
    let armedToDismiss = !clickTwiceMode;
    let needsFocusClick = false;
    let focusResetTimer = 0;
    const resetDismissArm = () => {
      if (clickTwiceMode) armedToDismiss = false;
    };

    const autoResize = createAutoResize(textarea);
    initFastCodeblockPaste({ shouldIgnore: () => submitting });

    const focusPrompt = () => { if (!submitting) textarea.focus({ preventScroll: true }); };
    const triggerPrewarm = () => {
      if (prewarmed || guideActive) return;
      prewarmed = true;
      chrome.runtime.sendMessage({ type: 'LAUNCHER_OPENED' }).catch(() => {});
    };

    if (guideActive && ntpGuide) {
      ntpGuide.hidden = false;
      ntpGuideDone?.addEventListener('click', () => {
        guideActive = false;
        ntpGuide.hidden = true;
        chrome.storage.local.set({ [STORAGE_KEYS.footerGuideDismissed]: true });
        if (focusMode === 'prompt') {
          chrome.runtime.sendMessage({ type: 'REOPEN_FOCUSED_LAUNCHER' }).catch(() => {});
        } else {
          triggerPrewarm();
        }
      });
    }

    async function submit(autoSubmit = true, extra = {}) {
      if (submitting) return;
      const prompt = textarea.value;
      if (autoSubmit && !prompt.trim()) return;
      submitting = true;
      textarea.readOnly = true;
      await chrome.runtime.sendMessage({
        type: 'SUBMIT_FROM_LAUNCHER',
        payload: { prompt, files: [], autoSubmit, skipSystemInstructions: sysInstSkipped, ...extra }
      }).catch(() => {});
    }

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === 'SHOW_SWITCHER_REFRESH') {
        showOverlayRefreshPill();
        sendResponse({ ok: true });
      }
    });

    textarea.addEventListener('input', e => {
      if (!e.isComposing && e.inputType !== 'insertFromPaste') {
        const nextMode = resolveBlissCommand(textarea.value, currentBlissMode);
        if (nextMode !== null) {
          applyBliss(saveBlissMode(nextMode));
          textarea.value = '';
          autoResize();
          resetDismissArm();
          return;
        }
      }
      resetDismissArm();
    });
    capsule.addEventListener('click', () => {
      needsFocusClick = false;
      resetDismissArm();
    });
    modelPill?.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (guideActive || submitting) return;
      submit(false, { openModelPicker: true });
    });
    sysInstPill?.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      if (guideActive || submitting) return;
      sysInstSkipped = true;
      sysInstPill.hidden = true;
      needsFocusClick = false;
      resetDismissArm();
      chrome.runtime.sendMessage({ type: 'CLEAR_WARM_SYSINST' }).catch(() => {});
      focusPrompt();
    });
    window.addEventListener('blur', () => {
      clearTimeout(focusResetTimer);
      if (clickTwiceMode) armedToDismiss = false;
      else needsFocusClick = true;
    });

    textarea.addEventListener('keydown', e => {
      if (submitting) return e.preventDefault();
      if (e.key === 'Tab' && !guideActive && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !textarea.value) {
        e.preventDefault();
        chrome.runtime.sendMessage({ type: 'REOPEN_URL_FOCUSED_LAUNCHER' }).catch(() => {});
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(true); }
    });

    window.addEventListener('paste', e => {
      if (submitting) return;
      const cd = e.clipboardData;
      const hasFiles = Boolean(cd?.files?.length || [...(cd?.items || [])].some(i => i.kind === 'file' || i.type.startsWith('image/')));
      if (hasFiles) {
        e.preventDefault();
        guideActive = false;
        submit(false);
        return;
      }
      guideActive = false;
      requestAnimationFrame(() => setTimeout(() => submit(false), 0));
    });

    const hasDragFiles = e => {
      const dt = e.dataTransfer;
      if (!dt) return false;
      if (dt.files?.length) return true;
      if ([...(dt.types || [])].includes('Files')) return true;
      return [...(dt.items || [])].some(i => i.kind === 'file' || i.type.startsWith('image/'));
    };
    document.addEventListener('dragenter', e => {
      if (submitting || !hasDragFiles(e)) return;
      e.preventDefault();
      guideActive = false;
      submit(false);
    });
    document.addEventListener('dragover', e => {
      if (submitting) return;
      e.preventDefault();
      if (hasDragFiles(e)) {
        guideActive = false;
        submit(false);
        return;
      }
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      capsule.classList.add('is-dragover');
    });
    document.addEventListener('dragleave', e => {
      if (e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) {
        capsule.classList.remove('is-dragover');
      }
    });
    document.addEventListener('drop', e => {
      if (submitting) return;
      e.preventDefault();
      capsule.classList.remove('is-dragover');
      if (hasDragFiles(e)) {
        guideActive = false;
        submit(false);
        return;
      }
      const droppedText = e.dataTransfer?.getData('text/plain');
      if (droppedText) {
        const before = textarea.value.slice(0, textarea.selectionStart ?? textarea.value.length);
        const after = textarea.value.slice(textarea.selectionEnd ?? textarea.value.length);
        textarea.value = before + droppedText + after;
        const pos = before.length + droppedText.length;
        focusPrompt();
        textarea.setSelectionRange(pos, pos);
        autoResize();
      }
    });

    const isOutsideOverlay = target => {
      const ignoreIds = ['tw-channel-switcher-host', 'tm-overlay-refresh-pill'];
      if (ignoreIds.some(id => { const n = document.getElementById(id); return n && (target === n || n.contains(target)); })) return false;
      return !capsule.contains(target) && !modelPill?.contains(target) && !sysInstPill?.contains(target) && !ntpGuide?.contains(target);
    };

    document.addEventListener('click', e => {
      if (guideActive || submitting || window.AI_STUDIO_SWITCHER_BUSY?.()) {
        resetDismissArm();
        return;
      }
      if (!isOutsideOverlay(e.target)) {
        needsFocusClick = false;
        resetDismissArm();
        return;
      }
      if (needsFocusClick || !armedToDismiss) {
        needsFocusClick = false;
        armedToDismiss = true;
        focusPrompt();
        return;
      }
      submit(false);
    });
    window.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || submitting || window.AI_STUDIO_SWITCHER_BUSY?.()) return;
      if (guideActive && ntpGuide) {
        guideActive = false;
        ntpGuide.hidden = true;
        return;
      }
      submit(false);
    });

    window.addEventListener('focus', () => {
      clearTimeout(focusResetTimer);
      if (!clickTwiceMode && needsFocusClick) {
        focusResetTimer = setTimeout(() => { needsFocusClick = false; }, 220);
      }
      focusPrompt();
    });

    if (shouldFocusPrompt) {
      focusPrompt();
      requestAnimationFrame(focusPrompt);
    }

    autoResize();
    triggerPrewarm();
  }

  async function boot() {
    if (document.prerendering) {
      await new Promise(r => document.addEventListener('prerenderingchange', r, { once: true }));
    }

    const [storageRes, guideRes] = await Promise.all([
      chrome.storage.local.get({
        [STORAGE_KEYS.newTabLauncher]: true,
        [STORAGE_KEYS.newTabFocus]: 'prompt',
        [STORAGE_KEYS.activeAccountIndex]: 0,
        [STORAGE_KEYS.accountLastModels]: {},
        [STORAGE_KEYS.autoSystemInstructions]: false,
        [STORAGE_KEYS.systemInstructionsText]: '',
        [STORAGE_KEYS.blissMode]: 0
      }),
      isForcedFocus
        ? Promise.resolve({ showGuide: false })
        : chrome.runtime.sendMessage({ type: 'CHECK_NTP_GUIDE' }).catch(() => ({ showGuide: false }))
    ]);

    const blissMode = cacheBlissMode(normalizeBlissMode(storageRes[STORAGE_KEYS.blissMode]));
    applyBliss(blissMode);

    const rawLauncher = storageRes[STORAGE_KEYS.newTabLauncher];
    const rawMode = storageRes[STORAGE_KEYS.newTabFocus];
    let currentAccountIdx = Number.isInteger(storageRes[STORAGE_KEYS.activeAccountIndex]) ? storageRes[STORAGE_KEYS.activeAccountIndex] : 0;
    let lastModelsMap = (storageRes[STORAGE_KEYS.accountLastModels] && typeof storageRes[STORAGE_KEYS.accountLastModels] === 'object')
      ? storageRes[STORAGE_KEYS.accountLastModels]
      : {};
    let autoSysInstOn = storageRes[STORAGE_KEYS.autoSystemInstructions] === true;
    let sysInstText = typeof storageRes[STORAGE_KEYS.systemInstructionsText] === 'string' ? storageRes[STORAGE_KEYS.systemInstructionsText] : '';

    const renderModelPill = () => {
      const pill = document.getElementById('modelPill');
      const label = document.getElementById('modelPillName');
      if (!pill || !label) return;
      const name = typeof lastModelsMap[String(currentAccountIdx)] === 'string' ? lastModelsMap[String(currentAccountIdx)].trim() : '';
      pill.hidden = !name;
      if (name) label.textContent = name;
    };

    const renderSysInstPill = () => {
      const pill = document.getElementById('sysInstPill');
      if (!pill) return;
      pill.hidden = sysInstSkipped || !autoSysInstOn || !sysInstText.trim();
    };

    const showGuide = Boolean(!isForcedFocus && guideRes?.showGuide);
    const skipPromptReopen = Boolean(!isForcedFocus && guideRes?.skipPromptReopen);
    if (!showGuide && !isForcedFocus && rawLauncher === false) {
      chrome.runtime.sendMessage({ type: 'REDIRECT_TO_NATIVE_NTP' }).catch(() => {});
      return;
    }

    const mode = rawMode === 'url' ? 'url' : 'prompt';

    if (!showGuide && !skipPromptReopen && !isForcedFocus && mode === 'prompt') {
      chrome.runtime.sendMessage({ type: 'REOPEN_FOCUSED_LAUNCHER' }).catch(() => {});
      return;
    }

    renderModelPill();
    renderSysInstPill();
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      let changed = false;
      let sysChanged = false;
      if (changes[STORAGE_KEYS.activeAccountIndex]) {
        const nextIdx = changes[STORAGE_KEYS.activeAccountIndex].newValue;
        currentAccountIdx = Number.isInteger(nextIdx) ? nextIdx : 0;
        changed = true;
      }
      if (changes[STORAGE_KEYS.accountLastModels]) {
        const nextMap = changes[STORAGE_KEYS.accountLastModels].newValue;
        lastModelsMap = (nextMap && typeof nextMap === 'object') ? nextMap : {};
        changed = true;
      }
      if (changes[STORAGE_KEYS.autoSystemInstructions]) {
        autoSysInstOn = changes[STORAGE_KEYS.autoSystemInstructions].newValue === true;
        if (!autoSysInstOn) sysInstSkipped = false;
        sysChanged = true;
      }
      if (changes[STORAGE_KEYS.systemInstructionsText]) {
        sysInstText = typeof changes[STORAGE_KEYS.systemInstructionsText].newValue === 'string'
          ? changes[STORAGE_KEYS.systemInstructionsText].newValue
          : '';
        sysChanged = true;
      }
      if (changes[STORAGE_KEYS.blissMode]) {
        applyBliss(cacheBlissMode(normalizeBlissMode(changes[STORAGE_KEYS.blissMode].newValue)));
      }
      if (changed) renderModelPill();
      if (sysChanged) renderSysInstPill();
    });

    initLauncher(isForcedFocus, mode, showGuide, skipPromptReopen);
  }

  boot();
})();
