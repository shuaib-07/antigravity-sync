(function(){
(function () {
  var POLL_MS = 1800;
  var state = {
    hosts: [],
    activeFrameUrl: '',
    activeFrameLabel: '',
    lastSidebarKey: '',
    lastSettingsKey: '',
    debugLogs: [],
    logsOpen: false
  };

  function addDebugLog(level, msg) {
    var ts = new Date().toISOString().slice(11, 23);
    state.debugLogs.push('[' + ts + '] ' + level + ': ' + msg);
    if (state.debugLogs.length > 250) state.debugLogs.shift();
    var pre = document.getElementById('agy-debug-pre');
    if (pre && state.logsOpen) {
      pre.textContent = state.debugLogs.join('\n');
      pre.scrollTop = pre.scrollHeight;
    }
  }

  window.addEventListener('message', function (ev) {
    var d = ev && ev.data;
    if (d && d.__agyDebugLog) {
      addDebugLog(d.level || 'LOG', d.msg || '');
    }
  });

  function bridge() {
    return window.Android || window.AndroidBridge || null;
  }

  function token() {
    return window.__AG_NATIVE_BRIDGE_TOKEN__ || '';
  }

  function readSyncState() {
    var b = bridge();
    if (!b || typeof b.getRemoteSyncState !== 'function') return { hosts: [] };
    try {
      return JSON.parse(b.getRemoteSyncState(token()) || '{"hosts":[]}');
    } catch (_) {
      return { hosts: [] };
    }
  }

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function formatIde(ide) {
    if (ide === 'vscode') return 'VS Code';
    if (ide === 'android-studio') return 'Android Studio';
    if (ide === 'cli') return 'CLI';
    return 'Desktop';
  }

  function currentTheme() {
    return document.documentElement.classList.contains('light') ? 'light' : 'dark';
  }

  function ensureStyles() {
    if (document.getElementById('agy-remote-sync-css')) return;
    var style = document.createElement('style');
    style.id = 'agy-remote-sync-css';
    style.textContent =
      ':root{--agy-bg:#09090b;--agy-surface:rgba(255,255,255,.06);--agy-surface-hover:rgba(255,255,255,.1);--agy-border:rgba(255,255,255,.1);--agy-fg:rgba(255,255,255,.92);--agy-muted:rgba(255,255,255,.5);--agy-btn-bg:#fafafa;--agy-btn-fg:#09090b}' +
      'html.light{--agy-bg:#ffffff;--agy-surface:rgba(0,0,0,.04);--agy-surface-hover:rgba(0,0,0,.08);--agy-border:rgba(0,0,0,.1);--agy-fg:#09090b;--agy-muted:#71717a;--agy-btn-bg:#18181b;--agy-btn-fg:#ffffff}' +
      '#agy-remote-sidebar-section,#agy-remote-settings-section,#agy-remote-frame-wrap{font-family:"Google Sans",system-ui,-apple-system,sans-serif}' +
      '#agy-remote-sidebar-section{margin:12px 0 8px;padding-top:10px;border-top:1px solid var(--agy-border);color:var(--agy-fg);font-size:13px}' +
      '.agy-rs-hdr{display:flex;align-items:center;justify-content:space-between;padding:4px 12px 6px;color:var(--agy-muted);font-size:12px;font-weight:500}' +
      '.agy-rs-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 12px;margin:2px 6px;border-radius:10px;cursor:pointer;color:var(--agy-fg);font-size:13px}' +
      '.agy-rs-row:hover{background:var(--agy-surface-hover)}' +
      '.agy-rs-row-left{display:flex;align-items:center;gap:8px;min-width:0}' +
      '.agy-rs-dot{width:7px;height:7px;border-radius:50%;background:#22c55e;flex-shrink:0;box-shadow:0 0 6px #22c55e}' +
      '.agy-rs-dot.off{background:#64748b;box-shadow:none}' +
      '#agy-remote-settings-section{margin-top:16px;padding-top:14px;border-top:1px solid var(--agy-border);color:var(--agy-fg);font-size:13px}' +
      '.agy-set-title{font-size:13px;font-weight:600;margin-bottom:8px;color:var(--agy-fg)}' +
      '.agy-rs-pair{padding:10px;display:flex;flex-direction:column;gap:8px;background:var(--agy-surface);border:1px solid var(--agy-border);border-radius:12px;margin-bottom:10px}' +
      '.agy-rs-input{width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid var(--agy-border);background:transparent;color:var(--agy-fg);font-family:inherit;font-size:13px;outline:none}' +
      '.agy-rs-btn{padding:7px 12px;border-radius:8px;border:none;background:var(--agy-btn-bg);color:var(--agy-btn-fg);font-family:inherit;font-weight:600;font-size:12px;cursor:pointer}' +
      '.agy-rs-btn.sec{background:var(--agy-surface);color:var(--agy-fg);border:1px solid var(--agy-border)}' +
      '.agy-rs-iconbtn{background:transparent;border:none;color:var(--agy-muted);cursor:pointer;padding:2px 7px;border-radius:6px;font-size:15px;line-height:1}' +
      '#agy-remote-frame-wrap{position:fixed;inset:0;z-index:99990;background:var(--agy-bg);display:none;flex-direction:column}' +
      '#agy-remote-frame-wrap.open{display:flex}' +
      '#agy-remote-frame-bar{display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-bottom:1px solid var(--agy-border);background:var(--agy-bg);color:var(--agy-fg);font-size:12px}' +
      '#agy-remote-iframe{flex:1;width:100%;border:none;background:var(--agy-bg)}';
    document.head.appendChild(style);
  }

  function hasComposer(el) {
    return !!(el && el.querySelector && el.querySelector('textarea, [contenteditable="true"]'));
  }

  function findProjectsScrollContainer() {
    var all = document.querySelectorAll('div, span, button');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.closest && el.closest('#agy-remote-sidebar-section, #agy-remote-settings-section, #agy-remote-frame-wrap')) continue;
      if (el.childNodes.length === 1 && el.textContent.trim() === 'Projects') {
        var cur = el.parentElement;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          if (hasComposer(cur)) break;
          var cs = window.getComputedStyle(cur);
          if (cs && (cs.overflowY === 'auto' || cs.overflowY === 'scroll')) {
            return cur;
          }
          cur = cur.parentElement;
        }
        var fallback = el.parentElement ? el.parentElement.parentElement : null;
        if (fallback && !hasComposer(fallback)) return fallback;
      }
    }
    return null;
  }

  function findNativeSettingsContainer() {
    var all = document.querySelectorAll('div, span, h2, h3');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.closest && el.closest('#agy-remote-sidebar-section, #agy-remote-settings-section, #agy-remote-frame-wrap')) continue;
      var txt = el.textContent.trim();
      if (el.childNodes.length === 1 && (txt === 'Desktop Mode' || txt === 'Appearance')) {
        var cur = el.parentElement;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          var cs = window.getComputedStyle(cur);
          if (cs && (cs.overflowY === 'auto' || cs.overflowY === 'scroll')) {
            return cur;
          }
          cur = cur.parentElement;
        }
      }
    }
    return null;
  }

  function formatAppFallback(ide) {
    if (ide === 'vscode') return 'Visual Studio Code';
    if (ide === 'android-studio') return 'Android Studio';
    if (ide === 'cli') return 'CLI';
    return 'Antigravity';
  }

  function formatHubLabel(hostname, hub) {
    var app = (hub && hub.appName) ? hub.appName : formatAppFallback(hub && hub.ide);
    return hostname + ' · Desktop - ' + app;
  }

  function openRemoteHubFrame(host, hubPort) {
    if (!host || !host.baseUrl || !host.token) return;
    var base = String(host.baseUrl).replace(/\/$/, '');
    var portSeg = hubPort ? ('/' + hubPort) : '';
    var url = base + '/ls-proxy' + portSeg + '/t/' + encodeURIComponent(host.token) + '/?hostTheme=' + currentTheme();
    state.activeFrameUrl = url;
    var matchedHub = findHub(host, hubPort);
    state.activeFrameLabel = matchedHub ? formatHubLabel(host.hostname, matchedHub) : host.hostname;
    addDebugLog('OPEN', state.activeFrameLabel + ' -> ' + url.replace(/\/t\/[^/]+/, '/t/***'));
    renderFrame();
  }

  function findHub(host, hubPort) {
    var hubs = host.hubs || [];
    for (var i = 0; i < hubs.length; i++) {
      if (hubs[i].httpPort === hubPort) return hubs[i];
    }
    return hubs[0] || null;
  }

  function renderFrame() {
    ensureStyles();
    var wrap = document.getElementById('agy-remote-frame-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'agy-remote-frame-wrap';
      wrap.innerHTML =
        '<div id="agy-remote-frame-bar">' +
        '<button type="button" class="agy-rs-btn sec" id="agy-frame-back">← Phone</button>' +
        '<span id="agy-frame-label" style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin:0 6px"></span>' +
        '<div style="display:flex;gap:6px;flex-shrink:0">' +
        '<button type="button" class="agy-rs-btn sec" id="agy-frame-logs">Logs</button>' +
        '<button type="button" class="agy-rs-btn sec" id="agy-frame-reload" title="Reload">↻</button>' +
        '</div>' +
        '</div>' +
        '<div id="agy-debug-drawer" style="display:none;flex-direction:column;max-height:42vh;background:#09090b;border-bottom:1px solid var(--agy-border);padding:8px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">' +
        '<span style="font-size:11px;color:var(--agy-muted)">Live Remote Debug Logs</span>' +
        '<div style="display:flex;gap:6px">' +
        '<button type="button" class="agy-rs-btn sec" id="agy-logs-copy">Copy</button>' +
        '<button type="button" class="agy-rs-btn sec" id="agy-logs-clear">Clear</button>' +
        '</div>' +
        '</div>' +
        '<pre id="agy-debug-pre" style="margin:0;overflow:auto;font-family:monospace;font-size:10px;line-height:1.35;color:#e4e4e7;white-space:pre-wrap;word-break:break-all"></pre>' +
        '</div>' +
        '<iframe id="agy-remote-iframe" allow="microphone; clipboard-read; clipboard-write"></iframe>';
      document.body.appendChild(wrap);

      document.getElementById('agy-frame-back').onclick = function () {
        state.activeFrameUrl = '';
        state.activeFrameLabel = '';
        wrap.className = '';
      };
      document.getElementById('agy-frame-logs').onclick = function () {
        state.logsOpen = !state.logsOpen;
        var dr = document.getElementById('agy-debug-drawer');
        var pre = document.getElementById('agy-debug-pre');
        if (dr) dr.style.display = state.logsOpen ? 'flex' : 'none';
        if (pre && state.logsOpen) {
          pre.textContent = state.debugLogs.join('\n') || '(no logs yet)';
          pre.scrollTop = pre.scrollHeight;
        }
      };
      document.getElementById('agy-logs-copy').onclick = function () {
        var txt = state.debugLogs.join('\n');
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt).catch(function () {});
        }
        this.textContent = 'Copied!';
        var btn = this;
        setTimeout(function () { btn.textContent = 'Copy'; }, 1200);
      };
      document.getElementById('agy-logs-clear').onclick = function () {
        state.debugLogs = [];
        var pre = document.getElementById('agy-debug-pre');
        if (pre) pre.textContent = '(cleared)';
      };
      document.getElementById('agy-frame-reload').onclick = function () {
        var f = document.getElementById('agy-remote-iframe');
        if (f && state.activeFrameUrl) {
          var clean = state.activeFrameUrl.replace(/([?&])_r=\d+/, '');
          var nextUrl = clean + (clean.indexOf('?') >= 0 ? '&' : '?') + '_r=' + Date.now();
          addDebugLog('RELOAD', nextUrl.replace(/\/t\/[^/]+/, '/t/***'));
          f.src = nextUrl;
        }
      };
    }

    if (!state.activeFrameUrl) {
      wrap.className = '';
      return;
    }
    wrap.className = 'open';
    document.getElementById('agy-frame-label').textContent = state.activeFrameLabel;
    var iframe = document.getElementById('agy-remote-iframe');
    if (iframe.getAttribute('data-url') !== state.activeFrameUrl) {
      iframe.setAttribute('data-url', state.activeFrameUrl);
      iframe.src = state.activeFrameUrl;
    }
  }

  function renderSettingsSection() {
    ensureStyles();
    var target = findNativeSettingsContainer();
    if (!target) return;

    var sec = document.getElementById('agy-remote-settings-section');
    if (!sec) {
      state.lastSettingsKey = '';
      sec = document.createElement('div');
      sec.id = 'agy-remote-settings-section';
      sec.innerHTML =
        '<div class="agy-set-title">Remote PCs</div>' +
        '<div class="agy-rs-pair">' +
        '<div style="display:flex;gap:6px">' +
        '<button type="button" class="agy-rs-btn" id="agy-tab-lan" style="flex:1">LAN Code</button>' +
        '<button type="button" class="agy-rs-btn sec" id="agy-tab-relay" style="flex:1">Google Relay</button>' +
        '</div>' +
        '<div id="agy-pane-lan" style="display:flex;flex-direction:column;gap:6px">' +
        '<input class="agy-rs-input" id="agy-pair-url" type="url" inputmode="url" placeholder="http://192.168.x.x:47820" />' +
        '<div style="display:flex;gap:6px">' +
        '<input class="agy-rs-input" id="agy-pair-code" type="text" inputmode="numeric" maxlength="6" placeholder="6-digit code" />' +
        '<button type="button" class="agy-rs-btn" id="agy-pair-btn">Pair</button>' +
        '</div>' +
        '</div>' +
        '<div id="agy-pane-relay" style="display:none;flex-direction:column;gap:6px">' +
        '<input class="agy-rs-input" id="agy-relay-url" type="url" inputmode="url" placeholder="Relay URL (e.g. https://relay.example.com)" />' +
        '<input class="agy-rs-input" id="agy-relay-token" type="password" placeholder="Google ID Token" />' +
        '<button type="button" class="agy-rs-btn" id="agy-relay-btn">Discover PCs</button>' +
        '</div>' +
        '<div id="agy-pair-status" style="font-size:11px;color:var(--agy-muted)"></div>' +
        '</div>' +
        '<div id="agy-set-hosts"></div>';
      target.appendChild(sec);

      document.getElementById('agy-tab-lan').onclick = function () {
        this.className = 'agy-rs-btn';
        document.getElementById('agy-tab-relay').className = 'agy-rs-btn sec';
        document.getElementById('agy-pane-lan').style.display = 'flex';
        document.getElementById('agy-pane-relay').style.display = 'none';
      };

      document.getElementById('agy-tab-relay').onclick = function () {
        this.className = 'agy-rs-btn';
        document.getElementById('agy-tab-lan').className = 'agy-rs-btn sec';
        document.getElementById('agy-pane-lan').style.display = 'none';
        document.getElementById('agy-pane-relay').style.display = 'flex';
      };

      document.getElementById('agy-pair-btn').onclick = function () {
        var url = document.getElementById('agy-pair-url').value.trim();
        var code = document.getElementById('agy-pair-code').value.trim();
        var statusEl = document.getElementById('agy-pair-status');
        if (url.indexOf('0.0.0.0') >= 0) {
          statusEl.textContent = 'Use PC LAN IP (e.g. http://192.168.x.x:47820).';
          return;
        }
        var b = bridge();
        if (!b || typeof b.pairRemoteHost !== 'function') {
          statusEl.textContent = 'Sync bridge unavailable.';
          return;
        }
        var res = JSON.parse(b.pairRemoteHost(token(), url, code));
        statusEl.textContent = res.ok ? ('Paired with ' + res.hostname) : ('Error: ' + (res.error || 'Failed'));
        if (res.ok) {
          state.lastSettingsKey = '';
          state.lastSidebarKey = '';
          refresh();
        }
      };

      document.getElementById('agy-relay-btn').onclick = function () {
        var rUrl = document.getElementById('agy-relay-url').value.trim();
        var gTok = document.getElementById('agy-relay-token').value.trim();
        var statusEl = document.getElementById('agy-pair-status');
        var b = bridge();
        if (!b || typeof b.discoverRemoteHosts !== 'function') {
          statusEl.textContent = 'Relay discovery unavailable.';
          return;
        }
        var res = JSON.parse(b.discoverRemoteHosts(token(), rUrl, gTok));
        statusEl.textContent = res.ok ? ('Discovered ' + (res.count || 0) + ' PC(s)') : ('Error: ' + (res.error || 'Failed'));
        if (res.ok) {
          state.lastSettingsKey = '';
          state.lastSidebarKey = '';
          refresh();
        }
      };
    }

    var listEl = document.getElementById('agy-set-hosts');
    if (!listEl) return;
    var key = JSON.stringify(state.hosts.map(function (h) {
      return { id: h.hostId, n: h.hostname, c: h.connected, r: h.viaRelay };
    }));
    if (listEl.hasChildNodes() && key === state.lastSettingsKey) return;
    state.lastSettingsKey = key;

    if (!state.hosts.length) {
      listEl.innerHTML = '<div style="font-size:12px;color:var(--agy-muted);padding:4px 2px">No PCs paired yet.</div>';
      return;
    }

    var html = '';
    for (var i = 0; i < state.hosts.length; i++) {
      var h = state.hosts[i];
      html +=
        '<div class="agy-rs-row" style="cursor:default">' +
        '<div class="agy-rs-row-left">' +
        '<span class="agy-rs-dot' + (h.connected ? '' : ' off') + '"></span>' +
        '<span>' + esc(h.hostname) + ' · ' + (h.connected ? (h.viaRelay ? 'Online · Relay' : 'Online · LAN') : 'Offline') + '</span>' +
        '</div>' +
        '<button type="button" class="agy-rs-btn sec" data-set-remove="' + esc(h.hostId) + '">Remove</button>' +
        '</div>';
    }
    listEl.innerHTML = html;

    var rmBtns = listEl.querySelectorAll('[data-set-remove]');
    for (var r = 0; r < rmBtns.length; r++) {
      rmBtns[r].onclick = function () {
        var b = bridge();
        if (b && typeof b.removeRemoteHost === 'function') {
          b.removeRemoteHost(token(), this.getAttribute('data-set-remove'));
          state.lastSettingsKey = '';
          state.lastSidebarKey = '';
          refresh();
        }
      };
    }
  }

  function renderSidebarSection() {
    ensureStyles();
    var targetParent = findProjectsScrollContainer();
    if (!targetParent) return;

    var sec = document.getElementById('agy-remote-sidebar-section');
    if (!sec) {
      state.lastSidebarKey = '';
      sec = document.createElement('div');
      sec.id = 'agy-remote-sidebar-section';
      sec.innerHTML =
        '<div class="agy-rs-hdr"><span>Remote PC</span></div>' +
        '<div id="agy-rs-tree"></div>';
      targetParent.appendChild(sec);
    } else if (sec.parentElement !== targetParent) {
      targetParent.appendChild(sec);
    }

    var tree = document.getElementById('agy-rs-tree');
    if (!tree) return;

    var key = JSON.stringify(state.hosts.map(function (h) {
      return { id: h.hostId, n: h.hostname, c: h.connected, hubs: h.hubs || [] };
    }));
    if (tree.hasChildNodes() && key === state.lastSidebarKey) return;
    state.lastSidebarKey = key;

    if (!state.hosts.length) {
      tree.innerHTML =
        '<div style="padding:4px 12px;font-size:12px;color:var(--agy-muted)">Add a PC in Settings (⚙)</div>';
      return;
    }

    var html = '';
    for (var i = 0; i < state.hosts.length; i++) {
      var h = state.hosts[i];
      var hubs = h.hubs || [];
      if (hubs.length > 0) {
        for (var k = 0; k < hubs.length; k++) {
          var hub = hubs[k];
          var label = formatHubLabel(h.hostname, hub);
          html +=
            '<div class="agy-rs-row" data-open-host="' + esc(h.hostId) + '" data-open-port="' + esc(hub.httpPort) + '">' +
            '<div class="agy-rs-row-left">' +
            '<span class="agy-rs-dot' + (h.connected ? '' : ' off') + '"></span>' +
            '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(label) + '</span>' +
            '</div>' +
            '<span style="font-size:11px;color:var(--agy-muted);flex-shrink:0">Open</span>' +
            '</div>';
        }
      } else {
        html +=
          '<div class="agy-rs-row" data-open-host="' + esc(h.hostId) + '" data-open-port="">' +
          '<div class="agy-rs-row-left">' +
          '<span class="agy-rs-dot' + (h.connected ? '' : ' off') + '"></span>' +
          '<span>' + esc(h.hostname) + '</span>' +
          '</div>' +
          '<span style="font-size:11px;color:var(--agy-muted)">' + (h.connected ? 'Open' : 'Offline') + '</span>' +
          '</div>';
      }
    }
    tree.innerHTML = html;

    var rows = tree.querySelectorAll('[data-open-host]');
    for (var r = 0; r < rows.length; r++) {
      rows[r].onclick = function () {
        var hid = this.getAttribute('data-open-host');
        var portStr = this.getAttribute('data-open-port');
        var portNum = portStr ? Number(portStr) : 0;
        for (var j = 0; j < state.hosts.length; j++) {
          if (state.hosts[j].hostId === hid) {
            openRemoteHubFrame(state.hosts[j], portNum);
            return;
          }
        }
      };
    }
  }

  function checkPendingTarget() {
    var b = bridge();
    if (!b || typeof b.consumePendingSyncTarget !== 'function') return;
    try {
      var raw = b.consumePendingSyncTarget(token());
      if (!raw) return;
      var target = JSON.parse(raw);
      if (target.hostId) {
        for (var i = 0; i < state.hosts.length; i++) {
          if (state.hosts[i].hostId === target.hostId) {
            openRemoteHubFrame(state.hosts[i], 0);
            return;
          }
        }
      }
    } catch (_) {
    }
  }

  function refresh() {
    var next = readSyncState();
    state.hosts = next.hosts || [];
    checkPendingTarget();
    renderSidebarSection();
    renderSettingsSection();
  }

  if (typeof MutationObserver !== 'undefined') {
    var obs = new MutationObserver(function () {
      if (!document.getElementById('agy-remote-sidebar-section')) {
        renderSidebarSection();
      }
      if (!document.getElementById('agy-remote-settings-section')) {
        renderSettingsSection();
      }
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', refresh);
  } else {
    refresh();
  }
  setInterval(refresh, POLL_MS);
})();


})();
