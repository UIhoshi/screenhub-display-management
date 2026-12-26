import { createApiClient } from './api.js';
import { createTranslator, resolveInitialLang } from './i18n.js';
import { flipElements, showToast } from './motion.js';

const state = {
  lang: resolveInitialLang(),
  activeView: 'devices',
  deviceViewMode: window.localStorage.getItem('ad_device_view_mode') || 'cards',
  assetViewMode: window.localStorage.getItem('ad_asset_view_mode') || 'large',
  statusFilter: 'all',
  deviceSearch: '',
  assetSearch: '',
  assetTypeFilter: 'all',
  drawerSearch: '',
  currentAssetDir: '',
  currentAssetListing: { currentDir: '', parentDir: null, directories: [], files: [] },
  drawerAssetListing: { currentDir: '', parentDir: null, directories: [], files: [] },
  drawerCatalog: [],
  devices: [],
  selectedDeviceIds: new Set(),
  configTargetIds: [],
  playlistDraft: { mode: 'loop', items: [] },
  installers: [],
  release: null,
  schedules: [],
  status: { httpPort: '-', wsPort: '-', udpPort: '-', serverIp: '', approvedDevices: [], pairingKeyHint: '-' },
  latestDiagnosticsExportPath: '',
  diagnosticsExportInFlight: false,
  dispatchInFlight: false,
  wsConnected: false,
  previewList: [],
  previewIndex: -1,
  lastTopologySig: '',
  dragIndex: -1,
};

const t = createTranslator(() => state.lang);

function escapeHtml(value = '') {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatFileSize(bytes) {
  const size = Number(bytes || 0);
  if (!Number.isFinite(size) || size <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = size;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

function formatDurationEta(bytesRemaining, bytesPerSecond) {
  if (!bytesRemaining || !bytesPerSecond || bytesPerSecond <= 0) return '';
  const seconds = Math.max(1, Math.ceil(bytesRemaining / bytesPerSecond));
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return `${mins}m ${rem}s`;
}

function meterTierClass(percent) {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) return '';
  if (percent >= 85) return 'crit';
  if (percent >= 60) return 'warn';
  return '';
}

function getPrimaryTransfer(device) {
  const entries = Object.values(device.downloadStatus || {}).filter(Boolean);
  if (!entries.length) return null;
  entries.sort((a, b) => {
    const ar = a.scope === 'push' ? 2 : 1;
    const br = b.scope === 'push' ? 2 : 1;
    if (br !== ar) return br - ar;
    return (Date.parse(b.updatedAt || 0) || 0) - (Date.parse(a.updatedAt || 0) || 0);
  });
  return entries[0];
}

function isTransferActive(status) {
  return Boolean(status && ['downloading', 'retrying'].includes(String(status.state || '').toLowerCase()));
}

function buildTopologySignature(devices) {
  return (devices || [])
    .map((d) => `${d.machineId}:${Boolean(d.connected)}:${Boolean(d.approved)}:${d.pairingCode || ''}:${d.lastError || ''}:${d.screenshotUpdatedAt || ''}`)
    .join('|');
}

const api = createApiClient({
  onUnauthorized: () => openLoginOverlay(),
  onWsStateChange: (connected) => {
    state.wsConnected = connected;
    renderSidebarStatus();
  },
  onDevicePatch: (machineId, patch) => {
    let found = false;
    state.devices = state.devices.map((dev) => {
      if (dev.machineId !== machineId) return dev;
      found = true;
      return {
        ...dev,
        ...patch,
        downloadStatus: patch.downloadStatus
          ? { ...(dev.downloadStatus || {}), ...patch.downloadStatus }
          : dev.downloadStatus,
      };
    });
    if (!found) return;
    patchDeviceCardInPlace(machineId);
    renderTransferRadar();
    renderSidebarStatus();
  },
});

/* Modal Helpers (zero window.alert / confirm / prompt) */
let confirmResolver = null;
function openConfirmModal(message, { danger = false, title = t('confirmTitle') } = {}) {
  return new Promise((resolve) => {
    confirmResolver = resolve;
    document.getElementById('confirmModalTitle').textContent = title;
    document.getElementById('confirmModalMessage').textContent = message;
    const okBtn = document.getElementById('confirmModalOk');
    okBtn.textContent = t('confirmOk');
    okBtn.className = danger ? 'btn btn-danger' : 'btn btn-primary';
    document.getElementById('confirmModalCancel').textContent = t('confirmCancel');
    document.getElementById('modalBackdrop').classList.add('open');
    document.getElementById('confirmModal').classList.add('open');
    okBtn.focus();
  });
}

function closeConfirmModal(accepted) {
  document.getElementById('confirmModal').classList.remove('open');
  document.getElementById('modalBackdrop').classList.remove('open');
  const resolver = confirmResolver;
  confirmResolver = null;
  resolver?.(Boolean(accepted));
}

let promptResolver = null;
function openPromptModal({ title, label, placeholder = '', defaultValue = '' }) {
  return new Promise((resolve) => {
    promptResolver = resolve;
    document.getElementById('promptModalTitle').textContent = title;
    document.getElementById('promptModalLabel').textContent = label;
    const input = document.getElementById('promptModalInput');
    input.value = defaultValue;
    input.placeholder = placeholder;
    document.getElementById('promptModalOk').textContent = t('confirmOk');
    document.getElementById('promptModalCancel').textContent = t('confirmCancel');
    document.getElementById('modalBackdrop').classList.add('open');
    document.getElementById('promptModal').classList.add('open');
    input.focus();
  });
}

function closePromptModal(value) {
  document.getElementById('promptModal').classList.remove('open');
  document.getElementById('modalBackdrop').classList.remove('open');
  const resolver = promptResolver;
  promptResolver = null;
  resolver?.(value);
}

function openLoginOverlay() {
  document.getElementById('loginTitle').textContent = t('loginTitle');
  document.getElementById('loginDesc').textContent = t('loginDesc');
  const input = document.getElementById('loginTokenInput');
  input.placeholder = t('loginPlaceholder');
  document.getElementById('loginSubmitBtn').textContent = t('loginSubmit');
  document.getElementById('loginOverlay').classList.add('open');
  document.getElementById('modalBackdrop').classList.add('open');
  input.focus();
}

function closeLoginOverlay() {
  document.getElementById('loginOverlay').classList.remove('open');
  document.getElementById('modalBackdrop').classList.remove('open');
}

/* View & Language */
function applyLanguage() {
  const textMap = {
    brandTitle: 'brandTitle',
    brandDesc: 'brandDesc',
    navDevicesLabel: 'navDevicesLabel',
    navDevicesDesc: 'navDevicesDesc',
    navAssetsLabel: 'navAssetsLabel',
    navAssetsDesc: 'navAssetsDesc',
    navInstallersLabel: 'navInstallersLabel',
    navInstallersDesc: 'navInstallersDesc',
    navStatusLabel: 'navStatusLabel',
    navStatusDesc: 'navStatusDesc',
    refreshButton: 'refresh',
    exportDiagnosticsButton: 'exportDiagnostics',
    openDiagnosticsFolderButton: 'openDiagnosticsFolder',
    copyDiagnosticsPathButton: 'copyDiagnosticsPath',
    selectApprovedButton: 'selectApproved',
    clearSelectedButton: 'clearSelected',
    batchConfigButton: 'batchConfig',
    viewCardsBtn: 'viewCards',
    viewTableBtn: 'viewTable',
    assetsPanelTitle: 'assetsPanelTitle',
    assetBackButton: 'goParent',
    assetNewFolderButton: 'newFolder',
    assetDropTitle: 'dropTitle',
    assetDropDesc: 'dropDesc',
    chooseAssetFileButton: 'chooseFile',
    chooseAssetFolderButton: 'chooseFolder',
    uploadAssetButton: 'uploadAsset',
    assetViewLargeButton: 'assetViewLarge',
    assetViewThumbButton: 'assetViewThumb',
    assetViewListButton: 'assetViewList',
    installersPanelTitle: 'installersPanelTitle',
    uploadInstallerButton: 'uploadMsi',
    releasePanelTitle: 'releasePanelTitle',
    statusPanelTitle: 'statusPanelTitle',
    schedulesPanelTitle: 'schedulesTitle',
    scheduleAddButton: 'scheduleAdd',
    exportClientEnvButton: 'exportClientEnv',
    drawerTitle: 'drawerTitle',
    drawerCloseButton: 'drawerClose',
    loadTemplateButton: 'loadTemplate',
    playlistModeLabel: 'playlistMode',
    drawerAssetsTitle: 'drawerAssetsTitle',
    drawerTimelineTitle: 'drawerTimelineTitle',
  };

  for (const [id, key] of Object.entries(textMap)) {
    const el = document.getElementById(id);
    if (el) el.textContent = t(key);
  }

  document.getElementById('deviceSearchInput').placeholder = t('searchPlaceholder');
  document.getElementById('drawerAssetSearch').placeholder = t('drawerSearchAssets');
  document.getElementById('cmdInput').placeholder = t('cmdPlaceholder');

  for (const btn of document.querySelectorAll('.lang-btn')) {
    btn.classList.toggle('active', btn.dataset.lang === state.lang);
  }

  const filterLabels = {
    all: 'filterAll',
    online: 'filterOnline',
    offline: 'filterOffline',
    pending: 'filterPending',
    error: 'filterError',
  };
  for (const btn of document.querySelectorAll('[data-status-filter]')) {
    btn.textContent = t(filterLabels[btn.dataset.statusFilter] || 'filterAll');
  }

  const typeLabels = {
    all: 'typeAll',
    image: 'typeImage',
    video: 'typeVideo',
    text: 'typeText',
    folder: 'typeFolder',
  };
  for (const btn of document.querySelectorAll('[data-asset-type]')) {
    btn.textContent = t(typeLabels[btn.dataset.assetType] || 'typeAll');
  }

  const playlistMode = document.getElementById('playlistMode');
  const modeMap = { loop: 'modeLoop', sequence: 'modeSequence', single: 'modeSingle', random: 'modeRandom' };
  for (const opt of playlistMode.options) {
    opt.textContent = t(modeMap[opt.value] || opt.value);
  }

  updateViewHeader();
  renderSidebarStatus();
  renderSelectionSummary();
  renderAssetSelection();
  updateApplyButton();
}

function updateViewHeader() {
  const titles = {
    devices: ['viewDevicesTitle', 'viewDevicesDesc'],
    assets: ['viewAssetsTitle', 'viewAssetsDesc'],
    installers: ['viewInstallersTitle', 'viewInstallersDesc'],
    status: ['viewStatusTitle', 'viewStatusDesc'],
  };
  const [tk, dk] = titles[state.activeView] || titles.devices;
  document.getElementById('viewTitle').textContent = t(tk);
  document.getElementById('viewDesc').textContent = t(dk);
}

function switchView(name) {
  state.activeView = name;
  for (const btn of document.querySelectorAll('.nav-item')) {
    btn.classList.toggle('active', btn.dataset.view === name);
  }
  for (const sec of document.querySelectorAll('.view')) {
    sec.classList.toggle('active', sec.id === `view-${name}`);
  }
  updateViewHeader();
  if (name !== 'devices') {
    refreshAll(true).catch((err) => showToast(err.message, 'error'));
  }
}

/* Rendering: Sidebar & Transfer Radar */
function renderSidebarStatus() {
  const el = document.getElementById('sideStatus');
  if (!el) return;
  const onlineCount = state.devices.filter((d) => d.connected).length;
  el.innerHTML = `
    <div class="sidebar-status-line">
      <strong class="mono">${escapeHtml(state.status.serverIp || '-')}</strong>
      <span class="ws-pill"><span class="dot ${state.wsConnected ? 'online' : 'pending'}"></span>${escapeHtml(state.wsConnected ? t('wsConnected') : t('wsReconnecting'))}</span>
    </div>
    <div class="sidebar-status-line tabular" style="color:var(--text-on-dark-muted);">
      <span>${escapeHtml(t('summaryOnline'))}: ${onlineCount} / ${state.devices.length}</span>
      <span>HTTP ${escapeHtml(state.status.httpPort)}</span>
    </div>
  `;
}

function renderTransferRadar() {
  const pill = document.getElementById('transferRadarPill');
  if (!pill) return;
  const active = state.devices
    .map((d) => ({ device: d, transfer: getPrimaryTransfer(d) }))
    .filter((x) => isTransferActive(x.transfer));
  if (!active.length) {
    pill.hidden = true;
    return;
  }
  const totalSpeed = active.reduce((sum, x) => sum + Number(x.transfer.bytesPerSecond || 0), 0);
  const top = active[0];
  const pct = typeof top.transfer.percent === 'number' ? `${top.transfer.percent.toFixed(0)}%` : '';
  const speedText = totalSpeed > 0 ? `${formatFileSize(totalSpeed)}/s` : pct;
  pill.hidden = false;
  pill.textContent = `${t('transferring')} (${active.length}) · ${speedText}`;
}

function renderSelectionSummary() {
  const names = state.devices
    .filter((d) => d.approved && state.selectedDeviceIds.has(d.machineId))
    .map((d) => d.deviceName || d.machineId);
  document.getElementById('selectionSummary').textContent = names.length
    ? t('selectionCount', names.length)
    : t('selectionNone');
  document.getElementById('selectionHint').textContent = names.length
    ? names.join(', ')
    : '';
}

/* Rendering: Devices (Cards & Table) */
function getFilteredDevices() {
  const q = state.deviceSearch.trim().toLowerCase();
  return state.devices.filter((d) => {
    if (state.statusFilter === 'online' && !d.connected) return false;
    if (state.statusFilter === 'offline' && d.connected) return false;
    if (state.statusFilter === 'pending' && d.approved) return false;
    if (state.statusFilter === 'error' && !d.lastError) return false;
    if (!q) return true;
    const hay = `${d.deviceName || ''} ${d.machineId || ''} ${d.ip || ''}`.toLowerCase();
    return hay.includes(q);
  });
}

function renderTransferBlock(device) {
  const status = getPrimaryTransfer(device);
  if (!isTransferActive(status)) return '';
  const pct = typeof status.percent === 'number' ? Math.max(0, Math.min(100, status.percent)) : 0;
  const remaining = Math.max(0, Number(status.totalBytes || 0) - Number(status.downloadedBytes || 0));
  const eta = formatDurationEta(remaining, Number(status.bytesPerSecond || 0));
  const speed = status.bytesPerSecond > 0 ? `${formatFileSize(status.bytesPerSecond)}/s` : '';
  return `
    <div class="transfer-focus" data-role="transfer-focus">
      <div class="transfer-focus-head">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(status.fileName || t('transferring'))}</span>
        <span class="tabular">${pct.toFixed(1)}%</span>
      </div>
      <div class="meter"><span class="meter-fill accent" style="width:${pct}%"></span></div>
      <div class="meta tabular">${escapeHtml([speed, eta ? `${t('etaPrefix')} ${eta}` : ''].filter(Boolean).join(' · ') || t('transferring'))}</div>
    </div>
  `;
}

function renderDeviceCard(device) {
  const cpuPct = typeof device.cpuUsage?.percent === 'number' ? device.cpuUsage.percent : null;
  const memPct = typeof device.memoryUsage?.percent === 'number' ? device.memoryUsage.percent : null;
  const diskPct = device.diskUsage?.quotaBytes
    ? Number(((device.diskUsage.totalBytes / device.diskUsage.quotaBytes) * 100).toFixed(1))
    : null;
  const isSelected = state.selectedDeviceIds.has(device.machineId);
  const statusBadge = device.connected
    ? `<span class="badge badge-online"><span class="dot online"></span>${escapeHtml(t('connected'))}</span>`
    : `<span class="badge badge-offline"><span class="dot"></span>${escapeHtml(t('offline'))}</span>`;
  const approvalBadge = device.approved
    ? ''
    : `<span class="badge badge-pending">${escapeHtml(t('pendingApproval'))}</span>`;
  const errorBadge = device.lastError
    ? `<span class="badge badge-error">${escapeHtml(t('errorState'))}</span>`
    : '';
  const groupBadges = Array.isArray(device.groups) && device.groups.length
    ? device.groups.map((g) => `<span class="badge" style="background:var(--bg-well);color:var(--text-primary);">${escapeHtml(g)}</span>`).join('')
    : '';
  const previewMarkup = device.lastScreenshotUrl
    ? `<img src="${escapeHtml(device.lastScreenshotUrl)}" alt="${escapeHtml(device.deviceName || device.machineId)}">`
    : `<svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>`;

  return `
    <article class="device-card ${device.lastError ? 'has-error' : ''} ${isSelected ? 'is-selected' : ''}" data-machine-id="${escapeHtml(device.machineId)}" data-flip-key="dev-${escapeHtml(device.machineId)}">
      <div class="device-card-head">
        <div class="device-title-wrap">
          ${device.approved ? `<input type="checkbox" data-action="toggle-select" data-machine-id="${escapeHtml(device.machineId)}" ${isSelected ? 'checked' : ''} aria-label="${escapeHtml(device.deviceName || device.machineId)}">` : ''}
          <div class="device-name-block">
            <strong>${escapeHtml(device.deviceName || device.machineId)}</strong>
            <div class="meta mono">${escapeHtml(device.machineId)}</div>
          </div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
          ${statusBadge}${approvalBadge}${errorBadge}${groupBadges}
        </div>
      </div>

      <div class="device-screen-box">${previewMarkup}</div>

      <div class="device-chips">
        <div class="info-chip">
          <span>${escapeHtml(t('ip'))}</span>
          <strong class="mono">${escapeHtml(device.ip || '-')}</strong>
        </div>
        <div class="info-chip">
          <span>${escapeHtml(device.approved ? t('lastSeen') : t('pairingCode'))}</span>
          <strong class="mono tabular">${escapeHtml(device.approved ? (device.lastSeen ? device.lastSeen.slice(11, 19) : '-') : (device.pairingCode || '-'))}</strong>
        </div>
      </div>

      <div class="telemetry-row">
        <div class="metric-box">
          <div class="metric-head"><span>${escapeHtml(t('cpu'))}</span><strong class="tabular" data-role="cpu-val">${cpuPct !== null ? `${cpuPct.toFixed(1)}%` : '-'}</strong></div>
          <div class="meter"><span class="meter-fill ${meterTierClass(cpuPct)}" data-role="cpu-bar" style="width:${cpuPct ?? 0}%"></span></div>
        </div>
        <div class="metric-box">
          <div class="metric-head"><span>${escapeHtml(t('memory'))}</span><strong class="tabular" data-role="mem-val">${memPct !== null ? `${memPct.toFixed(1)}%` : '-'}</strong></div>
          <div class="meter"><span class="meter-fill ${meterTierClass(memPct)}" data-role="mem-bar" style="width:${memPct ?? 0}%"></span></div>
        </div>
        <div class="metric-box">
          <div class="metric-head"><span>${escapeHtml(t('storage'))}</span><strong class="tabular" data-role="disk-val">${diskPct !== null ? `${diskPct.toFixed(0)}%` : '-'}</strong></div>
          <div class="meter"><span class="meter-fill ${meterTierClass(diskPct)}" data-role="disk-bar" style="width:${diskPct ?? 0}%"></span></div>
        </div>
      </div>

      <div data-role="transfer-host">${renderTransferBlock(device)}</div>

      ${device.lastError ? `<div class="device-error-strip" data-role="error-strip">${escapeHtml(device.lastError)}</div>` : ''}

      <div class="device-actions">
        ${device.approved
          ? `<button type="button" class="btn btn-primary btn-grow" data-action="open-config" data-machine-id="${escapeHtml(device.machineId)}">${escapeHtml(t('configure'))}</button>`
          : `<button type="button" class="btn btn-primary btn-grow" data-action="approve" data-machine-id="${escapeHtml(device.machineId)}">${escapeHtml(t('approve'))}</button>`}
        <button type="button" class="btn btn-grow" data-action="cmd" data-cmd="CAPTURE_SCREEN" data-machine-id="${escapeHtml(device.machineId)}">${escapeHtml(t('capture'))}</button>
        <button type="button" class="btn btn-icon" data-action="toggle-menu" data-machine-id="${escapeHtml(device.machineId)}" aria-label="${escapeHtml(t('moreActions'))}">⋯</button>
        <div class="overflow-menu" data-menu-for="${escapeHtml(device.machineId)}" hidden>
          <button type="button" class="menu-item" data-action="cmd" data-cmd="RELOAD_PLAYER" data-machine-id="${escapeHtml(device.machineId)}">${escapeHtml(t('reload'))}</button>
          <button type="button" class="menu-item" data-action="cmd" data-cmd="CHECK_ENV" data-machine-id="${escapeHtml(device.machineId)}">${escapeHtml(t('checkVlc'))}</button>
          <button type="button" class="menu-item" data-action="cmd" data-cmd="REMOTE_START_CLIENT" data-machine-id="${escapeHtml(device.machineId)}">${escapeHtml(t('remoteStart'))}</button>
          <button type="button" class="menu-item" data-action="install-first" data-machine-id="${escapeHtml(device.machineId)}">${escapeHtml(t('installFirst'))}</button>
          <button type="button" class="menu-item" data-action="push-update" data-machine-id="${escapeHtml(device.machineId)}">${escapeHtml(t('pushUpdate'))}</button>
          <button type="button" class="menu-item" data-action="edit-groups" data-machine-id="${escapeHtml(device.machineId)}">${escapeHtml(t('editGroups'))}</button>
          <button type="button" class="menu-item" data-action="export-device-diag" data-machine-id="${escapeHtml(device.machineId)}">${escapeHtml(t('exportDeviceDiagnostics'))}</button>
          <div class="menu-sep"></div>
          <button type="button" class="menu-item danger" data-action="quit-client" data-machine-id="${escapeHtml(device.machineId)}">${escapeHtml(t('quitClient'))}</button>
          ${device.approved ? `<button type="button" class="menu-item danger" data-action="unbind" data-machine-id="${escapeHtml(device.machineId)}">${escapeHtml(t('unbindClient'))}</button>` : ''}
        </div>
      </div>
    </article>
  `;
}

function renderDevices() {
  const host = document.getElementById('deviceListHost');
  const devices = getFilteredDevices();
  document.getElementById('viewCardsBtn').classList.toggle('active', state.deviceViewMode === 'cards');
  document.getElementById('viewTableBtn').classList.toggle('active', state.deviceViewMode === 'table');

  const mutate = () => {
    if (!devices.length) {
      host.innerHTML = `<div class="empty-state">${escapeHtml(t('emptyDevices'))}</div>`;
      return;
    }

    if (state.deviceViewMode === 'table') {
      host.innerHTML = `
        <div class="device-table-wrap">
          <table class="device-table">
            <thead>
              <tr>
                <th></th>
                <th>Device</th>
                <th>${escapeHtml(t('ip'))}</th>
                <th>Status</th>
                <th>${escapeHtml(t('cpu'))} / ${escapeHtml(t('memory'))}</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${devices.map((d) => `
                <tr data-machine-id="${escapeHtml(d.machineId)}">
                  <td>${d.approved ? `<input type="checkbox" data-action="toggle-select" data-machine-id="${escapeHtml(d.machineId)}" ${state.selectedDeviceIds.has(d.machineId) ? 'checked' : ''}>` : ''}</td>
                  <td><strong>${escapeHtml(d.deviceName || d.machineId)}</strong><div class="meta mono">${escapeHtml(d.machineId)}</div></td>
                  <td class="mono">${escapeHtml(d.ip || '-')}</td>
                  <td>${d.connected ? `<span class="badge badge-online">${escapeHtml(t('connected'))}</span>` : `<span class="badge badge-offline">${escapeHtml(t('offline'))}</span>`}</td>
                  <td class="tabular">${typeof d.cpuUsage?.percent === 'number' ? `${d.cpuUsage.percent.toFixed(1)}%` : '-'} / ${typeof d.memoryUsage?.percent === 'number' ? `${d.memoryUsage.percent.toFixed(1)}%` : '-'}</td>
                  <td>
                    <div style="display:flex;gap:6px;">
                      ${d.approved
                        ? `<button type="button" class="btn btn-primary" data-action="open-config" data-machine-id="${escapeHtml(d.machineId)}">${escapeHtml(t('configure'))}</button>`
                        : `<button type="button" class="btn btn-primary" data-action="approve" data-machine-id="${escapeHtml(d.machineId)}">${escapeHtml(t('approve'))}</button>`}
                      <button type="button" class="btn" data-action="cmd" data-cmd="CAPTURE_SCREEN" data-machine-id="${escapeHtml(d.machineId)}">${escapeHtml(t('capture'))}</button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
      return;
    }

    host.innerHTML = `<div class="device-grid">${devices.map(renderDeviceCard).join('')}</div>`;
  };

  flipElements(host, '[data-flip-key]', mutate);
}

function patchDeviceCardInPlace(machineId) {
  const device = state.devices.find((d) => d.machineId === machineId);
  const card = document.querySelector(`.device-card[data-machine-id="${CSS.escape(machineId)}"]`);
  if (!device || !card) return;

  const cpuPct = typeof device.cpuUsage?.percent === 'number' ? device.cpuUsage.percent : null;
  const memPct = typeof device.memoryUsage?.percent === 'number' ? device.memoryUsage.percent : null;
  const diskPct = device.diskUsage?.quotaBytes
    ? Number(((device.diskUsage.totalBytes / device.diskUsage.quotaBytes) * 100).toFixed(1))
    : null;

  const cpuVal = card.querySelector('[data-role="cpu-val"]');
  const cpuBar = card.querySelector('[data-role="cpu-bar"]');
  if (cpuVal) cpuVal.textContent = cpuPct !== null ? `${cpuPct.toFixed(1)}%` : '-';
  if (cpuBar) {
    cpuBar.style.width = `${cpuPct ?? 0}%`;
    cpuBar.className = `meter-fill ${meterTierClass(cpuPct)}`;
  }

  const memVal = card.querySelector('[data-role="mem-val"]');
  const memBar = card.querySelector('[data-role="mem-bar"]');
  if (memVal) memVal.textContent = memPct !== null ? `${memPct.toFixed(1)}%` : '-';
  if (memBar) {
    memBar.style.width = `${memPct ?? 0}%`;
    memBar.className = `meter-fill ${meterTierClass(memPct)}`;
  }

  const diskVal = card.querySelector('[data-role="disk-val"]');
  const diskBar = card.querySelector('[data-role="disk-bar"]');
  if (diskVal) diskVal.textContent = diskPct !== null ? `${diskPct.toFixed(0)}%` : '-';
  if (diskBar) {
    diskBar.style.width = `${diskPct ?? 0}%`;
    diskBar.className = `meter-fill ${meterTierClass(diskPct)}`;
  }

  const transferHost = card.querySelector('[data-role="transfer-host"]');
  if (transferHost) {
    transferHost.innerHTML = renderTransferBlock(device);
  }
}

/* Rendering: Assets, Installers & Status */
function renderBreadcrumbs() {
  const host = document.getElementById('assetBreadcrumbs');
  const parts = String(state.currentAssetDir || '').split('/').filter(Boolean);
  const crumbs = [`<button type="button" class="crumb-btn" data-action="open-dir" data-dir="">/</button>`];
  let acc = '';
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    crumbs.push(`<span class="meta">/</span><button type="button" class="crumb-btn" data-action="open-dir" data-dir="${escapeHtml(acc)}">${escapeHtml(part)}</button>`);
  }
  host.innerHTML = crumbs.join('');
}

function renderAssets() {
  renderBreadcrumbs();
  const grid = document.getElementById('assetGrid');
  grid.className = `asset-grid mode-${state.assetViewMode}`;
  document.getElementById('assetViewLargeButton').classList.toggle('active', state.assetViewMode === 'large');
  document.getElementById('assetViewThumbButton').classList.toggle('active', state.assetViewMode === 'thumb');
  document.getElementById('assetViewListButton').classList.toggle('active', state.assetViewMode === 'list');
  document.getElementById('assetBackButton').disabled = state.currentAssetListing.parentDir === null;

  const q = state.assetSearch.trim().toLowerCase();
  const dirs = (state.currentAssetListing.directories || []).filter((d) => {
    if (!['all', 'folder'].includes(state.assetTypeFilter)) return false;
    return !q || d.name.toLowerCase().includes(q);
  });
  const files = (state.currentAssetListing.files || []).filter((f) => {
    if (state.assetTypeFilter === 'folder') return false;
    if (state.assetTypeFilter !== 'all' && f.type !== state.assetTypeFilter) return false;
    return !q || (f.name || f.fileName).toLowerCase().includes(q);
  });

  state.previewList = files;

  const dirHtml = dirs.map((dir) => `
    <article class="asset-card">
      <div class="asset-thumb">DIR</div>
      <div class="asset-title" title="${escapeHtml(dir.name)}">${escapeHtml(dir.name)}</div>
      <div class="meta">${escapeHtml(dir.path)}</div>
      <div class="asset-actions">
        <button type="button" class="btn" data-action="open-dir" data-dir="${escapeHtml(dir.path)}">${escapeHtml(t('open'))}</button>
        <button type="button" class="btn btn-primary" data-action="add-folder-to-playlist" data-dir="${escapeHtml(dir.path)}">+</button>
        <button type="button" class="btn btn-danger" data-action="delete-folder" data-dir="${escapeHtml(dir.path)}">${escapeHtml(t('deleteFolder'))}</button>
      </div>
    </article>
  `);

  const fileHtml = files.map((file, idx) => {
    const thumb = file.type === 'image'
      ? `<img class="asset-thumb" src="${escapeHtml(file.src)}" alt="${escapeHtml(file.name)}">`
      : file.type === 'video'
        ? `<video class="asset-thumb" src="${escapeHtml(file.src)}#t=0.1" preload="metadata" muted playsinline></video>`
        : `<div class="asset-thumb">${escapeHtml(file.type.toUpperCase())}</div>`;
    return `
      <article class="asset-card">
        ${thumb}
        <div class="asset-title" title="${escapeHtml(file.name || file.fileName)}">${escapeHtml(file.name || file.fileName)}</div>
        <div class="meta tabular">${escapeHtml(file.type.toUpperCase())} · ${escapeHtml(formatFileSize(file.size))}</div>
        <div class="asset-actions">
          <button type="button" class="btn btn-primary" data-action="add-asset-to-playlist" data-file="${escapeHtml(file.fileName)}">+</button>
          <button type="button" class="btn" data-action="preview-asset" data-index="${idx}">${escapeHtml(t('preview'))}</button>
          <button type="button" class="btn btn-danger" data-action="delete-asset" data-file="${escapeHtml(file.fileName)}">${escapeHtml(t('deleteAsset'))}</button>
        </div>
      </article>
    `;
  });

  const all = [...dirHtml, ...fileHtml];
  grid.innerHTML = all.length ? all.join('') : `<div class="empty-state">${escapeHtml(t('emptyAssets'))}</div>`;
}

function renderInstallersAndStatus() {
  const instList = document.getElementById('installerList');
  instList.innerHTML = state.installers.length
    ? state.installers.map((item) => `
      <div class="source-row">
        <div class="row-body">
          <strong>${escapeHtml(item.fileName)}</strong>
          <div class="meta tabular">${escapeHtml(item.productName || '-')} · ${escapeHtml(formatFileSize(item.size))}</div>
        </div>
      </div>
    `).join('')
    : `<div class="empty-state">${escapeHtml(t('emptyInstallers'))}</div>`;

  const relList = document.getElementById('releaseList');
  relList.innerHTML = state.release
    ? `
      <div class="source-row">
        <div class="row-body">
          <strong>${escapeHtml(state.release.fileName)}</strong>
          <div class="meta tabular">${escapeHtml(state.release.version)} · ${escapeHtml(state.release.kind)} · ${escapeHtml(formatFileSize(state.release.size))}</div>
        </div>
      </div>
    `
    : `<div class="empty-state">${escapeHtml(t('emptyRelease'))}</div>`;

  const onlineCount = state.devices.filter((d) => d.connected).length;
  document.getElementById('summaryGrid').innerHTML = [
    [state.status.serverIp || '-', t('summaryServerIp')],
    [String(state.devices.length), t('summaryDevices')],
    [String(onlineCount), t('summaryOnline')],
    [String(state.drawerCatalog.length), t('summaryAssets')],
    [String(state.installers.length), t('summaryInstallers')],
    [state.release ? state.release.version : '-', t('summaryLatestClient')],
  ].map(([val, label]) => `
    <div class="summary-card">
      <strong class="tabular">${escapeHtml(val)}</strong>
      <div class="meta">${escapeHtml(label)}</div>
    </div>
  `).join('');

  const schedHost = document.getElementById('scheduleList');
  if (schedHost) {
    schedHost.innerHTML = state.schedules.length
      ? state.schedules.map((rule) => `
        <div class="source-row">
          <div class="row-body">
            <strong>${escapeHtml(rule.name)} · <span class="mono">${escapeHtml(rule.startTime)}-${escapeHtml(rule.endTime)}</span></strong>
            <div class="meta">${escapeHtml(rule.targetType)}${rule.targetId ? ` (${escapeHtml(rule.targetId)})` : ''} · ${escapeHtml(rule.action === 'standby' ? t('scheduleStandby') : t('schedulePlaylist'))}</div>
          </div>
          <button type="button" class="btn btn-danger" data-action="delete-schedule" data-schedule-id="${escapeHtml(rule.id)}">×</button>
        </div>
      `).join('')
      : `<div class="empty-state">${escapeHtml(t('scheduleEmpty'))}</div>`;
  }
}

/* Dual-Column Playlist Composer Drawer */
function updateApplyButton() {
  const btn = document.getElementById('applyConfigButton');
  if (!btn) return;
  btn.disabled = state.dispatchInFlight;
  btn.textContent = state.dispatchInFlight
    ? t('applyConfigPending')
    : t('applyConfig', state.configTargetIds.length);
}

function renderDrawerTargets() {
  const names = state.devices
    .filter((d) => state.configTargetIds.includes(d.machineId))
    .map((d) => d.deviceName || d.machineId);
  document.getElementById('configTargetText').textContent = names.length
    ? t('configTarget', names)
    : t('configTargetNone');
  updateApplyButton();
}

function renderDrawerSources() {
  const host = document.getElementById('drawerSourceList');
  const q = state.drawerSearch.trim().toLowerCase();
  const dirs = (state.drawerAssetListing.directories || []).filter((d) => !q || d.name.toLowerCase().includes(q));
  const files = (state.drawerAssetListing.files || []).filter((f) => !q || (f.name || f.fileName).toLowerCase().includes(q));

  const dirRows = dirs.map((d) => `
    <div class="source-row">
      <div class="mini-thumb">DIR</div>
      <div class="row-body">
        <strong>${escapeHtml(d.name)}</strong>
        <div class="meta">${escapeHtml(d.path)}</div>
      </div>
      <button type="button" class="btn" data-action="drawer-open-dir" data-dir="${escapeHtml(d.path)}">${escapeHtml(t('open'))}</button>
      <button type="button" class="btn btn-primary" data-action="drawer-add-folder" data-dir="${escapeHtml(d.path)}">+</button>
    </div>
  `);

  const fileRows = files.map((f) => {
    const thumb = f.type === 'image'
      ? `<img class="mini-thumb" src="${escapeHtml(f.src)}" alt="">`
      : `<div class="mini-thumb">${escapeHtml(f.type.slice(0, 3).toUpperCase())}</div>`;
    return `
      <div class="source-row">
        ${thumb}
        <div class="row-body">
          <strong>${escapeHtml(f.name || f.fileName)}</strong>
          <div class="meta tabular">${escapeHtml(f.type)} · ${escapeHtml(formatFileSize(f.size))}</div>
        </div>
        <button type="button" class="btn btn-primary" data-action="drawer-add-asset" data-file="${escapeHtml(f.fileName)}">+</button>
      </div>
    `;
  });

  const parentBtn = state.drawerAssetListing.parentDir !== null
    ? `<button type="button" class="btn" style="justify-self:start;" data-action="drawer-open-dir" data-dir="${escapeHtml(state.drawerAssetListing.parentDir || '')}">← ${escapeHtml(t('goParent'))}</button>`
    : '';

  const content = [...dirRows, ...fileRows].join('');
  host.innerHTML = parentBtn + (content || `<div class="empty-state">${escapeHtml(t('emptyAssets'))}</div>`);
}

function renderDrawerTimeline() {
  const host = document.getElementById('playlistItems');
  const items = state.playlistDraft.items || [];
  document.getElementById('playlistMode').value = state.playlistDraft.mode || 'loop';

  const mutate = () => {
    if (!items.length) {
      host.innerHTML = `<div class="empty-state">${escapeHtml(t('emptyPlaylist'))}</div>`;
      return;
    }

    host.innerHTML = items.map((item, idx) => {
      const assetPath = item.path || item.fileName || '';
      const isFolder = item.type === 'folder';
      const meta = isFolder ? null : state.drawerCatalog.find((a) => a.fileName === assetPath);
      const isVideo = meta?.type === 'video';
      const thumb = isFolder
        ? '<div class="mini-thumb">DIR</div>'
        : meta?.type === 'image'
          ? `<img class="mini-thumb" src="${escapeHtml(meta.src)}" alt="">`
          : `<div class="mini-thumb">${escapeHtml((meta?.type || 'FIL').slice(0, 3).toUpperCase())}</div>`;
      const sec = Math.max(1, Math.round(Number(item.durationMs || 5000) / 1000));

      return `
        <div class="timeline-row" draggable="true" data-timeline-index="${idx}" data-flip-key="tl-${idx}-${escapeHtml(assetPath)}">
          <span class="drag-handle" aria-hidden="true">⋮⋮</span>
          ${thumb}
          <div class="row-body">
            <strong>${escapeHtml(assetPath.split('/').pop() || assetPath)}</strong>
            <div class="meta">${escapeHtml(assetPath)}</div>
          </div>
          ${isFolder ? `
            <select class="select" style="width:94px;min-height:30px;padding:2px 6px;" data-action="tl-folder-mode" data-index="${idx}">
              <option value="sequence" ${item.folderPlayMode !== 'random' ? 'selected' : ''}>Seq</option>
              <option value="random" ${item.folderPlayMode === 'random' ? 'selected' : ''}>Rand</option>
            </select>
          ` : ''}
          ${!isVideo ? `<input type="number" min="1" step="1" class="duration-input tabular" data-action="tl-duration" data-index="${idx}" value="${sec}">` : '<span class="meta">Video</span>'}
          <button type="button" class="btn btn-icon" data-action="tl-move" data-delta="-1" data-index="${idx}" aria-label="Up">↑</button>
          <button type="button" class="btn btn-icon" data-action="tl-move" data-delta="1" data-index="${idx}" aria-label="Down">↓</button>
          <button type="button" class="btn btn-icon btn-danger" data-action="tl-remove" data-index="${idx}" aria-label="Remove">×</button>
        </div>
      `;
    }).join('');
  };

  flipElements(host, '[data-flip-key]', mutate);
}

async function openConfigDrawer(machineIds, preloadTemplate = false) {
  state.configTargetIds = Array.from(new Set(machineIds.filter(Boolean)));
  renderDrawerTargets();
  document.getElementById('drawerBackdrop').classList.add('open');
  document.getElementById('configDrawer').classList.add('open');

  const [listing, catalog] = await Promise.all([
    api.request(`/api/assets?dir=${encodeURIComponent(state.drawerAssetListing.currentDir || '')}`),
    api.request('/api/assets?flat=1'),
  ]);
  state.drawerAssetListing = listing || { currentDir: '', parentDir: null, directories: [], files: [] };
  state.drawerCatalog = Array.isArray(catalog) ? catalog : [];
  renderDrawerSources();

  const targetId = preloadTemplate ? '' : (state.configTargetIds.length === 1 ? state.configTargetIds[0] : '');
  const loaded = await api.request(`/api/playlist${targetId ? `?machineId=${encodeURIComponent(targetId)}` : ''}`);
  state.playlistDraft = {
    mode: loaded?.mode || 'loop',
    items: Array.isArray(loaded?.items) ? loaded.items : [],
  };
  renderDrawerTimeline();
}

function closeConfigDrawer() {
  document.getElementById('drawerBackdrop').classList.remove('open');
  document.getElementById('configDrawer').classList.remove('open');
  state.configTargetIds = [];
}

/* Lightbox Preview */
function openLightbox(index) {
  if (index < 0 || index >= state.previewList.length) return;
  state.previewIndex = index;
  const asset = state.previewList[index];
  document.getElementById('previewTitle').textContent = asset.name || asset.fileName;
  document.getElementById('previewMeta').textContent = `${asset.type.toUpperCase()} · ${formatFileSize(asset.size)}`;
  const stage = document.getElementById('previewStage');
  if (asset.type === 'image') {
    stage.innerHTML = `<img src="${escapeHtml(asset.src)}" alt="${escapeHtml(asset.name)}">`;
  } else if (asset.type === 'video') {
    stage.innerHTML = `<video src="${escapeHtml(asset.src)}" controls autoplay playsinline></video>`;
  } else {
    stage.innerHTML = `<div class="meta" style="color:#fff;">${escapeHtml(asset.fileName)}</div>`;
  }
  document.getElementById('modalBackdrop').classList.add('open');
  document.getElementById('previewModal').classList.add('open');
}

function closeLightbox() {
  document.getElementById('previewModal').classList.remove('open');
  document.getElementById('modalBackdrop').classList.remove('open');
  document.getElementById('previewStage').innerHTML = '';
  state.previewIndex = -1;
}

/* Instant 0ms Ctrl+K Command Palette */
function renderCommandPalette() {
  const q = document.getElementById('cmdInput').value.trim().toLowerCase();
  const commands = [
    { label: t('navDevicesLabel'), hint: 'View', run: () => switchView('devices') },
    { label: t('navAssetsLabel'), hint: 'View', run: () => switchView('assets') },
    { label: t('navInstallersLabel'), hint: 'View', run: () => switchView('installers') },
    { label: t('navStatusLabel'), hint: 'View', run: () => switchView('status') },
    { label: t('selectApproved'), hint: 'Action', run: () => { state.selectedDeviceIds = new Set(state.devices.filter((d) => d.approved).map((d) => d.machineId)); renderSelectionSummary(); renderDevices(); } },
    { label: t('exportDiagnostics'), hint: 'Action', run: () => exportDiagnostics() },
    ...state.devices.map((d) => ({
      label: `${t('configure')}: ${d.deviceName || d.machineId}`,
      hint: d.ip || d.machineId,
      run: () => openConfigDrawer([d.machineId]),
    })),
  ].filter((c) => !q || `${c.label} ${c.hint}`.toLowerCase().includes(q));

  const list = document.getElementById('cmdList');
  list.innerHTML = commands.slice(0, 10).map((c, idx) => `
    <button type="button" class="cmd-item" data-cmd-index="${idx}">
      <span>${escapeHtml(c.label)}</span>
      <span class="meta mono">${escapeHtml(c.hint)}</span>
    </button>
  `).join('');
  state.__cmdItems = commands.slice(0, 10);
}

function openCommandPalette() {
  document.getElementById('cmdInput').value = '';
  renderCommandPalette();
  document.getElementById('modalBackdrop').classList.add('open');
  document.getElementById('commandPalette').classList.add('open');
  document.getElementById('cmdInput').focus();
}

function closeCommandPalette() {
  document.getElementById('commandPalette').classList.remove('open');
  document.getElementById('modalBackdrop').classList.remove('open');
}

/* Data Refresh */
async function refreshAll(forceHeavy = true) {
  const [status, devices] = await Promise.all([
    api.request('/api/status'),
    api.request('/api/devices'),
  ]);
  state.status = status || state.status;
  state.devices = Array.isArray(devices) ? devices : [];
  state.lastTopologySig = buildTopologySignature(state.devices);

  if (forceHeavy || state.activeView !== 'devices') {
    const [listing, flatCatalog, installers, release, schedules] = await Promise.all([
      api.request(`/api/assets?dir=${encodeURIComponent(state.currentAssetDir || '')}`),
      api.request('/api/assets?flat=1'),
      api.request('/api/installers'),
      api.request('/api/client-release/latest').catch(() => null),
      api.request('/api/schedules').catch(() => []),
    ]);
    state.currentAssetListing = listing || { currentDir: '', parentDir: null, directories: [], files: [] };
    state.drawerCatalog = Array.isArray(flatCatalog) ? flatCatalog : [];
    state.installers = Array.isArray(installers) ? installers : [];
    state.release = release;
    state.schedules = Array.isArray(schedules) ? schedules : [];
    renderAssets();
    renderInstallersAndStatus();
  }

  renderSidebarStatus();
  renderTransferRadar();
  renderSelectionSummary();
  renderDevices();
}

async function refreshDevicesReconcile() {
  const devices = await api.request('/api/devices');
  const next = Array.isArray(devices) ? devices : [];
  const nextSig = buildTopologySignature(next);
  state.devices = next;
  if (nextSig !== state.lastTopologySig) {
    state.lastTopologySig = nextSig;
    renderDevices();
  } else {
    for (const d of next) patchDeviceCardInPlace(d.machineId);
  }
  renderTransferRadar();
  renderSidebarStatus();
}

async function exportDiagnostics(machineId = null) {
  state.diagnosticsExportInFlight = true;
  try {
    const res = await api.request('/api/diagnostics/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(machineId ? { machineId } : {}),
    });
    state.latestDiagnosticsExportPath = res.zipPath || res.snapshotPath || '';
    document.getElementById('diagnosticsExportMeta').textContent = state.latestDiagnosticsExportPath || '-';
    showToast(t('exportDiagnosticsDone', state.latestDiagnosticsExportPath), 'ok');
  } finally {
    state.diagnosticsExportInFlight = false;
  }
}

function renderAssetSelection() {
  const f1 = Array.from(document.getElementById('assetFile')?.files || []);
  const f2 = Array.from(document.getElementById('assetFolder')?.files || []);
  const files = [...f1, ...f2];
  document.getElementById('assetSelectionTitle').textContent = t('selectedAssets', files.length);
}

/* Event Delegation & Boot */
function closeAllOverflowMenus() {
  for (const menu of document.querySelectorAll('.overflow-menu')) {
    menu.hidden = true;
  }
}

document.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action], [data-view], [data-lang], [data-status-filter], [data-asset-type], [data-cmd-index]');
  if (!event.target.closest('.device-actions')) {
    closeAllOverflowMenus();
  }
  if (!target) return;

  try {
    if (target.dataset.view) {
      switchView(target.dataset.view);
      return;
    }
    if (target.dataset.lang) {
      state.lang = target.dataset.lang;
      window.localStorage.setItem('ad_admin_lang', state.lang);
      applyLanguage();
      renderDevices();
      renderAssets();
      renderInstallersAndStatus();
      return;
    }
    if (target.dataset.statusFilter) {
      state.statusFilter = target.dataset.statusFilter;
      for (const b of document.querySelectorAll('[data-status-filter]')) {
        b.classList.toggle('active', b.dataset.statusFilter === state.statusFilter);
      }
      renderDevices();
      return;
    }
    if (target.dataset.assetType) {
      state.assetTypeFilter = target.dataset.assetType;
      for (const b of document.querySelectorAll('[data-asset-type]')) {
        b.classList.toggle('active', b.dataset.assetType === state.assetTypeFilter);
      }
      renderAssets();
      return;
    }
    if (target.dataset.cmdIndex !== undefined) {
      const cmd = state.__cmdItems?.[Number(target.dataset.cmdIndex)];
      closeCommandPalette();
      await cmd?.run();
      return;
    }

    const action = target.dataset.action;
    const machineId = target.dataset.machineId;

    if (action === 'toggle-menu') {
      const menu = document.querySelector(`.overflow-menu[data-menu-for="${CSS.escape(machineId)}"]`);
      const wasHidden = menu ? menu.hidden : true;
      closeAllOverflowMenus();
      if (menu) menu.hidden = !wasHidden;
      return;
    }
    if (action === 'open-config') {
      await openConfigDrawer([machineId]);
      return;
    }
    if (action === 'approve') {
      const code = await openPromptModal({ title: t('promptPairingTitle'), label: t('promptPairingLabel'), placeholder: '6 digits' });
      if (!code) return;
      await api.request('/api/pair/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ machineId, pairingCode: code.trim() }) });
      showToast(t('approvedState'), 'ok');
      await refreshAll(false);
      return;
    }
    if (action === 'cmd') {
      const cmd = target.dataset.cmd;
      const data = cmd === 'CHECK_ENV' ? { softwareName: 'VLC' } : {};
      await api.request('/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ machineId, command: cmd, data }) });
      showToast(`${cmd} OK`, 'ok');
      return;
    }
    if (action === 'install-first') {
      const first = state.installers[0];
      if (!first) throw new Error(t('errorNoMsi'));
      await api.request('/api/installers/dispatch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ machineId, fileName: first.fileName }) });
      showToast(first.fileName, 'ok');
      return;
    }
    if (action === 'push-update') {
      await api.request('/api/client-release/dispatch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ machineId }) });
      showToast(t('pushUpdate'), 'ok');
      return;
    }
    if (action === 'export-device-diag') {
      await exportDiagnostics(machineId);
      return;
    }
    if (action === 'edit-groups') {
      const dev = state.devices.find((d) => d.machineId === machineId);
      const current = Array.isArray(dev?.groups) ? dev.groups.join(', ') : '';
      const input = await openPromptModal({ title: t('promptGroupsTitle'), label: t('promptGroupsLabel'), defaultValue: current });
      if (input === null) return;
      await api.request('/api/devices/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ machineId, groups: input }),
      });
      await refreshAll(false);
      return;
    }
    if (action === 'delete-schedule') {
      await api.request(`/api/schedules/${encodeURIComponent(target.dataset.scheduleId)}`, { method: 'DELETE' });
      await refreshAll(true);
      return;
    }
    if (action === 'quit-client') {
      const ok = await openConfirmModal(t('confirmQuitClient'), { danger: true });
      if (!ok) return;
      await api.request('/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ machineId, command: 'QUIT_CLIENT', data: {} }) });
      showToast(t('quitClient'), 'ok');
      return;
    }
    if (action === 'unbind') {
      const ok = await openConfirmModal(t('confirmUnbindClient'), { danger: true });
      if (!ok) return;
      await api.request('/api/pair/unbind', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ machineId }) });
      state.selectedDeviceIds.delete(machineId);
      await refreshAll(false);
      return;
    }
    if (action === 'open-dir') {
      state.currentAssetDir = target.dataset.dir || '';
      await refreshAll(true);
      return;
    }
    if (action === 'drawer-open-dir') {
      const listing = await api.request(`/api/assets?dir=${encodeURIComponent(target.dataset.dir || '')}`);
      state.drawerAssetListing = listing || { currentDir: '', parentDir: null, directories: [], files: [] };
      renderDrawerSources();
      return;
    }
    if (action === 'drawer-add-asset' || action === 'add-asset-to-playlist') {
      const file = target.dataset.file;
      const meta = state.drawerCatalog.find((a) => a.fileName === file);
      state.playlistDraft.items.push(meta?.type === 'video' ? { path: file } : { path: file, durationMs: 5000 });
      if (action === 'add-asset-to-playlist') {
        await openConfigDrawer(Array.from(state.selectedDeviceIds));
      } else {
        renderDrawerTimeline();
      }
      return;
    }
    if (action === 'drawer-add-folder' || action === 'add-folder-to-playlist') {
      const dir = target.dataset.dir;
      state.playlistDraft.items.push({ path: dir, type: 'folder', durationMs: 5000, folderPlayMode: 'sequence' });
      if (action === 'add-folder-to-playlist') {
        await openConfigDrawer(Array.from(state.selectedDeviceIds));
      } else {
        renderDrawerTimeline();
      }
      return;
    }
    if (action === 'tl-move') {
      const idx = Number(target.dataset.index);
      const delta = Number(target.dataset.delta);
      const next = idx + delta;
      if (next < 0 || next >= state.playlistDraft.items.length) return;
      const [moved] = state.playlistDraft.items.splice(idx, 1);
      state.playlistDraft.items.splice(next, 0, moved);
      renderDrawerTimeline();
      return;
    }
    if (action === 'tl-remove') {
      state.playlistDraft.items.splice(Number(target.dataset.index), 1);
      renderDrawerTimeline();
      return;
    }
    if (action === 'preview-asset') {
      openLightbox(Number(target.dataset.index));
      return;
    }
    if (action === 'delete-asset') {
      await api.request(`/api/assets?path=${encodeURIComponent(target.dataset.file)}`, { method: 'DELETE' });
      await refreshAll(true);
      return;
    }
    if (action === 'delete-folder') {
      const ok = await openConfirmModal(t('confirmDeleteFolder'), { danger: true });
      if (!ok) return;
      await api.request(`/api/assets/folders?path=${encodeURIComponent(target.dataset.dir)}`, { method: 'DELETE' });
      await refreshAll(true);
    }
  } catch (err) {
    showToast(err.message || String(err), 'error');
  }
});

document.addEventListener('change', (event) => {
  const target = event.target;
  if (target.dataset.action === 'toggle-select') {
    const id = target.dataset.machineId;
    if (target.checked) state.selectedDeviceIds.add(id);
    else state.selectedDeviceIds.delete(id);
    renderSelectionSummary();
    const card = document.querySelector(`.device-card[data-machine-id="${CSS.escape(id)}"]`);
    card?.classList.toggle('is-selected', target.checked);
  } else if (target.dataset.action === 'tl-duration') {
    const idx = Number(target.dataset.index);
    const item = state.playlistDraft.items[idx];
    if (item) item.durationMs = Math.max(1, Number(target.value || 5)) * 1000;
  } else if (target.dataset.action === 'tl-folder-mode') {
    const idx = Number(target.dataset.index);
    const item = state.playlistDraft.items[idx];
    if (item) item.folderPlayMode = target.value === 'random' ? 'random' : 'sequence';
  }
});

/* Drag & Drop Reorder in Playlist Timeline */
document.getElementById('playlistItems').addEventListener('dragstart', (e) => {
  const row = e.target.closest('[data-timeline-index]');
  if (!row) return;
  state.dragIndex = Number(row.dataset.timelineIndex);
  row.classList.add('dragging');
});

document.getElementById('playlistItems').addEventListener('dragend', (e) => {
  e.target.closest('[data-timeline-index]')?.classList.remove('dragging');
  state.dragIndex = -1;
});

document.getElementById('playlistItems').addEventListener('dragover', (e) => {
  e.preventDefault();
});

document.getElementById('playlistItems').addEventListener('drop', (e) => {
  e.preventDefault();
  const row = e.target.closest('[data-timeline-index]');
  if (!row || state.dragIndex < 0) return;
  const targetIdx = Number(row.dataset.timelineIndex);
  if (targetIdx === state.dragIndex) return;
  const [moved] = state.playlistDraft.items.splice(state.dragIndex, 1);
  state.playlistDraft.items.splice(targetIdx, 0, moved);
  state.dragIndex = -1;
  renderDrawerTimeline();
});

/* Static Control Bindings */
document.getElementById('deviceSearchInput').addEventListener('input', (e) => {
  state.deviceSearch = e.target.value;
  renderDevices();
});
document.getElementById('assetSearchInput').addEventListener('input', (e) => {
  state.assetSearch = e.target.value;
  renderAssets();
});
document.getElementById('drawerAssetSearch').addEventListener('input', (e) => {
  state.drawerSearch = e.target.value;
  renderDrawerSources();
});
document.getElementById('playlistMode').addEventListener('change', (e) => {
  state.playlistDraft.mode = e.target.value;
});
document.getElementById('viewCardsBtn').addEventListener('click', () => {
  state.deviceViewMode = 'cards';
  window.localStorage.setItem('ad_device_view_mode', 'cards');
  renderDevices();
});
document.getElementById('viewTableBtn').addEventListener('click', () => {
  state.deviceViewMode = 'table';
  window.localStorage.setItem('ad_device_view_mode', 'table');
  renderDevices();
});
document.getElementById('selectApprovedButton').addEventListener('click', () => {
  state.selectedDeviceIds = new Set(state.devices.filter((d) => d.approved).map((d) => d.machineId));
  renderSelectionSummary();
  renderDevices();
});
document.getElementById('clearSelectedButton').addEventListener('click', () => {
  state.selectedDeviceIds.clear();
  renderSelectionSummary();
  renderDevices();
});
document.getElementById('batchConfigButton').addEventListener('click', () => {
  openConfigDrawer(Array.from(state.selectedDeviceIds)).catch((e) => showToast(e.message, 'error'));
});
document.getElementById('drawerCloseButton').addEventListener('click', closeConfigDrawer);
document.getElementById('drawerBackdrop').addEventListener('click', closeConfigDrawer);
document.getElementById('loadTemplateButton').addEventListener('click', () => {
  openConfigDrawer(state.configTargetIds, true).catch((e) => showToast(e.message, 'error'));
});
document.getElementById('applyConfigButton').addEventListener('click', async () => {
  try {
    if (!state.configTargetIds.length) throw new Error(t('errorNoTargets'));
    if (!state.playlistDraft.items.length) throw new Error(t('errorAtLeastOne'));
    state.dispatchInFlight = true;
    updateApplyButton();
    const payload = { mode: state.playlistDraft.mode, items: state.playlistDraft.items };
    if (state.configTargetIds.length === 1) {
      await api.request('/api/playlist/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ machineId: state.configTargetIds[0], ...payload }),
      });
    } else {
      await api.request('/api/playlist/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ machineIds: state.configTargetIds, ...payload }),
      });
    }
    showToast(t('applyConfigDone'), 'ok');
    await refreshAll(false);
  } catch (err) {
    showToast(err.message || String(err), 'error');
  } finally {
    state.dispatchInFlight = false;
    updateApplyButton();
  }
});

document.getElementById('refreshButton').addEventListener('click', () => refreshAll(true).catch((e) => showToast(e.message, 'error')));
document.getElementById('exportDiagnosticsButton').addEventListener('click', () => exportDiagnostics().catch((e) => showToast(e.message, 'error')));
document.getElementById('openDiagnosticsFolderButton').addEventListener('click', () => api.request('/api/diagnostics/open-latest', { method: 'POST' }).catch((e) => showToast(e.message, 'error')));
document.getElementById('copyDiagnosticsPathButton').addEventListener('click', async () => {
  if (!state.latestDiagnosticsExportPath) return;
  await navigator.clipboard.writeText(state.latestDiagnosticsExportPath);
  showToast(t('copyDiagnosticsPathDone'), 'ok');
});

document.getElementById('assetBackButton').addEventListener('click', () => {
  if (state.currentAssetListing.parentDir === null) return;
  state.currentAssetDir = state.currentAssetListing.parentDir || '';
  refreshAll(true).catch((e) => showToast(e.message, 'error'));
});
document.getElementById('assetNewFolderButton').addEventListener('click', async () => {
  const name = await openPromptModal({ title: t('promptFolderTitle'), label: t('promptFolderLabel') });
  if (!name) return;
  await api.request('/api/assets/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: [state.currentAssetDir, name.trim()].filter(Boolean).join('/') }),
  });
  await refreshAll(true);
});
document.getElementById('chooseAssetFileButton').addEventListener('click', () => document.getElementById('assetFile').click());
document.getElementById('chooseAssetFolderButton').addEventListener('click', () => document.getElementById('assetFolder').click());
document.getElementById('assetFile').addEventListener('change', renderAssetSelection);
document.getElementById('assetFolder').addEventListener('change', renderAssetSelection);
document.getElementById('uploadAssetButton').addEventListener('click', async () => {
  try {
    const f1 = document.getElementById('assetFile');
    const f2 = document.getElementById('assetFolder');
    const files = [...Array.from(f1.files || []), ...Array.from(f2.files || [])];
    if (!files.length) return;
    const fd = new FormData();
    for (const f of files) {
      fd.append('files', f);
      fd.append('relativePath', f.webkitRelativePath || f.name);
    }
    fd.append('baseDir', state.currentAssetDir);
    await api.uploadFormData('/api/assets/upload', fd);
    f1.value = '';
    f2.value = '';
    renderAssetSelection();
    await refreshAll(true);
    showToast('Uploaded', 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

const dropzone = document.getElementById('assetDropzone');
['dragenter', 'dragover'].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add('active'); }));
['dragleave', 'drop'].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove('active'); }));
dropzone.addEventListener('drop', (e) => {
  if (e.dataTransfer?.files?.length) {
    document.getElementById('assetFile').files = e.dataTransfer.files;
    renderAssetSelection();
  }
});

for (const [id, mode] of [['assetViewLargeButton', 'large'], ['assetViewThumbButton', 'thumb'], ['assetViewListButton', 'list']]) {
  document.getElementById(id).addEventListener('click', () => {
    state.assetViewMode = mode;
    window.localStorage.setItem('ad_asset_view_mode', mode);
    renderAssets();
  });
}

document.getElementById('uploadInstallerButton').addEventListener('click', async () => {
  try {
    const input = document.getElementById('installerFile');
    if (!input.files?.length) return;
    const fd = new FormData();
    fd.append('file', input.files[0]);
    await api.uploadFormData('/api/installers/upload', fd);
    input.value = '';
    await refreshAll(true);
    showToast('MSI uploaded', 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.getElementById('confirmModalOk').addEventListener('click', () => closeConfirmModal(true));
document.getElementById('confirmModalCancel').addEventListener('click', () => closeConfirmModal(false));
document.getElementById('promptModalOk').addEventListener('click', () => closePromptModal(document.getElementById('promptModalInput').value));
document.getElementById('promptModalCancel').addEventListener('click', () => closePromptModal(null));
document.getElementById('previewCloseButton').addEventListener('click', closeLightbox);
document.getElementById('cmdTrigger').addEventListener('click', openCommandPalette);
document.getElementById('cmdInput').addEventListener('input', renderCommandPalette);
document.getElementById('exportClientEnvButton').addEventListener('click', async () => {
  try {
    const res = await api.request('/api/client-config/export');
    const blob = new Blob([res.envText || ''], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'client.env';
    link.click();
    URL.revokeObjectURL(url);
    showToast('client.env exported', 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  }
});
document.getElementById('scheduleForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const action = document.getElementById('scheduleAction').value;
    await api.request('/api/schedules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: document.getElementById('scheduleNameInput').value.trim(),
        targetType: document.getElementById('scheduleTargetType').value,
        targetId: document.getElementById('scheduleTargetId').value.trim(),
        startTime: document.getElementById('scheduleStartTime').value,
        endTime: document.getElementById('scheduleEndTime').value,
        action,
        items: action === 'playlist' ? state.playlistDraft.items : [],
      }),
    });
    document.getElementById('scheduleNameInput').value = '';
    await refreshAll(true);
    showToast('Schedule saved', 'ok');
  } catch (err) {
    showToast(err.message, 'error');
  }
});
document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api.login(document.getElementById('loginTokenInput').value.trim());
    closeLoginOverlay();
    await refreshAll(true);
    api.connectWebSocket();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    const palette = document.getElementById('commandPalette');
    if (palette.classList.contains('open')) closeCommandPalette();
    else openCommandPalette();
    return;
  }
  if (e.key === 'Escape') {
    closeCommandPalette();
    closeLightbox();
    closeConfirmModal(false);
    closePromptModal(null);
    return;
  }
  if (state.previewIndex >= 0) {
    if (e.key === 'ArrowRight') openLightbox((state.previewIndex + 1) % state.previewList.length);
    if (e.key === 'ArrowLeft') openLightbox((state.previewIndex - 1 + state.previewList.length) % state.previewList.length);
  }
});

/* Boot */
async function boot() {
  applyLanguage();
  try {
    const session = await api.checkSession();
    if (!session.authenticated) {
      openLoginOverlay();
      return;
    }
    await refreshAll(true);
    api.connectWebSocket();
    window.setInterval(() => {
      refreshDevicesReconcile().catch(() => {});
    }, 15000);
  } catch (err) {
    showToast(err.message || String(err), 'error');
  }
}

boot();
