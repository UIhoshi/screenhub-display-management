export function createApiClient({ onUnauthorized, onDevicePatch, onWsStateChange }) {
  let adminSocket = null;
  let reconnectTimer = null;

  function getTokenHeader() {
    const token = typeof window.__AD_ADMIN_TOKEN__ === 'string' ? window.__AD_ADMIN_TOKEN__.trim() : '';
    return token ? { 'x-admin-token': token } : {};
  }

  async function request(path, options = {}) {
    const response = await fetch(path, {
      cache: 'no-store',
      credentials: 'same-origin',
      ...options,
      headers: {
        'Cache-Control': 'no-store',
        Pragma: 'no-cache',
        ...getTokenHeader(),
        ...(options.headers || {}),
      },
    });
    const raw = await response.text();
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch (_err) {
      body = null;
    }
    if (response.status === 401) {
      onUnauthorized?.();
      throw new Error(body?.error || 'Unauthorized');
    }
    if (!response.ok) {
      throw new Error(body?.error || `Request failed (${response.status})`);
    }
    return body;
  }

  async function uploadFormData(path, formData) {
    const response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      body: formData,
      headers: {
        ...getTokenHeader(),
      },
    });
    const body = await response.json().catch(() => null);
    if (response.status === 401) {
      onUnauthorized?.();
      throw new Error(body?.error || 'Unauthorized');
    }
    if (!response.ok) {
      throw new Error(body?.error || 'Upload failed');
    }
    return body;
  }

  async function checkSession() {
    const response = await fetch('/api/auth/session', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { ...getTokenHeader() },
    });
    return response.json();
  }

  async function login(adminToken) {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adminToken }),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(body?.error || 'Invalid admin token');
    }
    return body;
  }

  function connectWebSocket() {
    if (reconnectTimer) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (adminSocket) {
      try {
        adminSocket.close();
      } catch (_err) {}
    }

    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const wsPort = window.location.port === '3000' || !window.location.port ? '3001' : window.location.port;
    const socket = new WebSocket(`${scheme}://${window.location.hostname}:${wsPort}`);
    adminSocket = socket;

    socket.addEventListener('open', () => {
      const token = typeof window.__AD_ADMIN_TOKEN__ === 'string' ? window.__AD_ADMIN_TOKEN__.trim() : '';
      socket.send(JSON.stringify({ type: 'REGISTER_ADMIN', adminToken: token || undefined }));
    });

    socket.addEventListener('message', (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload.type === 'ADMIN_AUTH_OK') {
          onWsStateChange?.(true);
        } else if (payload.type === 'ADMIN_AUTH_REJECTED') {
          onWsStateChange?.(false);
          onUnauthorized?.();
        } else if (payload.type === 'DEVICE_PATCH' && payload.machineId && payload.patch) {
          onDevicePatch?.(payload.machineId, payload.patch);
        }
      } catch (_err) {}
    });

    socket.addEventListener('close', () => {
      if (adminSocket === socket) {
        adminSocket = null;
        onWsStateChange?.(false);
        reconnectTimer = window.setTimeout(connectWebSocket, 2500);
      }
    });

    socket.addEventListener('error', () => {
      try {
        socket.close();
      } catch (_err) {}
    });
  }

  return {
    request,
    uploadFormData,
    checkSession,
    login,
    connectWebSocket,
  };
}
