function registerPlaylistRoutes(server, options) {
  const { app } = options;

  app.get('/api/playlist', (req, res) => {
    res.json(server.getResolvedPlaylist(req.query.machineId));
  });

  app.post('/api/playlist/demo', (req, res) => {
    server.savePlaylist({
      updatedAt: new Date().toISOString(),
      mode: 'loop',
      items: [
        { type: 'image', path: 'brand-panel.svg', durationMs: 6000 },
        { type: 'image', path: 'ops-panel.svg', durationMs: 6000 },
      ],
    });

    const playlist = server.getResolvedPlaylist();
    server.broadcastCommand('SET_PLAYLIST', playlist);
    res.json({ success: true, playlist });
  });

  app.post('/api/playlist/save', async (req, res) => {
    const { machineId = null, mode = 'loop', items = [] } = req.body || {};
    try {
      const resolved = await server.saveAndDispatchPlaylist(machineId, { mode, items });
      res.json({ success: true, playlist: resolved });
    } catch (error) {
      res.status(500).json({ success: false, error: error.message });
    }
  });

  app.post('/api/playlist/dispatch', async (req, res) => {
    const { machineIds = [], group = '', mode = 'loop', items = [] } = req.body || {};
    const groupTargets = group
      ? Array.from(server.discoveredDevices.values())
        .filter((d) => Array.isArray(d.groups) && d.groups.includes(String(group).trim()))
        .map((d) => d.machineId)
      : [];
    const uniqueMachineIds = Array.from(new Set([...(Array.isArray(machineIds) ? machineIds : []), ...groupTargets].filter(Boolean)));
    if (!uniqueMachineIds.length) {
      res.status(400).json({ success: false, error: 'machineIds or matching group is required' });
      return;
    }

    const results = await Promise.all(
      uniqueMachineIds.map(async (machineId) => {
        if (!server.approvedDevices.has(machineId)) {
          return { machineId, ok: false, error: `Device is not approved: ${machineId}` };
        }
        try {
          const playlist = await server.saveAndDispatchPlaylist(machineId, { mode, items });
          return { machineId, ok: true, playlist };
        } catch (error) {
          return { machineId, ok: false, error: error?.message || String(error) };
        }
      })
    );

    const anySucceeded = results.some((item) => item.ok);
    if (!anySucceeded) {
      res.status(500).json({
        success: false,
        error: results[0]?.error || 'Failed to dispatch playlist',
        results,
      });
      return;
    }

    res.json({ success: true, results });
  });

  app.get('/api/schedules', (_req, res) => {
    res.json(server.schedulerService.loadSchedules());
  });

  app.post('/api/schedules', (req, res) => {
    try {
      const rule = server.schedulerService.upsertSchedule(req.body || {});
      server.reconcileSchedulesForConnectedClients();
      res.json({ success: true, schedule: rule });
    } catch (error) {
      res.status(400).json({ success: false, error: error.message });
    }
  });

  app.delete('/api/schedules/:id', (req, res) => {
    const deleted = server.schedulerService.deleteSchedule(req.params.id);
    if (!deleted) {
      res.status(404).json({ success: false, error: 'Schedule not found' });
      return;
    }
    server.reconcileSchedulesForConnectedClients();
    res.json({ success: true });
  });
}

module.exports = registerPlaylistRoutes;
