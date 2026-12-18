/**
 * Ctrl+Tab order for the right panel's tabs: most recently used first, like switching windows.
 * Holding Ctrl and pressing Tab again walks further back; releasing Ctrl makes the landing tab
 * the most recent.
 */
export interface RecencyCycle {
  visit: (key: string) => void;
  /** The key Tab lands on from `current`, or null when there is nothing else to go to. */
  step: (current: string, available: readonly string[], direction: 1 | -1) => string | null;
  isCycling: () => boolean;
  end: () => void;
}

const MAX_KEYS = 100;

export function createRecencyCycle(): RecencyCycle {
  let order: string[] = [];
  let cycle: { keys: string[]; index: number } | null = null;
  let stopListening: (() => void) | null = null;

  const visit = (key: string) => {
    if (cycle) return;
    order = [key, ...order.filter((candidate) => candidate !== key)].slice(0, MAX_KEYS);
  };

  const end = () => {
    stopListening?.();
    stopListening = null;
    if (!cycle) return;
    const landed = cycle.keys[cycle.index];
    cycle = null;
    if (landed !== undefined) visit(landed);
  };

  const step = (current: string, available: readonly string[], direction: 1 | -1) => {
    if (!cycle) {
      const availableKeys = new Set(available);
      const recent = order.filter((key) => key !== current && availableKeys.has(key));
      const recentKeys = new Set(recent);
      const keys = [
        current,
        ...recent,
        ...available.filter((key) => key !== current && !recentKeys.has(key)),
      ];
      if (keys.length < 2) return null;
      cycle = { keys, index: 0 };
      stopListening = listenForCtrlRelease(end);
    }
    cycle.index = (cycle.index + direction + cycle.keys.length) % cycle.keys.length;
    return cycle.keys[cycle.index] ?? null;
  };

  return { visit, step, isCycling: () => cycle !== null, end };
}

function listenForCtrlRelease(onRelease: () => void): () => void {
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === "Control" || !event.ctrlKey) onRelease();
  };
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", onRelease);
  return () => {
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onRelease);
  };
}

type PanelTabCycler = { cycle: (direction: 1 | -1) => boolean; isCycling: () => boolean };
const panelTabCyclers = new Map<HTMLElement, PanelTabCycler>();

/** Lets Ctrl+Tab cycle this panel's tabs while focus is inside `panel`. */
export function registerPanelTabCycler(panel: HTMLElement, cycler: PanelTabCycler): () => void {
  panelTabCyclers.set(panel, cycler);
  return () => {
    if (panelTabCyclers.get(panel) === cycler) panelTabCyclers.delete(panel);
  };
}

/**
 * Cycles the tabs of the panel holding focus, or the panel already mid-cycle. Only a Tab
 * shortcut (Ctrl+Tab) does this; other thread shortcuts keep switching threads from the panel.
 */
export function cycleFocusedPanelTabs(event: KeyboardEvent, direction: 1 | -1): boolean {
  if (event.key !== "Tab") return false;
  for (const cycler of panelTabCyclers.values()) {
    if (cycler.isCycling()) return cycler.cycle(direction);
  }
  const focused = document.activeElement;
  if (!focused) return false;
  for (const [panel, cycler] of panelTabCyclers) {
    if (panel.contains(focused)) return cycler.cycle(direction);
  }
  return false;
}
