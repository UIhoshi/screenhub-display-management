(function attachLocales(global) {
  const ns = (global.ScreenHubClient = global.ScreenHubClient || {});

  const locales = {
    en: {
      appTitle: 'ScreenHub Client Player',
      readyToPair: 'READY TO PAIR',
      searchingServer: 'SEARCHING SERVER',
      waitingPlaylist: 'CONNECTED · STANDBY',
      opsOverlayTitle: 'On-Site Ops Overlay',
      autoDiscovery: 'Auto Discovery',
      fixedIp: 'Fixed IP',
      serverAddressPlaceholder: '192.168.10.10:3000',
      saveServerAddress: 'Save',
      testServer: 'Test',
      chooseFolder: 'Media Folder',
      exportDiagnostics: 'Export Support Pack',
      exportDiagnosticsBusy: 'Exporting...',
      openDiagnosticsFolder: 'Open Folder',
      copyDiagnosticsPath: 'Copy Path',
      copyDiagnosticsPathDone: 'Path copied',
      exportDiagnosticsDone: (p) => `Support pack exported: ${p}`,
      quit: 'Exit',
      menu: 'Menu',
      pipeLan: 'LAN',
      pipeDiscovery: 'Discovery',
      pipeApproval: 'Approval',
      pipeWs: 'WebSocket',
      pipePlaylist: 'Playlist',
      probeOk: 'Reachable',
      probeFail: 'Unreachable',
      probeEmpty: 'No server tested yet.',
      diskLabel: 'Local Media',
    },
    zh: {
      appTitle: 'ScreenHub 播放器客户端',
      readyToPair: '等待配对审批',
      searchingServer: '正在搜索服务端',
      waitingPlaylist: '已连接 · 待机中',
      opsOverlayTitle: '现场运维浮层',
      autoDiscovery: '自动发现',
      fixedIp: '固定 IP',
      serverAddressPlaceholder: '192.168.10.10:3000',
      saveServerAddress: '保存',
      testServer: '测试',
      chooseFolder: '素材目录',
      exportDiagnostics: '导出支持包',
      exportDiagnosticsBusy: '导出中...',
      openDiagnosticsFolder: '打开目录',
      copyDiagnosticsPath: '复制路径',
      copyDiagnosticsPathDone: '路径已复制',
      exportDiagnosticsDone: (p) => `诊断已导出：${p}`,
      quit: '退出',
      menu: '菜单',
      pipeLan: '局域网',
      pipeDiscovery: '服务发现',
      pipeApproval: '配对审批',
      pipeWs: '长连接',
      pipePlaylist: '播放单',
      probeOk: '服务端可达',
      probeFail: '服务端不可达',
      probeEmpty: '尚未测试服务器。',
      diskLabel: '本地存储',
    },
    ja: {
      appTitle: 'ScreenHub クライアント',
      readyToPair: 'ペアリング待機中',
      searchingServer: 'サーバー検索中',
      waitingPlaylist: '接続済み・待機中',
      opsOverlayTitle: '現場運用オーバーレイ',
      autoDiscovery: '自動検出',
      fixedIp: '固定 IP',
      serverAddressPlaceholder: '192.168.10.10:3000',
      saveServerAddress: '保存',
      testServer: 'テスト',
      chooseFolder: '素材フォルダー',
      exportDiagnostics: 'サポート出力',
      exportDiagnosticsBusy: '出力中...',
      openDiagnosticsFolder: 'フォルダーを開く',
      copyDiagnosticsPath: 'パスをコピー',
      copyDiagnosticsPathDone: 'コピーしました',
      exportDiagnosticsDone: (p) => `診断を出力: ${p}`,
      quit: '終了',
      menu: 'メニュー',
      pipeLan: 'LAN',
      pipeDiscovery: '検出',
      pipeApproval: '承認',
      pipeWs: 'WebSocket',
      pipePlaylist: 'プレイリスト',
      probeOk: '到達可能',
      probeFail: '到達不可',
      probeEmpty: '未テスト',
      diskLabel: 'ローカル容量',
    },
  };

  function resolveLanguage() {
    const stored = global.localStorage.getItem('ad_client_lang');
    if (stored && locales[stored]) return stored;
    const sys = String(global.navigator.language || '').toLowerCase();
    if (sys.includes('zh')) return 'zh';
    if (sys.includes('ja')) return 'ja';
    return 'en';
  }

  ns.locales = locales;
  ns.resolveLanguage = resolveLanguage;
  ns.createTranslator = (getLang) => (key, ...args) => {
    const lang = getLang();
    const val = locales[lang]?.[key] ?? locales.en[key] ?? key;
    return typeof val === 'function' ? val(...args) : val;
  };
})(window);
