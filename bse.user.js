// ==UserScript==
// @name         B站字幕提取器（BSE）
// @namespace    https://github.com/AXARINE/bse
// @version      1.1.0
// @description  在B站普通视频播放器字幕菜单里增加「下载字幕 >」，支持将当前视频已有的 CC / AI 字幕导出为 TXT / SRT / JSON 或一键复制。复用页面登录态，不上传任何内容。
// @author       AXARINE
// @license      GPL-3.0-or-later
// @homepageURL  https://github.com/AXARINE/bse
// @supportURL   https://github.com/AXARINE/bse/issues
// @updateURL    https://raw.githubusercontent.com/AXARINE/bse/main/bse.user.js
// @downloadURL  https://raw.githubusercontent.com/AXARINE/bse/main/bse.user.js
// @match        https://www.bilibili.com/video/*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  if (window.__bseMounted) return;
  window.__bseMounted = true;

  const pad = (value, width = 2) => String(value).padStart(width, '0');

  function formatTimestamp(seconds) {
    const total = Math.round(seconds * 1000);
    return `${pad(Math.floor(total / 3600000))}:${pad(Math.floor(total / 60000) % 60)}:${pad(Math.floor(total / 1000) % 60)},${pad(total % 1000, 3)}`;
  }

  function formatClock(seconds) {
    const total = Math.round(seconds);
    const hours = Math.floor(total / 3600);
    return hours
      ? `${hours}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`
      : `${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
  }

  function renderCues(cues, format) {
    if (format === 'srt') {
      return cues.map((cue, i) => `${i + 1}\n${formatTimestamp(cue.from)} --> ${formatTimestamp(cue.to)}\n${cue.content}\n`).join('\n');
    }
    if (format === 'txt') return cues.map((cue) => `[${formatClock(cue.from)}] ${cue.content}`).join('\n');
    if (format === 'plain') return cues.map((cue) => cue.content).join('\n');
    return JSON.stringify(cues, null, 2);
  }

  function safeFilename(value, maxBytes = 150) {
    const cleaned = String(value || 'subtitle').replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '_');
    let out = '';
    let bytes = 0;
    for (const character of cleaned) {
      const code = character.codePointAt(0);
      const size = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
      if (bytes + size > maxBytes) break;
      out += character;
      bytes += size;
    }
    return out.replace(/[.\s]+$/g, '') || 'subtitle';
  }

  function isAllowedSubtitleUrl(value) {
    if (typeof value !== 'string' || !value) return false;
    let url;
    try {
      url = new URL(value.startsWith('//') ? `https:${value}` : value);
    } catch {
      return false;
    }
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    return /^https:\/\/(?:[a-z0-9-]+\.)*(?:bilibili\.com|hdslb\.com)(?::\d+)?$/i.test(`${url.protocol}//${url.host}`);
  }

  function toTracks(raw) {
    const tracks = [];
    for (const item of raw || []) {
      if (!item || typeof item !== 'object') continue;
      const candidate = item.subtitle_url || item.url;
      if (!isAllowedSubtitleUrl(candidate)) continue;
      const lan = String(item.lan || item.lang || '');
      const lanDoc = String(item.lan_doc || '') || lan || '未知语言';
      tracks.push({
        id: String(item.id || lan || tracks.length),
        lan,
        lanDoc,
        url: candidate.startsWith('//') ? `https:${candidate}` : candidate,
        isAI: lan.toLowerCase().includes('ai') || /自动生成|AI/i.test(lanDoc),
        isMusic: /音乐|music/i.test(lanDoc),
      });
    }
    return tracks;
  }

  function readActiveTrackHint() {
    const active = document.querySelector('.bpx-player-ctrl-subtitle-language-item.bpx-state-active');
    if (!active) return null;
    const lan = String(active.getAttribute('data-lan') || '').trim();
    const textNode = active.querySelector('.bpx-player-ctrl-subtitle-language-item-text') || active;
    const label = String(textNode.textContent || '').trim();
    if (!lan && (!label || label === '关闭' || /^off$/i.test(label))) return null;
    return { lan, label };
  }

  function pickTrack(tracks, preferred) {
    const usable = tracks.filter((track) => !track.isMusic && track.url);
    if (!usable.length) return undefined;
    if (preferred) {
      const matched =
        (preferred.id && usable.find((track) => track.id === preferred.id)) ||
        (preferred.lan && usable.find((track) => track.lan === preferred.lan)) ||
        (preferred.label &&
          usable.find(
            (track) =>
              track.lanDoc === preferred.label ||
              track.lanDoc.includes(preferred.label) ||
              preferred.label.includes(track.lanDoc),
          ));
      if (matched) return matched;
    }
    return (
      usable.find((track) => track.lan.toLowerCase().includes('zh') && !track.isAI) ||
      usable.find((track) => track.lan.toLowerCase().includes('zh')) ||
      usable.find((track) => !track.isAI) ||
      usable[0]
    );
  }

  function normalizeCues(input) {
    const body = Array.isArray(input) ? input : input && input.body;
    if (!Array.isArray(body)) throw new Error('字幕正文格式异常');
    if (!body.length) throw new Error('字幕正文为空');
    return body.map((item, index) => {
      const from = Number(item && item.from);
      const to = Number(item && item.to);
      const content = item && item.content;
      if (typeof content !== 'string') throw new Error(`第 ${index + 1} 条缺少正文`);
      if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to < from) {
        throw new Error(`第 ${index + 1} 条时间戳非法`);
      }
      return { from, to, content };
    });
  }

  function readIds() {
    const state = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.videoData;
    if (!state) return null;

    const fromUrl = (location.pathname.match(/\/video\/(BV[0-9A-Za-z]{10})/) || [])[1];
    const bvid = state.bvid || state.bv_id || fromUrl || '';
    const params = new URLSearchParams(location.search);
    const wanted = /^[1-9]\d*$/.test(params.get('p') || '') ? Number(params.get('p')) : 1;

    const pages = Array.isArray(state.pages) ? state.pages : [];
    const page = pages.find((item) => Number(item.page) === wanted);
    const cid = Number((page && page.cid) || state.cid || 0);

    return {
      bvid: String(bvid),
      aid: String(state.aid || ''),
      cid,
      title: String(state.title || document.title || bvid),
      part: wanted,
      totalPages: pages.length,
    };
  }

  async function detectTracks(ids) {
    const out = { raw: [], source: '', needLogin: false, reachable: false, failures: [] };
    const lists = (obj) => [obj && obj.subtitle && obj.subtitle.subtitles, obj && obj.subtitle && obj.subtitle.list, obj && obj.subtitles];
    const pick = (arrays) => arrays.find((a) => Array.isArray(a) && a.some((s) => s && (s.subtitle_url || s.url))) || [];
    const cid = String(ids.cid);

    try {
      const state = window.__INITIAL_STATE__ && window.__INITIAL_STATE__.videoData;
      if (state && String(state.cid) === cid) {
        const found = pick(lists(state));
        if (found.length) return { ...out, raw: found, source: 'initial-state', reachable: true };
      }
    } catch (error) {
      out.failures.push('initial-state: ' + error.message);
    }

    try {
      const play = window.__playinfo__ && window.__playinfo__.data;
      if (play && String(play.cid) === cid) {
        const found = pick(lists(play));
        if (found.length) return { ...out, raw: found, source: 'playinfo', reachable: true };
      }
    } catch (error) {
      out.failures.push('playinfo: ' + error.message);
    }

    const replay = [];
    try {
      const entries = performance.getEntriesByType('resource');
      for (let i = entries.length - 1; i >= 0 && replay.length < 3; i--) {
        const href = entries[i].name;
        if (!href.includes('/x/player/') || !/\/x\/player\/(?:wbi\/)?v2\?/.test(href)) continue;
        const params = new URL(href).searchParams;
        if (params.get('cid') !== cid) continue;
        const gotBvid = params.get('bvid');
        if (gotBvid ? gotBvid !== ids.bvid : !(ids.aid && params.get('aid') === ids.aid)) continue;
        if (!replay.includes(href)) replay.push(href);
      }
    } catch (error) {
      out.failures.push('resource: ' + error.message);
    }

    const query = `bvid=${encodeURIComponent(ids.bvid)}&cid=${encodeURIComponent(cid)}` + (ids.aid ? `&aid=${encodeURIComponent(ids.aid)}` : '');
    const urls = replay.concat([
      'https://api.bilibili.com/x/player/v2?' + query,
      'https://api.bilibili.com/x/player/wbi/v2?' + query,
    ]);

    for (const href of urls) {
      const label = href.includes('/wbi/') ? 'wbi/v2' : replay.includes(href) ? 'replay' : 'v2';
      try {
        const response = await fetch(href, { credentials: 'include', headers: { accept: 'application/json' } });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const json = await response.json();
        if (json.code === -101) {
          out.needLogin = true;
          throw new Error('未登录（-101）');
        }
        if (json.code !== 0) throw new Error(`code ${json.code} ${json.message || ''}`);
        const data = json.data || json.result;
        if (!data) throw new Error('响应无 data');
        if (data.bvid && data.bvid !== ids.bvid) throw new Error('响应 bvid 不一致');
        if (data.cid != null && String(data.cid) !== cid) throw new Error('响应 cid 不一致');
        if (data.aid != null && ids.aid && String(data.aid) !== ids.aid) throw new Error('响应 aid 不一致');
        out.reachable = true;
        if (data.need_login_subtitle) out.needLogin = true;
        const found = pick(lists(data));
        if (found.length) return { ...out, raw: found, source: label };
      } catch (error) {
        out.failures.push(`${label}: ${error.message}`);
      }
    }

    return out;
  }

  async function fetchBody(url) {
    const response = await fetch(url, { credentials: 'omit', headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return normalizeCues(await response.json());
  }

  function saveFile(filename, text, mime) {
    const blob = new Blob([text], { type: `${mime};charset=utf-8` });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  }

  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {}
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) throw new Error('浏览器禁止写入剪贴板');
  }

  const ROOT_SELECTOR = '.bpx-player-ctrl-subtitle';
  const MENU_SELECTOR = '.bpx-player-ctrl-subtitle-menu';

  const ENTRY_ATTR = 'data-bse-entry';
  const DRAWER_ATTR = 'data-bse-drawer';
  const OPEN_CLASS = 'bse-open';
  const STYLE_ID = 'bse-style';
  const PREF_KEY = 'bse_prefs_v1';

  const FORMATS = [
    { id: 'txt', label: 'TXT 文本', mime: 'text/plain', ext: 'txt' },
    { id: 'srt', label: 'SRT 字幕', mime: 'application/x-subrip', ext: 'srt' },
    { id: 'json', label: 'JSON 数据', mime: 'application/json', ext: 'json' },
  ];

  function loadPrefs() {
    try {
      const parsed = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      return {
        format: FORMATS.some((f) => f.id === parsed.format) ? parsed.format : 'txt',
        withTime: Boolean(parsed.withTime),
        withBom: parsed.withBom !== false,
      };
    } catch {
      return { format: 'txt', withTime: false, withBom: true };
    }
  }

  const prefs = loadPrefs();
  let selectedTrackId = 'auto';
  let cachedTracks = [];
  let cachedCid = 0;

  function savePrefs() {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
    } catch {}
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      ${MENU_SELECTOR} {
        flex-direction: column !important;
        align-items: stretch !important;
        transition: width 0.25s, height 0.25s !important;
      }
      ${MENU_SELECTOR} > .bui-area {
        height: auto !important;
        transition: transform 0.25s, opacity 0.2s !important;
      }
      ${MENU_SELECTOR}:has(.bui-panel-item-active .bpx-player-ctrl-subtitle-menu-right) > [${ENTRY_ATTR}] {
        display: none !important;
      }
      ${MENU_SELECTOR}.${OPEN_CLASS} > .bui-area,
      ${MENU_SELECTOR}.${OPEN_CLASS} > [${ENTRY_ATTR}] {
        transform: translateX(-60px);
        opacity: 0;
        pointer-events: none !important;
      }
      ${MENU_SELECTOR}.${OPEN_CLASS} > [${DRAWER_ATTR}] {
        visibility: visible;
        opacity: 1;
        transform: translateX(0);
        pointer-events: auto;
      }
      .bse-entry {
        box-sizing: border-box;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        width: 100%;
        height: 40px;
        padding: 0 20px;
        color: #fff;
        fill: #fff;
        font-size: inherit;
        line-height: normal;
        cursor: pointer;
        user-select: none;
        transition: color 0.3s, fill 0.3s, transform 0.25s, opacity 0.2s;
      }
      .bse-entry:hover {
        color: var(--bpx-primary-color, #00a1d6);
        fill: var(--bpx-primary-color, #00a1d6);
      }
      .bse-entry-text {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .bse-entry-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 16px;
        height: 16px;
        flex-shrink: 0;
      }
      .bse-entry-icon svg {
        width: 16px;
        height: 16px;
        fill: currentColor;
      }
      .bse-drawer {
        position: absolute;
        top: 0;
        left: 0;
        box-sizing: border-box;
        width: 266px;
        padding: 12px 20px 12px;
        color: #fff;
        font-size: var(--bpx-ui-font-size, 12px);
        line-height: normal;
        text-align: left;
        user-select: none;
        visibility: hidden;
        opacity: 0;
        transform: translateX(60px);
        pointer-events: none;
        transition: transform 0.25s, opacity 0.2s;
      }
      .bse-drawer * {
        box-sizing: border-box;
      }
      .bse-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 20px;
      }
      .bse-field {
        flex: 1 1 0;
        min-width: 0;
      }
      .bse-label {
        height: 16px;
        line-height: 16px;
        margin-bottom: 5px;
        color: #fff;
        font-size: var(--bpx-ui-font-size, 12px);
      }
      .bse-select {
        position: relative;
        width: 100%;
        height: 22px;
        border: 1px solid hsla(0, 0%, 100%, 0.2);
        border-radius: 2px;
        font-size: var(--bpx-ui-font-size, 12px);
        cursor: pointer;
      }
      .bse-select-head {
        position: relative;
        height: 20px;
        line-height: 20px;
        padding: 0 22px 0 7px;
        color: #fff;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        transition: background 0.15s;
      }
      .bse-select-head:hover,
      .bse-select.bse-select-open .bse-select-head {
        background: #212121;
      }
      .bse-select-arrow {
        position: absolute;
        top: 50%;
        right: 7px;
        width: 0;
        height: 0;
        margin-top: -2px;
        border-left: 4px solid transparent;
        border-right: 4px solid transparent;
        border-top: 4px solid hsla(0, 0%, 100%, 0.65);
        transition: transform 0.15s;
      }
      .bse-select.bse-select-open .bse-select-arrow {
        transform: rotate(180deg);
      }
      .bse-select-list {
        display: none;
        position: absolute;
        top: 20px;
        left: -1px;
        right: -1px;
        z-index: 30;
        max-height: 96px;
        overflow-y: auto;
        background: #212121;
        border: 1px solid hsla(0, 0%, 100%, 0.2);
        border-radius: 0 0 2px 2px;
      }
      .bse-select.bse-select-open .bse-select-list {
        display: block;
      }
      .bse-select-opt {
        height: 24px;
        line-height: 24px;
        padding: 0 7px;
        color: #fff;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        transition: background 0.15s, color 0.15s;
      }
      .bse-select-opt:hover {
        background: hsla(0, 0%, 100%, 0.1);
      }
      .bse-select-opt.bse-active {
        color: var(--bpx-primary-color, #00a1d6);
      }
      .bse-section {
        margin-top: 12px;
      }
      .bse-checks {
        display: flex;
        align-items: center;
        gap: 14px;
        height: 16px;
        margin-top: 8px;
      }
      .bse-check {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: #fff;
        font-size: var(--bpx-ui-font-size, 12px);
        cursor: pointer;
      }
      .bse-check.bse-disabled {
        opacity: 0.4;
        pointer-events: none;
      }
      .bse-check-box {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 14px;
        height: 14px;
        border: 1px solid hsla(0, 0%, 100%, 0.6);
        border-radius: 2px;
        background: transparent;
        transition: background 0.15s, border-color 0.15s;
      }
      .bse-check[data-checked="1"] .bse-check-box {
        border-color: #00aeec;
        background: #00aeec;
      }
      .bse-check-box svg {
        width: 10px;
        height: 10px;
        opacity: 0;
        transition: opacity 0.15s;
      }
      .bse-check[data-checked="1"] .bse-check-box svg {
        opacity: 1;
      }
      .bse-sep {
        border-bottom: 1px solid rgba(229, 233, 239, 0.1);
        margin-top: 12px;
      }
      .bse-actions {
        display: flex;
        align-items: center;
        gap: 10px;
        margin-top: 10px;
      }
      .bse-action-btn {
        flex: 1 1 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 24px;
        padding: 0 8px;
        border: 1px solid hsla(0, 0%, 100%, 0.2);
        border-radius: 2px;
        background: none;
        color: #fff;
        font-size: var(--bpx-ui-font-size, 12px);
        cursor: pointer;
        transition: border-color 0.2s, color 0.2s, background 0.2s;
      }
      .bse-action-btn:hover {
        border-color: var(--bpx-primary-color, #00a1d6);
        color: var(--bpx-primary-color, #00a1d6);
        background: rgba(0, 161, 214, 0.08);
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function findParts() {
    const root = document.querySelector(ROOT_SELECTOR);
    if (!root) return null;
    const menu = root.querySelector(MENU_SELECTOR);
    if (!menu) return null;
    return { root, menu };
  }

  function closeAllSelects(drawer) {
    drawer.querySelectorAll('.bse-select-open').forEach((el) => el.classList.remove('bse-select-open'));
  }

  function setDrawerOpen(menu, open) {
    const drawer = menu.querySelector(`[${DRAWER_ATTR}]`);
    if (!drawer) return;

    if (open) {
      if (menu.classList.contains(OPEN_CLASS)) return;
      const startW = menu.offsetWidth;
      const startH = menu.offsetHeight;
      const endW = drawer.offsetWidth || 266;
      const endH = drawer.offsetHeight || 166;
      if (startW && startH) {
        menu.style.width = `${startW}px`;
        menu.style.height = `${startH}px`;
        void menu.offsetWidth;
      }
      menu.classList.add(OPEN_CLASS);
      menu.style.width = `${endW}px`;
      menu.style.height = `${endH}px`;
      void refreshTracksUi(drawer);
    } else {
      closeAllSelects(drawer);
      menu.classList.remove(OPEN_CLASS);
      menu.style.width = '';
      menu.style.height = '';
    }
  }

  function createSelect(drawer, items, currentValue, onChange) {
    const wrap = document.createElement('div');
    wrap.className = 'bse-select';

    const head = document.createElement('div');
    head.className = 'bse-select-head';

    const valueEl = document.createElement('span');
    const arrow = document.createElement('span');
    arrow.className = 'bse-select-arrow';
    head.append(valueEl, arrow);

    const list = document.createElement('div');
    list.className = 'bse-select-list';

    function renderOptions(nextItems, nextValue) {
      list.textContent = '';
      const activeItem = nextItems.find((item) => item.value === nextValue) || nextItems[0];
      valueEl.textContent = activeItem ? activeItem.label : '';
      for (const item of nextItems) {
        const opt = document.createElement('div');
        opt.className = 'bse-select-opt' + (activeItem && item.value === activeItem.value ? ' bse-active' : '');
        opt.textContent = item.label;
        opt.addEventListener(
          'click',
          (event) => {
            event.preventDefault();
            event.stopPropagation();
            wrap.classList.remove('bse-select-open');
            onChange(item.value);
            renderOptions(nextItems, item.value);
          },
          true,
        );
        list.appendChild(opt);
      }
    }

    head.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        const willOpen = !wrap.classList.contains('bse-select-open');
        closeAllSelects(drawer);
        if (willOpen) wrap.classList.add('bse-select-open');
      },
      true,
    );

    renderOptions(items, currentValue);
    wrap.append(head, list);
    wrap._renderOptions = renderOptions;
    return wrap;
  }

  function createCheckbox(labelText, initialChecked, onToggle) {
    const el = document.createElement('div');
    el.className = 'bse-check';
    el.setAttribute('role', 'checkbox');
    el.dataset.checked = initialChecked ? '1' : '0';

    const box = document.createElement('span');
    box.className = 'bse-check-box';
    box.innerHTML =
      '<svg viewBox="0 0 12 12" fill="none" aria-hidden="true">' +
      '<path d="M2.2 6.2L4.8 8.8L9.8 3.2" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</svg>';

    const text = document.createElement('span');
    text.textContent = labelText;

    el.append(box, text);
    el.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        const next = el.dataset.checked !== '1';
        el.dataset.checked = next ? '1' : '0';
        onToggle(next);
      },
      true,
    );
    return el;
  }

  async function refreshTracksUi(drawer) {
    const trackSelect = drawer._trackSelect;
    if (!trackSelect) return;
    const ids = readIds();
    if (!ids || !ids.cid) return;

    if (cachedCid !== ids.cid) {
      cachedCid = ids.cid;
      cachedTracks = [];
      selectedTrackId = 'auto';
      trackSelect._renderOptions([{ value: 'auto', label: '自动选择' }], 'auto');
    }

    try {
      const detection = await detectTracks(ids);
      const tracks = toTracks(detection.raw).filter((t) => !t.isMusic);
      if (cachedCid !== ids.cid) return;
      cachedTracks = tracks;
      const options = [{ value: 'auto', label: '自动选择' }].concat(
        tracks.map((track) => ({ value: track.id, label: track.lanDoc })),
      );
      if (!options.some((opt) => opt.value === selectedTrackId)) selectedTrackId = 'auto';
      trackSelect._renderOptions(options, selectedTrackId);
    } catch {}
  }

  function ensureEntry(parts) {
    if (parts.menu.querySelector(`[${ENTRY_ATTR}]`)) return;

    const entry = document.createElement('div');
    entry.className = 'bse-entry';
    entry.setAttribute(ENTRY_ATTR, '1');
    entry.setAttribute('role', 'button');

    const text = document.createElement('span');
    text.className = 'bse-entry-text';
    text.textContent = '下载字幕';

    const icon = document.createElement('span');
    icon.className = 'bse-entry-icon';
    icon.innerHTML =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" aria-hidden="true">' +
      '<path d="m9.188 7.999-3.359 3.359a.75.75 0 1 0 1.061 1.061l3.889-3.889a.75.75 0 0 0 0-1.061L6.89 3.58a.75.75 0 1 0-1.061 1.061l3.359 3.358z"></path>' +
      '</svg>';

    entry.append(text, icon);
    entry.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        setDrawerOpen(parts.menu, true);
      },
      true,
    );

    parts.menu.appendChild(entry);
  }

  function ensureDrawer(parts) {
    if (parts.menu.querySelector(`[${DRAWER_ATTR}]`)) return;

    const drawer = document.createElement('div');
    drawer.className = 'bse-drawer';
    drawer.setAttribute(DRAWER_ATTR, '1');
    drawer.addEventListener('click', () => closeAllSelects(drawer));

    const row = document.createElement('div');
    row.className = 'bse-row';

    const formatField = document.createElement('div');
    formatField.className = 'bse-field';
    const formatLabel = document.createElement('div');
    formatLabel.className = 'bse-label';
    formatLabel.textContent = '导出格式';

    let timeCheck;
    const formatSelect = createSelect(
      drawer,
      FORMATS.map((f) => ({ value: f.id, label: f.label })),
      prefs.format,
      (val) => {
        prefs.format = val;
        savePrefs();
        if (timeCheck) timeCheck.classList.toggle('bse-disabled', val !== 'txt');
      },
    );
    formatField.append(formatLabel, formatSelect);

    const trackField = document.createElement('div');
    trackField.className = 'bse-field';
    const trackLabel = document.createElement('div');
    trackLabel.className = 'bse-label';
    trackLabel.textContent = '字幕语言';
    const trackSelect = createSelect(drawer, [{ value: 'auto', label: '自动选择' }], selectedTrackId, (val) => {
      selectedTrackId = val;
    });
    drawer._trackSelect = trackSelect;
    trackField.append(trackLabel, trackSelect);

    row.append(formatField, trackField);

    const optSection = document.createElement('div');
    optSection.className = 'bse-section';
    const optLabel = document.createElement('div');
    optLabel.className = 'bse-label';
    optLabel.textContent = '其它选项';

    const checks = document.createElement('div');
    checks.className = 'bse-checks';

    timeCheck = createCheckbox('包含时间轴', prefs.withTime, (checked) => {
      prefs.withTime = checked;
      savePrefs();
    });
    timeCheck.classList.toggle('bse-disabled', prefs.format !== 'txt');

    const bomCheck = createCheckbox('UTF-8 BOM', prefs.withBom, (checked) => {
      prefs.withBom = checked;
      savePrefs();
    });

    checks.append(timeCheck, bomCheck);
    optSection.append(optLabel, checks);

    const sep = document.createElement('div');
    sep.className = 'bse-sep';

    const actions = document.createElement('div');
    actions.className = 'bse-actions';

    const downloadBtn = document.createElement('button');
    downloadBtn.type = 'button';
    downloadBtn.className = 'bse-action-btn';
    downloadBtn.textContent = '下载文件';
    downloadBtn.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        void runAction('download', downloadBtn);
      },
      true,
    );

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'bse-action-btn';
    copyBtn.textContent = '直接复制';
    copyBtn.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        void runAction('copy', copyBtn);
      },
      true,
    );

    actions.append(downloadBtn, copyBtn);
    drawer.append(row, optSection, sep, actions);
    parts.menu.appendChild(drawer);

    if (!parts.root.dataset.bseHoverBound) {
      parts.root.dataset.bseHoverBound = '1';
      parts.root.addEventListener('mouseleave', () => setDrawerOpen(parts.menu, false));
    }
  }

  function inject() {
    const parts = findParts();
    if (!parts) return false;
    ensureStyle();
    ensureEntry(parts);
    ensureDrawer(parts);
    return true;
  }

  function dump() {
    const parts = findParts();
    if (!parts) return { found: false };
    return {
      found: true,
      hasEntry: Boolean(parts.menu.querySelector(`[${ENTRY_ATTR}]`)),
      hasDrawer: Boolean(parts.menu.querySelector(`[${DRAWER_ATTR}]`)),
      isOpen: parts.menu.classList.contains(OPEN_CLASS),
      prefs: { ...prefs },
      selectedTrackId,
    };
  }

  let toastTimer = 0;

  function toast(message, isError) {
    let node = document.getElementById('bse-toast');
    if (!node) {
      node = document.createElement('div');
      node.id = 'bse-toast';
      node.style.cssText = [
        'position:fixed',
        'left:50%',
        'bottom:96px',
        'transform:translateX(-50%)',
        'z-index:2147483000',
        'max-width:60vw',
        'padding:8px 14px',
        'border-radius:2px',
        'border:1px solid hsla(0,0%,100%,.2)',
        'background:hsla(0,0%,8%,.92)',
        'color:#fff',
        'font-size:12px',
        'line-height:1.5',
        'box-shadow:0 4px 16px rgba(0,0,0,.45)',
        'pointer-events:none',
        'transition:opacity .2s ease',
        'font-family:-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif',
      ].join(';');
      document.body.appendChild(node);
    }
    node.textContent = message;
    node.style.color = isError ? '#ff8a80' : '#fff';
    node.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      node.style.opacity = '0';
    }, 2400);
  }

  function resolveFormatSpec(overrideFormat) {
    const id = overrideFormat || prefs.format;
    const base = FORMATS.find((item) => item.id === id) || FORMATS[0];
    const renderKey = base.id === 'txt' ? (prefs.withTime ? 'txt' : 'plain') : base.id;
    return { ...base, renderKey };
  }

  let exporting = false;

  async function runAction(mode, triggerBtn, overrideFormat) {
    if (exporting) return;
    exporting = true;
    try {
      toast('正在读取字幕…', false);

      const ids = readIds();
      if (!ids || !ids.cid) throw new Error('读不到当前视频信息，等播放器加载完再试');

      let tracks = cachedCid === ids.cid && cachedTracks.length ? cachedTracks : [];
      let detection = { needLogin: false, reachable: false, failures: [] };
      if (!tracks.length) {
        detection = await detectTracks(ids);
        tracks = toTracks(detection.raw);
      }

      if (!tracks.length) {
        throw new Error(
          detection.needLogin
            ? '这个视频的字幕需要登录'
            : detection.reachable
              ? '该视频没有提供 CC / AI 字幕'
              : `字幕接口没返回数据：${detection.failures[0] || '未知原因'}`,
        );
      }

      const preferred = selectedTrackId !== 'auto' ? { id: selectedTrackId } : readActiveTrackHint();
      const track = pickTrack(tracks, preferred);
      if (!track) throw new Error('没有可导出的文字字幕轨（只剩音乐轨）');

      const cues = await fetchBody(track.url);
      const spec = resolveFormatSpec(overrideFormat);
      const text = renderCues(cues, spec.renderKey);

      if (mode === 'copy') {
        await copyText(text);
        toast(`已复制 ${cues.length} 条字幕（${spec.ext.toUpperCase()}）`, false);
        if (triggerBtn) {
          const prev = triggerBtn.textContent;
          triggerBtn.textContent = '已复制';
          setTimeout(() => {
            triggerBtn.textContent = prev;
          }, 1200);
        }
        return;
      }

      const payload = spec.id === 'json' || !prefs.withBom ? text : '\uFEFF' + text;
      const names = [
        safeFilename(ids.title, 120),
        ids.totalPages > 1 ? `P${ids.part}` : '',
        safeFilename(track.lan || track.lanDoc, 32),
      ].filter(Boolean);
      const filename = `${names.join(' - ')}.${spec.ext}`;

      saveFile(filename, payload, spec.mime);
      toast(`已导出 ${filename}（${cues.length} 条）`, false);
    } catch (error) {
      toast(`${mode === 'copy' ? '复制' : '导出'}失败：${error.message}`, true);
    } finally {
      exporting = false;
    }
  }

  let pending = 0;

  function scheduleInject() {
    if (pending) return;
    pending = setTimeout(() => {
      pending = 0;
      try {
        inject();
      } catch {}
    }, 40);
  }

  const observer = new MutationObserver((records) => {
    if (document.querySelector(`[${ENTRY_ATTR}]`)) return;
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (
          node.classList &&
          (node.classList.contains('bpx-player-ctrl-subtitle') || node.classList.contains('bpx-player-ctrl-subtitle-menu'))
        ) {
          return scheduleInject();
        }
        if (node.querySelector && node.querySelector(MENU_SELECTOR)) {
          return scheduleInject();
        }
      }
    }
  });

  try {
    observer.observe(document.documentElement, { childList: true, subtree: true });
  } catch {}

  setInterval(() => {
    try {
      inject();
    } catch {}
  }, 1500);

  window.__bse = Object.freeze({
    version: '1.1.0',
    formatTimestamp,
    formatClock,
    renderCues,
    safeFilename,
    isAllowedSubtitleUrl,
    toTracks,
    pickTrack,
    normalizeCues,
    injectMenu: () => inject(),
    openDrawer: (open = true) => {
      const parts = findParts();
      if (!parts) return false;
      setDrawerOpen(parts.menu, open);
      return true;
    },
    dump,
    exportNow: (format) => runAction('download', null, format),
    copyNow: (format) => runAction('copy', null, format),
  });
})();
