/**
 * Utilitário puro de cache em memória com TTL + deduplicação de requisições simultâneas (in-flight)
 * e multiplexador de listeners em tempo real para economia de leituras no Firestore.
 * Sem dependências do DOM ou Firebase SDK para permitir testes diretos em Node.
 */

export interface TtlCacheOptions {
  ttlMs?: number;
  forceRefresh?: boolean;
}

export interface TtlCache<T> {
  get: (key: string) => T | undefined;
  set: (key: string, value: T, ttlMs?: number) => void;
  getOrFetch: (
    key: string,
    fetcher: () => Promise<T>,
    options?: TtlCacheOptions
  ) => Promise<T>;
  invalidate: (key: string) => void;
  invalidatePrefix: (prefix: string) => void;
  clear: () => void;
  size: () => number;
}

export function createTtlCache<T>(defaultTtlMs = 180_000): TtlCache<T> {
  const entries = new Map<string, { value: T; expiresAt: number }>();
  const inFlight = new Map<string, Promise<T>>();

  const get = (key: string): T | undefined => {
    const entry = entries.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      entries.delete(key);
      return undefined;
    }
    return entry.value;
  };

  const set = (key: string, value: T, ttlMs = defaultTtlMs): void => {
    entries.set(key, {
      value,
      expiresAt: Date.now() + Math.max(0, ttlMs),
    });
  };

  const getOrFetch = async (
    key: string,
    fetcher: () => Promise<T>,
    options?: TtlCacheOptions
  ): Promise<T> => {
    if (!options?.forceRefresh) {
      const cached = get(key);
      if (cached !== undefined) {
        return cached;
      }
      const pending = inFlight.get(key);
      if (pending) {
        return pending;
      }
    }

    const promise = (async () => {
      const result = await fetcher();
      set(key, result, options?.ttlMs);
      return result;
    })();

    inFlight.set(key, promise);
    try {
      return await promise;
    } finally {
      if (inFlight.get(key) === promise) {
        inFlight.delete(key);
      }
    }
  };

  const invalidate = (key: string): void => {
    entries.delete(key);
  };

  const invalidatePrefix = (prefix: string): void => {
    for (const k of entries.keys()) {
      if (k.startsWith(prefix)) {
        entries.delete(k);
      }
    }
  };

  const clear = (): void => {
    entries.clear();
  };

  const size = (): number => entries.size;

  return {
    get,
    set,
    getOrFetch,
    invalidate,
    invalidatePrefix,
    clear,
    size,
  };
}

export interface SubscriptionHub<T> {
  subscribe: (
    key: string,
    startUpstream: (emit: (val: T) => void) => () => void,
    listener: (val: T) => void
  ) => () => void;
  getActiveCount: () => number;
  disposeAll: () => void;
}

interface HubEntry<T> {
  listeners: Set<(val: T) => void>;
  upstreamUnsub: () => void;
  graceTimer: ReturnType<typeof setTimeout> | null;
  hasValue: boolean;
  lastValue?: T;
}

/**
 * Compartilha uma única assinatura (onSnapshot) por chave entre múltiplos componentes
 * e mantém janela de carência antes de encerrar o listener ao desmontar/remontar.
 */
export function createSubscriptionHub<T>(gracePeriodMs = 5_000): SubscriptionHub<T> {
  const active = new Map<string, HubEntry<T>>();

  const subscribe = (
    key: string,
    startUpstream: (emit: (val: T) => void) => () => void,
    listener: (val: T) => void
  ): (() => void) => {
    let entry = active.get(key);

    if (entry) {
      if (entry.graceTimer !== null) {
        clearTimeout(entry.graceTimer);
        entry.graceTimer = null;
      }
      entry.listeners.add(listener);
      if (entry.hasValue) {
        listener(entry.lastValue as T);
      }
    } else {
      const listeners = new Set<(val: T) => void>([listener]);
      const newEntry: HubEntry<T> = {
        listeners,
        upstreamUnsub: () => {},
        graceTimer: null,
        hasValue: false,
      };
      active.set(key, newEntry);
      entry = newEntry;

      const emit = (val: T) => {
        // Garante que apenas o canal ainda ativo propague dados
        if (active.get(key) !== newEntry) return;
        newEntry.lastValue = val;
        newEntry.hasValue = true;
        const snapshotListeners = Array.from(newEntry.listeners);
        for (const cb of snapshotListeners) {
          cb(val);
        }
      };

      newEntry.upstreamUnsub = startUpstream(emit);
    }

    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;

      const current = active.get(key);
      if (!current) return;
      current.listeners.delete(listener);

      if (current.listeners.size === 0) {
        const cleanupNow = () => {
          const target = active.get(key);
          if (target === current && current.listeners.size === 0) {
            active.delete(key);
            try {
              current.upstreamUnsub();
            } catch {
              // Ignora erros de limpeza de listener já encerrado
            }
          }
        };

        if (gracePeriodMs <= 0) {
          cleanupNow();
        } else {
          current.graceTimer = setTimeout(() => {
            current.graceTimer = null;
            cleanupNow();
          }, gracePeriodMs);
        }
      }
    };
  };

  const getActiveCount = (): number => active.size;

  const disposeAll = (): void => {
    for (const entry of active.values()) {
      if (entry.graceTimer !== null) {
        clearTimeout(entry.graceTimer);
        entry.graceTimer = null;
      }
      try {
        entry.upstreamUnsub();
      } catch {
        // Ignora erro de limpeza
      }
    }
    active.clear();
  };

  return {
    subscribe,
    getActiveCount,
    disposeAll,
  };
}
