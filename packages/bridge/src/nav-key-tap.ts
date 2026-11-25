export function isEditableFocus(): boolean {
  let active: Element | null = document.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  if (!active) return false;
  const tag = active.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if ((active as HTMLElement).isContentEditable) return true;
  return false;
}

export function installNavAndKeyTap(callbacks: {
  onUrlChanged: (url: string) => void;
  onShortcut: (shortcut: 'exit-mode' | 'toggle-inspect') => void;
}): () => void {
  const originalPushState = history.pushState.bind(history);
  const originalReplaceState = history.replaceState.bind(history);

  const notifyUrl = () => {
    callbacks.onUrlChanged(window.location.href);
  };

  history.pushState = function (...args: Parameters<History['pushState']>) {
    const result = originalPushState(...args);
    notifyUrl();
    return result;
  };

  history.replaceState = function (...args: Parameters<History['replaceState']>) {
    const result = originalReplaceState(...args);
    notifyUrl();
    return result;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // Shift+Esc exits interactive/inspect mode; plain Esc is untouched for in-page Modals/Selects
    if (e.key === 'Escape' && e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      callbacks.onShortcut('exit-mode');
      return;
    }

    if ((e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      if (isEditableFocus()) return;
      e.preventDefault();
      e.stopPropagation();
      callbacks.onShortcut('toggle-inspect');
    }
  };

  window.addEventListener('popstate', notifyUrl);
  window.addEventListener('hashchange', notifyUrl);
  window.addEventListener('keydown', onKeyDown, { capture: true });

  return () => {
    history.pushState = originalPushState;
    history.replaceState = originalReplaceState;
    window.removeEventListener('popstate', notifyUrl);
    window.removeEventListener('hashchange', notifyUrl);
    window.removeEventListener('keydown', onKeyDown, { capture: true });
  };
}
