// ==UserScript==
// @name         B站字幕提取器（BSE）
// @namespace    https://github.com/AXARINE/bse
// @version      1.0.0
// @description  在B站普通视频播放器字幕菜单里增加「下载字幕 >」，支持将当前视频已有的 CC / AI 字幕导出为 TXT / SRT / JSON。复用页面登录态，不上传任何内容。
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

  const ROOT_SELECTOR = '.bpx-player-ctrl-subtitle';
  const MENU_SELECTOR = '.bpx-player-ctrl-subtitle-menu';

  const ENTRY_ATTR = 'data-bse-entry';
  const DRAWER_ATTR = 'data-bse-drawer';
  const OPEN_CLASS = 'bse-open';
  const STYLE_ID = 'bse-style';

  const FORMATS = [
    { id: 'txt', label: '纯文本', tag: 'TXT', format: 'plain', mime: 'text/plain', ext: 'txt' },
    { id: 'txt-time', label: '时间轴', tag: 'TXT', format: 'txt', mime: 'text/plain', ext: 'txt' },
    { id: 'srt', label: '标准字幕', tag: 'SRT', format: 'srt', mime: 'application/x-subrip', ext: 'srt' },
    { id: 'json', label: '原始数据', tag: 'JSON', format: 'json', mime: 'application/json', ext: 'json' },
  ];

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      ${MENU_SELECTOR} {
        flex-direction: column !important;
        align-items: stretch !important;
        height: auto !important;
      }
      ${MENU_SELECTOR} > .bui-area {
        height: auto !important;
      }
      ${MENU_SELECTOR}:has(.bui-panel-item-active .bpx-player-ctrl-subtitle-menu-right) > [${ENTRY_ATTR}] {
        display: none !important;
      }
      ${MENU_SELECTOR}.${OPEN_CLASS} > .bui-area,
      ${MENU_SELECTOR}.${OPEN_CLASS} > [${ENTRY_ATTR}] {
        display: none !important;
      }
      ${MENU_SELECTOR}.${OPEN_CLASS} > [${DRAWER_ATTR}] {
        display: block !important;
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
        transition: color 0.3s, fill 0.3s;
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
        display: none;
        box-sizing: border-box;
        width: 266px;
        padding: 12px 20px 10px;
        color: #fff;
        font-size: var(--bpx-ui-font-size, 12px);
        line-height: normal;
        text-align: left;
        user-select: none;
      }
      .bse-drawer * {
        box-sizing: border-box;
      }
      .bse-drawer-title {
        height: 16px;
        line-height: 16px;
        margin-bottom: 8px;
        color: #fff;
        font-size: var(--bpx-ui-font-size, 12px);
      }
      .bse-drawer-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px 20px;
      }
      .bse-btn {
        display: flex;
        align-items: center;
        justify-content: space-between;
        width: 100%;
        height: 26px;
        padding: 0 8px;
        border: 1px solid hsla(0, 0%, 100%, 0.2);
        border-radius: 2px;
        background: none;
        color: #fff;
        font-size: var(--bpx-ui-font-size, 12px);
        line-height: 24px;
        cursor: pointer;
        transition: border-color 0.2s, color 0.2s, background 0.2s;
      }
      .bse-btn:hover {
        border-color: var(--bpx-primary-color, #00a1d6);
        background: #212121;
        color: var(--bpx-primary-color, #00a1d6);
      }
      .bse-btn-tag {
        opacity: 0.55;
        font-size: 11px;
        transition: opacity 0.2s;
      }
      .bse-btn:hover .bse-btn-tag {
        opacity: 1;
      }
      .bse-drawer-sep {
        border-bottom: 1px solid rgba(229, 233, 239, 0.1);
        margin: 12px 0 0;
      }
      .bse-back-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 116px;
        height: 22px;
        margin: 10px 0 0;
        padding: 3px 10px;
        border: 1px solid hsla(0, 0%, 100%, 0.2);
        border-radius: 2px;
        background: none;
        color: #fff;
        font-size: var(--bpx-ui-font-size, 12px);
        cursor: pointer;
        transition: border-color 0.2s, color 0.2s;
      }
      .bse-back-btn:hover {
        border-color: var(--bpx-primary-color, #00a1d6);
        color: var(--bpx-primary-color, #00a1d6);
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

  function setDrawerOpen(menu, open) {
    menu.classList.toggle(OPEN_CLASS, Boolean(open));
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

    const title = document.createElement('div');
    title.className = 'bse-drawer-title';
    title.textContent = '导出格式';

    const grid = document.createElement('div');
    grid.className = 'bse-drawer-grid';

    for (const spec of FORMATS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bse-btn';

      const name = document.createElement('span');
      name.textContent = spec.label;

      const tag = document.createElement('span');
      tag.className = 'bse-btn-tag';
      tag.textContent = spec.tag;

      btn.append(name, tag);
      btn.addEventListener(
        'click',
        (event) => {
          event.preventDefault();
          event.stopPropagation();
          void runExport(spec);
        },
        true,
      );
      grid.appendChild(btn);
    }

    const sep = document.createElement('div');
    sep.className = 'bse-drawer-sep';

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'bse-back-btn';
    backBtn.textContent = '返回字幕';
    backBtn.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        setDrawerOpen(parts.menu, false);
      },
      true,
    );

    drawer.append(title, grid, sep, backBtn);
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

  let exporting = false;

  async function runExport(spec) {
    if (exporting) return;
    exporting = true;
    try {
      toast('正在读取字幕…', false);

      const ids = readIds();
      if (!ids || !ids.cid) throw new Error('读不到当前视频信息，等播放器加载完再试');

      const detection = await detectTracks(ids);
      const tracks = toTracks(detection.raw);
      if (!tracks.length) {
        throw new Error(
          detection.needLogin
            ? '这个视频的字幕需要登录'
            : detection.reachable
              ? '该视频没有提供 CC / AI 字幕'
              : `字幕接口没返回数据：${detection.failures[0] || '未知原因'}`,
        );
      }

      const track = pickTrack(tracks, readActiveTrackHint());
      if (!track) throw new Error('没有可导出的文字字幕轨（只剩音乐轨）');

      const cues = await fetchBody(track.url);
      const text = renderCues(cues, spec.format);
      const payload = spec.format === 'json' ? text : '\uFEFF' + text;
      const names = [
        safeFilename(ids.title, 120),
        ids.totalPages > 1 ? `P${ids.part}` : '',
        safeFilename(track.lan || track.lanDoc, 32),
      ].filter(Boolean);
      const filename = `${names.join(' - ')}.${spec.ext}`;

      saveFile(filename, payload, spec.mime);
      toast(`已导出 ${filename}（${cues.length} 条）`, false);
    } catch (error) {
      toast(`导出失败：${error.message}`, true);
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
    version: '1.0.0',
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
    exportNow: (format) => runExport(FORMATS.find((spec) => spec.id === format) || FORMATS[0]),
  });
})();
