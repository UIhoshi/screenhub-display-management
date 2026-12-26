(function attachPlayback(global) {
  const ns = (global.ScreenHubClient = global.ScreenHubClient || {});

  ns.createPlaybackEngine = function createPlaybackEngine({ stageEls, onStateChange }) {
    let playbackMode = 'loop';
    let currentPlaylistSyncId = null;
    let playlist = [];
    let currentIndex = 0;
    let rotationTimer = null;
    let pendingPayload = null;
    let playbackSessionId = 0;
    let activeStageIndex = 0;
    let activeFolderState = null;
    const folderPlaybackCache = new Map();
    let topLevelRandomState = { order: [], cursor: 0 };

    const logPlayerEvent = (payload) => {
      if (global.playerAPI?.logEvent) {
        global.playerAPI.logEvent(payload);
      }
    };

    const getStage = (index) => stageEls[index % stageEls.length];
    const getIdleStage = () => getStage((activeStageIndex + 1) % stageEls.length);

    function getStableItemKey(item) {
      if (!item) return '';
      return [item.type || '', item.path || '', item.originalSrc || '', item.src || '', item.md5 || '', item.durationMs || ''].join('|');
    }

    function isPlaybackInterruptionError(error) {
      const message = String(error?.message || '').toLowerCase();
      return error?.name === 'AbortError'
        || message.includes('interrupted by a call to pause')
        || message.includes('the fetching process for the media resource was aborted');
    }

    function resetStage(stage) {
      stage.image.classList.remove('active');
      stage.video.classList.remove('active');
      stage.text.classList.remove('active');
      stage.html.classList.remove('active');
      stage.image.onerror = null;
      stage.image.onload = null;
      stage.video.onerror = null;
      stage.video.onloadedmetadata = null;
      stage.video.oncanplay = null;
      stage.video.onplaying = null;
      stage.video.onended = null;
      stage.video.pause();
      stage.image.removeAttribute('src');
      stage.video.removeAttribute('src');
      stage.text.textContent = '';
      stage.html.src = 'about:blank';
      stage.video.load();
    }

    function clearPlayback() {
      playbackSessionId += 1;
      clearTimeout(rotationTimer);
      activeFolderState = null;
      topLevelRandomState = { order: [], cursor: 0 };
      stageEls.forEach((stage) => {
        stage.root.classList.remove('active', 'leaving');
        resetStage(stage);
      });
      activeStageIndex = 0;
      onStateChange?.();
    }

    function scheduleNext(durationMs) {
      clearTimeout(rotationTimer);
      rotationTimer = setTimeout(() => {
        advancePlaylist();
      }, durationMs);
    }

    function activateStage(nextStage) {
      const previousStage = getStage(activeStageIndex);
      if (previousStage !== nextStage) {
        previousStage.root.classList.remove('active');
        previousStage.root.classList.add('leaving');
        setTimeout(() => {
          previousStage.root.classList.remove('leaving');
          resetStage(previousStage);
        }, 850);
      }
      nextStage.root.classList.add('active');
      activeStageIndex = nextStage.index;
      onStateChange?.();
    }

    function shuffleItems(items) {
      const shuffled = [...items];
      for (let i = shuffled.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      return shuffled;
    }

    function resetTopLevelRandomState(previousIndex = null) {
      if (playbackMode !== 'random' || !playlist.length) {
        topLevelRandomState = { order: [], cursor: 0 };
        return;
      }
      const order = shuffleItems(playlist.map((_, i) => i));
      if (previousIndex !== null && order.length > 1 && order[0] === previousIndex) {
        order.push(order.shift());
      }
      topLevelRandomState = { order, cursor: 0 };
    }

    function consumeNextRandomTopLevelIndex() {
      if (playbackMode !== 'random' || !playlist.length) return -1;
      if (!topLevelRandomState.order.length || topLevelRandomState.cursor >= topLevelRandomState.order.length) {
        resetTopLevelRandomState(currentIndex);
      }
      const next = topLevelRandomState.order[topLevelRandomState.cursor];
      topLevelRandomState.cursor += 1;
      return typeof next === 'number' ? next : -1;
    }

    function primeFolderPlaybackState(item) {
      if (!item || item.type !== 'folder' || !item.path) return null;
      const cacheKey = `${String(item.path)}|${String(item.folderPlayMode || 'sequence')}`;
      if (!folderPlaybackCache.has(cacheKey)) {
        folderPlaybackCache.set(cacheKey, (async () => {
          const folderItems = Array.isArray(item.entries) && item.entries.length
            ? item.entries
            : await global.playerAPI.listMediaFolder(item.path);
          const normalized = folderItems.map((entry) => ({
            ...entry,
            originalSrc: entry.originalSrc || entry.src,
            durationMs: entry.type === 'video' ? undefined : (item.durationMs || 5000),
          }));
          return item.folderPlayMode === 'random' ? shuffleItems(normalized) : normalized;
        })().catch((err) => {
          folderPlaybackCache.delete(cacheKey);
          throw err;
        }));
      }
      return folderPlaybackCache.get(cacheKey);
    }

    async function buildFolderPlaybackState(item) {
      const normalizedItems = await (primeFolderPlaybackState(item) || global.playerAPI.listMediaFolder(item.path));
      return {
        path: item.path,
        playMode: item.folderPlayMode || 'sequence',
        items: normalizedItems,
        index: 0,
      };
    }

    function prewarmUpcomingFolder() {
      if (!playlist.length) return;
      const nextIdx = playbackMode === 'single' ? 0 : (playbackMode === 'random' ? -1 : (currentIndex + 1) % playlist.length);
      if (nextIdx >= 0 && playlist[nextIdx]?.type === 'folder') {
        primeFolderPlaybackState(playlist[nextIdx]);
      }
    }

    function advancePlaylist() {
      if (pendingPayload) {
        const nextPayload = pendingPayload;
        pendingPayload = null;
        applyPlaybackPayload(nextPayload);
        return;
      }
      if (activeFolderState && Array.isArray(activeFolderState.items) && activeFolderState.items.length) {
        if (activeFolderState.index >= activeFolderState.items.length - 1) {
          activeFolderState = null;
        } else {
          activeFolderState.index += 1;
          playCurrent();
          return;
        }
      }
      if (!playlist.length) {
        onStateChange?.();
        return;
      }
      let nextIdx = -1;
      if (playbackMode === 'single') nextIdx = 0;
      else if (playbackMode === 'sequence' && currentIndex >= playlist.length - 1) nextIdx = -1;
      else if (playbackMode === 'random') nextIdx = consumeNextRandomTopLevelIndex();
      else nextIdx = (currentIndex + 1) % playlist.length;

      if (nextIdx < 0) {
        clearTimeout(rotationTimer);
        return;
      }
      currentIndex = nextIdx;
      playCurrent();
    }

    async function playCurrent() {
      if (!playlist.length) return;
      const rootItem = playlist[currentIndex];
      if (rootItem?.type !== 'folder') {
        activeFolderState = null;
      }
      if (rootItem?.type === 'folder' && (!activeFolderState || activeFolderState.path !== rootItem.path)) {
        try {
          activeFolderState = await buildFolderPlaybackState(rootItem);
          if (!activeFolderState.items.length) {
            activeFolderState = null;
            advancePlaylist();
            return;
          }
        } catch (error) {
          activeFolderState = null;
          global.playerAPI.reportError({
            syncId: currentPlaylistSyncId,
            type: 'FOLDER_SCAN_ERROR',
            path: rootItem.path,
            message: error?.message || 'Failed to scan local media folder',
          });
          advancePlaylist();
          return;
        }
      }

      const item = (activeFolderState && activeFolderState.items[activeFolderState.index]) || playlist[currentIndex];
      if (!item) {
        advancePlaylist();
        return;
      }

      const sessionId = ++playbackSessionId;
      const targetStage = getIdleStage();
      const videoStartTimeout = { timer: null };
      resetStage(targetStage);

      const reportError = (error) => {
        if (sessionId !== playbackSessionId || isPlaybackInterruptionError(error)) return;
        clearTimeout(videoStartTimeout.timer);
        global.playerAPI.reportError({
          syncId: currentPlaylistSyncId,
          type: 'MEDIA_ERROR',
          src: item.src,
          originalSrc: item.originalSrc,
          md5: item.md5,
          message: error?.message || 'Media playback failed',
        });
        advancePlaylist();
      };

      if (item.type === 'video') {
        targetStage.video.src = item.src;
        targetStage.video.classList.add('active');
        targetStage.video.onerror = reportError;
        targetStage.video.onloadedmetadata = () => {
          logPlayerEvent({
            syncId: currentPlaylistSyncId,
            type: 'VIDEO_METADATA',
            src: item.src,
            originalSrc: item.originalSrc,
            durationSeconds: Number.isFinite(targetStage.video.duration) ? targetStage.video.duration : null,
          });
        };
        targetStage.video.oncanplay = () => activateStage(targetStage);
        targetStage.video.onplaying = () => {
          clearTimeout(videoStartTimeout.timer);
          logPlayerEvent({ syncId: currentPlaylistSyncId, type: 'VIDEO_PLAYING', src: item.src });
        };
        targetStage.video.onended = () => advancePlaylist();
        videoStartTimeout.timer = setTimeout(() => {
          reportError(new Error('Video did not reach playing state within 5 seconds'));
        }, 5000);
        const p = targetStage.video.play();
        if (p && typeof p.catch === 'function') p.catch(reportError);
        prewarmUpcomingFolder();
        return;
      }

      if (item.type === 'text') {
        const sourcePath = String(item.originalSrc || item.src || '').toLowerCase();
        if (sourcePath.endsWith('.html') || sourcePath.endsWith('.htm')) {
          targetStage.html.src = item.src;
          targetStage.html.classList.add('active');
          activateStage(targetStage);
          scheduleNext(item.durationMs || 5000);
          prewarmUpcomingFolder();
          return;
        }
        try {
          const textContent = await global.playerAPI.readTextContent(item.src);
          if (sessionId !== playbackSessionId) return;
          targetStage.text.textContent = textContent;
          targetStage.text.classList.add('active');
          activateStage(targetStage);
          scheduleNext(item.durationMs || 5000);
          prewarmUpcomingFolder();
        } catch (error) {
          reportError(error);
        }
        return;
      }

      targetStage.image.src = item.src;
      targetStage.image.onerror = reportError;
      targetStage.image.onload = () => activateStage(targetStage);
      targetStage.image.classList.add('active');
      if (targetStage.image.complete) activateStage(targetStage);
      scheduleNext(item.durationMs || 5000);
      prewarmUpcomingFolder();
    }

    function applyPlaybackPayload(payload) {
      const nextPlaylist = Array.isArray(payload?.items) ? payload.items : [];
      currentPlaylistSyncId = payload?.syncId || currentPlaylistSyncId || null;
      const currentStageRoot = getStage(activeStageIndex).root;
      const currentItemKey = getStableItemKey(playlist[currentIndex]);
      const nextCurrentIndex = currentItemKey ? nextPlaylist.findIndex((item) => getStableItemKey(item) === currentItemKey) : -1;
      const shouldKeepCurrentItem = payload?.applyStrategy !== 'immediate'
        && currentItemKey
        && nextCurrentIndex >= 0
        && currentStageRoot.classList.contains('active');

      if (!shouldKeepCurrentItem) {
        clearPlayback();
      }

      playbackMode = payload?.mode || 'loop';
      playlist = nextPlaylist;
      if (shouldKeepCurrentItem) {
        currentIndex = nextCurrentIndex;
      } else if (playbackMode === 'random') {
        resetTopLevelRandomState();
        currentIndex = consumeNextRandomTopLevelIndex();
      } else {
        currentIndex = 0;
      }
      activeFolderState = shouldKeepCurrentItem ? activeFolderState : null;
      folderPlaybackCache.clear();

      logPlayerEvent({
        syncId: currentPlaylistSyncId,
        type: 'PLAYLIST_APPLIED',
        mode: playbackMode,
        itemCount: playlist.length,
      });

      if (!playlist.length || payload?.scheduleStandby) {
        clearPlayback();
        return;
      }
      if (!shouldKeepCurrentItem) {
        playCurrent();
      }
      onStateChange?.();
    }

    return {
      applyPlaybackPayload,
      isPlaying: () => playlist.length > 0 && getStage(activeStageIndex).root.classList.contains('active'),
      hasItems: () => playlist.length > 0,
      getSyncId: () => currentPlaylistSyncId,
    };
  };
})(window);
