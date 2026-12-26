(function bootstrapClientApp(global) {
  const ns = (global.ScreenHubClient = global.ScreenHubClient || {});
  let currentLang = ns.resolveLanguage();
  const t = ns.createTranslator(() => currentLang);

  const stageEls = Array.from(document.querySelectorAll('.stage')).map((root, index) => ({
    index,
    root,
    image: root.querySelector('.stage-image'),
    video: root.querySelector('.stage-video'),
    text: root.querySelector('.stage-text'),
    html: root.querySelector('.stage-html'),
  }));

  const standbyStageEl = document.getElementById('standby-stage');
  const standbyBadgeText = document.getElementById('standby-badge-text');
  const standbyDot = document.getElementById('standby-dot');
  const pairingCodeEl = document.getElementById('pairing-code-display');
  const identityStripEl = document.getElementById('identity-strip');
  const pipelineEl = document.getElementById('connection-pipeline');

  const opsOverlayEl = document.getElementById('ops-overlay');
  const menuTriggerEl = document.getElementById('playback-menu-trigger');
  const progressShellEl = document.getElementById('download-progress');
  const serverAddressInput = document.getElementById('server-address-input');
  const connectionProofEl = document.getElementById('connection-proof');
  const diagnosticsMetaEl = document.getElementById('diagnostics-export-meta');
  const diskSummaryEl = document.getElementById('disk-summary');
  const diskMeterFillEl = document.getElementById('disk-meter-fill');

  let latestStatus = {};
  let latestDiagnosticsExportPath = '';
  let diagnosticsExportInFlight = false;
  let menuPinned = false;
  let cursorHideTimer = null;
  let nearTopRight = false;

  const engine = ns.createPlaybackEngine({
    stageEls,
    onStateChange: () => updateVisibility(),
  });

  function showKioskToast(message) {
    const host = document.getElementById('toast-host');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'kiosk-toast';
    el.textContent = String(message || '');
    host.appendChild(el);
    global.setTimeout(() => el.remove(), 3200);
  }

  function formatBytes(bytes) {
    const size = Number(bytes || 0);
    if (!Number.isFinite(size) || size <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let val = size;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx += 1;
    }
    return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
  }

  function renderPipeline() {
    const lanOk = Boolean(latestStatus.localIp);
    const discOk = Boolean(latestStatus.serverIp || latestStatus.connectionProbe?.ok);
    const approvedOk = latestStatus.approved === true;
    const pairingActive = !approvedOk && Boolean(latestStatus.pairingCode);
    const wsOk = latestStatus.ws === 'connected';
    const playlistOk = engine.hasItems();

    const steps = [
      { label: t('pipeLan'), state: lanOk ? 'done' : 'active' },
      { label: t('pipeDiscovery'), state: discOk ? 'done' : (lanOk ? 'active' : 'pending') },
      { label: t('pipeApproval'), state: approvedOk ? 'done' : (pairingActive ? 'active' : (discOk ? 'active' : 'pending')) },
      { label: t('pipeWs'), state: wsOk ? 'done' : (approvedOk ? 'active' : 'pending') },
      { label: t('pipePlaylist'), state: playlistOk ? 'done' : (wsOk ? 'active' : 'pending') },
    ];

    pipelineEl.innerHTML = steps.map((step, i) => {
      const icon = step.state === 'done' ? '✓' : (step.state === 'active' ? '•' : '');
      const connector = i < steps.length - 1
        ? `<div class="pipe-line ${step.state === 'done' ? 'done' : ''}"></div>`
        : '';
      return `
        <div class="pipe-step ${step.state}">
          <div class="pipe-node">${icon}</div>
          <span class="pipe-label">${step.label}</span>
        </div>
        ${connector}
      `;
    }).join('');
  }

  function renderStandby() {
    const code = String(latestStatus.pairingCode || '').trim();
    if (code) {
      standbyBadgeText.textContent = t('readyToPair');
      standbyDot.className = 'state-dot';
      pairingCodeEl.textContent = code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
    } else if (latestStatus.ws === 'connected') {
      standbyBadgeText.textContent = t('waitingPlaylist');
      standbyDot.className = 'state-dot ok';
      pairingCodeEl.textContent = 'ONLINE';
    } else {
      standbyBadgeText.textContent = t('searchingServer');
      standbyDot.className = 'state-dot';
      pairingCodeEl.textContent = '--- ---';
    }

    const hostName = latestStatus.deviceName || latestStatus.machineId || 'CLIENT';
    const ip = latestStatus.localIp || '0.0.0.0';
    identityStripEl.textContent = `${hostName} • ${ip}`;
    renderPipeline();
  }

  function updateVisibility() {
    const isPlaying = engine.isPlaying();
    standbyStageEl.classList.toggle('hidden', isPlaying);
    opsOverlayEl.classList.toggle('hidden', isPlaying && !menuPinned);
    menuTriggerEl.classList.toggle('visible', isPlaying && !menuPinned && nearTopRight);

    const shouldHideCursor = isPlaying && !menuPinned;
    if (!shouldHideCursor) {
      global.clearTimeout(cursorHideTimer);
      document.body.classList.remove('cursor-hidden');
    }
  }

  function scheduleCursorHide() {
    global.clearTimeout(cursorHideTimer);
    document.body.classList.remove('cursor-hidden');
    if (engine.isPlaying() && !menuPinned) {
      cursorHideTimer = global.setTimeout(() => {
        document.body.classList.add('cursor-hidden');
      }, 1500);
    }
  }

  function updateProgress() {
    const entries = Object.values(latestStatus.downloadStatus || {}).filter(Boolean);
    const active = entries.find((e) => ['downloading', 'retrying'].includes(String(e.state || '').toLowerCase()));
    const pct = typeof active?.percent === 'number' ? Math.max(0, Math.min(100, active.percent)) : 0;
    progressShellEl.classList.toggle('visible', Boolean(active));
    document.documentElement.style.setProperty('--progress', `${pct}%`);
  }

  function renderOpsOverlay() {
    const isManual = latestStatus.connectionMode === 'manual' || latestStatus.connectionMode === 'fixed-env';
    document.getElementById('mode-auto-btn').classList.toggle('active', !isManual);
    document.getElementById('mode-fixed-btn').classList.toggle('active', isManual);

    const probe = latestStatus.connectionProbe;
    if (!probe) {
      connectionProofEl.textContent = t('probeEmpty');
    } else {
      const parts = [probe.ok ? t('probeOk') : t('probeFail')];
      if (probe.target) parts.push(probe.target);
      if (typeof probe.latencyMs === 'number') parts.push(`${probe.latencyMs}ms`);
      if (probe.error) parts.push(probe.error);
      connectionProofEl.textContent = parts.join(' · ');
    }

    const disk = latestStatus.diskUsage;
    if (disk && typeof disk.totalBytes === 'number' && disk.quotaBytes) {
      const pct = Math.max(0, Math.min(100, (disk.totalBytes / disk.quotaBytes) * 100));
      diskSummaryEl.textContent = `${t('diskLabel')}: ${formatBytes(disk.totalBytes)} / ${formatBytes(disk.quotaBytes)}`;
      diskMeterFillEl.style.width = `${pct.toFixed(1)}%`;
    } else {
      diskSummaryEl.textContent = `${t('diskLabel')}: ${latestStatus.mediaLibraryPath || '-'}`;
      diskMeterFillEl.style.width = '0%';
    }
  }

  function applyLanguage() {
    document.getElementById('brand-title').textContent = t('appTitle');
    document.getElementById('ops-title').textContent = t('opsOverlayTitle');
    document.getElementById('mode-auto-btn').textContent = t('autoDiscovery');
    document.getElementById('mode-fixed-btn').textContent = t('fixedIp');
    serverAddressInput.placeholder = t('serverAddressPlaceholder');
    document.getElementById('save-server-address-button').textContent = t('saveServerAddress');
    document.getElementById('test-server-address-button').textContent = t('testServer');
    document.getElementById('choose-folder-button').textContent = t('chooseFolder');
    document.getElementById('export-diagnostics-button').textContent = diagnosticsExportInFlight ? t('exportDiagnosticsBusy') : t('exportDiagnostics');
    document.getElementById('open-diagnostics-folder-button').textContent = t('openDiagnosticsFolder');
    document.getElementById('copy-diagnostics-path-button').textContent = t('copyDiagnosticsPath');
    document.getElementById('quit-button').textContent = t('quit');
    menuTriggerEl.textContent = t('menu');

    for (const btn of document.querySelectorAll('[data-lang]')) {
      btn.classList.toggle('active', btn.dataset.lang === currentLang);
    }

    renderStandby();
    renderOpsOverlay();
  }

  function showStatus(payload) {
    latestStatus = { ...latestStatus, ...(payload || {}) };
    renderStandby();
    renderOpsOverlay();
    updateProgress();
    updateVisibility();
  }

  for (const btn of document.querySelectorAll('[data-lang]')) {
    btn.addEventListener('click', () => {
      currentLang = btn.dataset.lang;
      global.localStorage.setItem('ad_client_lang', currentLang);
      applyLanguage();
    });
  }

  document.getElementById('mode-auto-btn').addEventListener('click', async () => {
    try {
      const res = await global.playerAPI.enableAutoDiscovery();
      serverAddressInput.value = '';
      showStatus({ ...(res || {}), connectionProbe: null });
    } catch (err) {
      showKioskToast(err?.message || String(err));
    }
  });

  document.getElementById('mode-fixed-btn').addEventListener('click', () => {
    serverAddressInput.focus();
  });

  document.getElementById('test-server-address-button').addEventListener('click', async () => {
    try {
      const res = await global.playerAPI.testServerConnection(serverAddressInput.value.trim());
      showStatus({ connectionProbe: res.probe || null });
    } catch (err) {
      showStatus({ connectionProbe: { ok: false, error: err?.message || String(err) } });
    }
  });

  document.getElementById('save-server-address-button').addEventListener('click', async () => {
    try {
      const res = await global.playerAPI.setManualServerAddress(serverAddressInput.value.trim());
      showStatus(res || {});
    } catch (err) {
      showStatus({ connectionProbe: { ok: false, error: err?.message || String(err) } });
    }
  });

  document.getElementById('choose-folder-button').addEventListener('click', async () => {
    try {
      await global.playerAPI.chooseMediaFolder();
    } catch (_err) {}
  });

  document.getElementById('export-diagnostics-button').addEventListener('click', async () => {
    diagnosticsExportInFlight = true;
    applyLanguage();
    try {
      const res = await global.playerAPI.exportDiagnostics();
      latestDiagnosticsExportPath = res.latestDiagnosticsExportPath || res.diagnosticsSnapshotPath || res.logDir || '';
      diagnosticsMetaEl.textContent = latestDiagnosticsExportPath;
      showKioskToast(t('exportDiagnosticsDone', latestDiagnosticsExportPath));
    } catch (err) {
      showKioskToast(err?.message || String(err));
    } finally {
      diagnosticsExportInFlight = false;
      applyLanguage();
    }
  });

  document.getElementById('open-diagnostics-folder-button').addEventListener('click', async () => {
    try {
      await global.playerAPI.openDiagnosticsFolder();
    } catch (err) {
      showKioskToast(err?.message || String(err));
    }
  });

  document.getElementById('copy-diagnostics-path-button').addEventListener('click', async () => {
    if (!latestDiagnosticsExportPath) return;
    await global.navigator.clipboard.writeText(latestDiagnosticsExportPath);
    showKioskToast(t('copyDiagnosticsPathDone'));
  });

  document.getElementById('quit-button').addEventListener('click', () => {
    global.playerAPI.quitApp();
  });

  menuTriggerEl.addEventListener('click', () => {
    menuPinned = true;
    updateVisibility();
  });

  opsOverlayEl.addEventListener('mouseleave', () => {
    if (engine.hasItems()) {
      menuPinned = false;
      updateVisibility();
    }
  });

  document.addEventListener('mousemove', (e) => {
    nearTopRight = e.clientX >= global.innerWidth - 180 && e.clientY <= 120;
    scheduleCursorHide();
    updateVisibility();
  });

  global.playerAPI.onPlaylist((payload) => {
    engine.applyPlaybackPayload(payload || { mode: 'loop', items: [] });
  });

  global.playerAPI.onStatus(showStatus);

  global.addEventListener('error', (e) => {
    global.playerAPI.reportError({
      syncId: engine.getSyncId(),
      type: 'RENDERER_ERROR',
      message: e.message || 'Renderer error',
    });
  });

  global.addEventListener('unhandledrejection', (e) => {
    global.playerAPI.reportError({
      syncId: engine.getSyncId(),
      type: 'RENDERER_UNHANDLED_REJECTION',
      message: e.reason?.message || String(e.reason || 'Unhandled rejection'),
    });
  });

  applyLanguage();
  global.playerAPI.getConnectionSettings().then((settings) => {
    if (settings?.manualServerAddress) serverAddressInput.value = settings.manualServerAddress;
    else if (settings?.fixedServerAddress) serverAddressInput.value = settings.fixedServerAddress;
    showStatus(settings || {});
  }).catch(() => {});
  global.playerAPI.notifyReady();
})(window);
