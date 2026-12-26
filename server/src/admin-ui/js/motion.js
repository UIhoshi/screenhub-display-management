const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Auto-FLIP helper for smooth layout transitions without transition:all.
 */
export function flipElements(container, selector, mutateFn) {
  if (!container || prefersReducedMotion()) {
    mutateFn();
    return;
  }

  const firstRects = new Map();
  for (const el of container.querySelectorAll(selector)) {
    const key = el.dataset.flipKey;
    if (key) {
      firstRects.set(key, el.getBoundingClientRect());
    }
  }

  mutateFn();

  for (const el of container.querySelectorAll(selector)) {
    const key = el.dataset.flipKey;
    const prev = key ? firstRects.get(key) : null;
    if (!prev) continue;
    const next = el.getBoundingClientRect();
    const dx = prev.left - next.left;
    const dy = prev.top - next.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;

    el.animate(
      [
        { transform: `translate3d(${dx}px, ${dy}px, 0)` },
        { transform: 'translate3d(0, 0, 0)' },
      ],
      {
        duration: 240,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      }
    );
  }
}

export function showToast(message, variant = 'info') {
  const stack = document.getElementById('toastStack');
  if (!stack) return;
  const item = document.createElement('div');
  item.className = `toast ${variant}`;
  item.setAttribute('role', 'status');
  item.textContent = String(message || '');
  stack.appendChild(item);

  window.setTimeout(() => {
    item.remove();
  }, 3400);
}
