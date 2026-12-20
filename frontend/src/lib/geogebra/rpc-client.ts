/**
 * Unified LabHandle interface, typed postMessage RPC transport for isolated GeoGebra iframes,
 * command queueing, smooth tween options, and Phase 5 AG-UI bridge (`window.__gardenLabBridge`).
 */

export type CanvasThemeMode = 'light' | 'dark' | 'sepia';

export interface LabHandle {
  labId: string;
  engine: 'geogebra' | 'mathplot' | 'microlab';
  isReady(): boolean;
  setValues(values: Record<string, number | boolean | string>): Promise<void>;
  tweenValues(values: Record<string, number | boolean | string>, durationMs?: number): Promise<void>;
  reset(): Promise<void>;
  setBounds(bounds: [number, number, number, number]): Promise<void>;
  setAlgebraVisible(show: boolean): Promise<void>;
  setTheme(mode: CanvasThemeMode): Promise<void>;
  exportPng(): Promise<string | null>;
  exportSvg(): Promise<string | null>;
  readState(): Promise<Record<string, number>>;
  getXml(): Promise<string | null>;
  setXml(xml: string): Promise<void>;
  evalPatch(commands: string[]): Promise<{ failedCommands?: string[] }>;
}

export interface AgUiLabBridge {
  listLabs(): string[];
  getHandle(labId: string): LabHandle | undefined;
  readState(labId: string): Promise<Record<string, number> | null>;
  setValues(labId: string, values: Record<string, number | boolean | string>, tweenMs?: number): Promise<boolean>;
  setView(labId: string, bounds: [number, number, number, number]): Promise<boolean>;
  reset(labId: string): Promise<boolean>;
  exportSnapshot(labId: string): Promise<{ pngBase64: string | null; values: Record<string, number> } | null>;
}

const handles = new Map<string, LabHandle>();

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function ensureLabBridge(): AgUiLabBridge {
  const win = window as unknown as {
    __gardenLabBridge?: AgUiLabBridge;
    __gardenGgbApplets?: Record<string, { setValue?: (k: string, v: number) => void; evalCommand?: (c: string) => void }>;
  };
  if (win.__gardenLabBridge) return win.__gardenLabBridge;

  const bridge: AgUiLabBridge = {
    listLabs: () => Array.from(handles.keys()),
    getHandle: (labId) => handles.get(labId),
    readState: async (labId) => {
      const h = handles.get(labId);
      return h ? h.readState() : null;
    },
    setValues: async (labId, values, tweenMs) => {
      const h = handles.get(labId);
      if (!h) return false;
      if (tweenMs && tweenMs > 0) await h.tweenValues(values, tweenMs);
      else await h.setValues(values);
      return true;
    },
    setView: async (labId, bounds) => {
      const h = handles.get(labId);
      if (!h) return false;
      await h.setBounds(bounds);
      return true;
    },
    reset: async (labId) => {
      const h = handles.get(labId);
      if (!h) return false;
      await h.reset();
      return true;
    },
    exportSnapshot: async (labId) => {
      const h = handles.get(labId);
      if (!h) return null;
      const [pngBase64, values] = await Promise.all([h.exportPng(), h.readState()]);
      return { pngBase64, values };
    },
  };
  win.__gardenLabBridge = bridge;
  return bridge;
}

export function registerLabHandle(handle: LabHandle): () => void {
  ensureLabBridge();
  handles.set(handle.labId, handle);
  const win = window as unknown as {
    __gardenGgbApplets?: Record<string, { setValue?: (k: string, v: number) => void; evalCommand?: (c: string) => void }>;
  };
  win.__gardenGgbApplets ??= {};
  win.__gardenGgbApplets[handle.labId] = {
    setValue: (k, v) => {
      void handle.setValues({ [k]: v });
    },
    evalCommand: (cmd) => {
      void handle.evalPatch([cmd]);
    },
  };
  return () => {
    if (handles.get(handle.labId) === handle) {
      handles.delete(handle.labId);
      if (win.__gardenGgbApplets) delete win.__gardenGgbApplets[handle.labId];
    }
  };
}

export function getRegisteredLabHandle(labId: string): LabHandle | undefined {
  return handles.get(labId);
}

/**
 * Create a LabHandle backed by a sandboxed GeoGebra iframe with queued RPCs until ready.
 */
export function createIframeLabHandle(opts: {
  labId: string;
  frame: HTMLIFrameElement;
  origin: string;
  token: string;
}): {
  handle: LabHandle;
  markReady: () => void;
  handleRpcMessage: (data: Record<string, unknown>) => void;
  dispose: () => void;
} {
  let ready = false;
  let seq = 0;
  const pending = new Map<string, { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const queuedCalls: Array<() => void> = [];

  const callRpc = (action: string, payload?: unknown, timeoutMs = 8000): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const dispatch = () => {
        if (!opts.frame.contentWindow) {
          resolve(null);
          return;
        }
        const reqId = `r-${++seq}`;
        const timer = setTimeout(() => {
          pending.delete(reqId);
          reject(new Error(`RPC timeout: ${action}`));
        }, timeoutMs);
        pending.set(reqId, { resolve, reject, timer });
        try {
          opts.frame.contentWindow.postMessage(
            { type: 'garden:geogebra:rpc', token: opts.token, reqId, action, payload },
            opts.origin,
          );
        } catch (err) {
          clearTimeout(timer);
          pending.delete(reqId);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      };

      if (!ready && action !== 'ping') {
        queuedCalls.push(dispatch);
        return;
      }
      dispatch();
    });

  const handle: LabHandle = {
    labId: opts.labId,
    engine: 'geogebra',
    isReady: () => ready,
    setValues: async (values) => {
      await callRpc('setValues', { values }).catch(() => {});
    },
    tweenValues: async (values, durationMs = 340) => {
      if (prefersReducedMotion()) {
        await callRpc('setValues', { values }).catch(() => {});
        return;
      }
      await callRpc('tween', { values, durationMs }).catch(() => {});
    },
    reset: async () => {
      await callRpc('reset').catch(() => {});
    },
    setBounds: async (bounds) => {
      await callRpc('setCoord', { bounds }).catch(() => {});
    },
    setAlgebraVisible: async (show) => {
      await callRpc('setAlgebra', { show }).catch(() => {});
    },
    setTheme: async (mode) => {
      await callRpc('setTheme', { theme: mode }).catch(() => {});
    },
    exportPng: async () => {
      const res = await callRpc('exportPng', undefined, 10000).catch(() => null);
      return typeof res === 'string' && res ? res : null;
    },
    exportSvg: async () => {
      const res = await callRpc('exportSvg', undefined, 10000).catch(() => null);
      return typeof res === 'string' && res ? res : null;
    },
    readState: async () => {
      const res = (await callRpc('getState').catch(() => null)) as { values?: Record<string, number> } | null;
      return res?.values && typeof res.values === 'object' ? res.values : {};
    },
    getXml: async () => {
      const res = await callRpc('getXml').catch(() => null);
      return typeof res === 'string' ? res : null;
    },
    setXml: async (xml) => {
      await callRpc('setXml', { xml }).catch(() => {});
    },
    evalPatch: async (commands) => {
      const res = (await callRpc('evalPatch', { commands }).catch(() => null)) as { failedCommands?: string[] } | null;
      return res ?? {};
    },
  };

  return {
    handle,
    markReady: () => {
      ready = true;
      while (queuedCalls.length > 0) {
        const fn = queuedCalls.shift();
        fn?.();
      }
    },
    handleRpcMessage: (data) => {
      if (data.type !== 'garden:geogebra:rpc:res' || typeof data.reqId !== 'string') return;
      const item = pending.get(data.reqId);
      if (!item) return;
      clearTimeout(item.timer);
      pending.delete(data.reqId);
      if (data.ok === false) item.reject(new Error(String(data.error || 'rpc_error')));
      else item.resolve(data.data ?? null);
    },
    dispose: () => {
      ready = false;
      queuedCalls.length = 0;
      for (const item of pending.values()) {
        clearTimeout(item.timer);
      }
      pending.clear();
    },
  };
}
