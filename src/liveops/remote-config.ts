/**
 * Offline-first Remote Config & Feature Flags service with Zod 4 validation,
 * deterministic FNV-1a `${playerId}:${flagKey}` percentage rollouts,
 * live-event config/flag overrides, ETag-aware refresh, and pluggable HTTP /
 * offline transport adapters (`brought/liveops`).
 */

import type { z } from 'zod';
import { SystemLiveOpsClock, type LiveOpsClock } from './clock';
import {
  remoteConfigSnapshotSchema,
  remoteFlagRuleSchema,
  type JsonValue,
  type RemoteConfigSnapshot,
  type RemoteFlagRule,
} from './schemas';
import {
  childLiveOpsLogger,
  type LiveOpsLoggerLike,
  type LiveOpsRemoteAdapter,
  type LiveOpsRemoteFetchRequest,
  type LiveOpsRemoteFetchResult,
} from './types';
import { clonePlainJson, fnv1a32 } from './utils';

/**
 * Evaluates the deterministic rollout bucket in `[0, 100)` (two-decimal
 * precision, `0.00 .. 99.99`) for `(playerId, flagKey)` using FNV-1a 32-bit
 * hashing over `${playerId}:${flagKey}`.
 */
export function evaluateRolloutBucket(
  playerId: string,
  flagKey: string,
): number {
  const hash = fnv1a32(`${playerId}:${flagKey}`);
  return (hash % 10_000) / 100;
}

/**
 * Deterministically evaluates whether `(playerId, flagKey)` falls inside a
 * percentage rollout `[0, 100]`.
 */
export function isInFlagRollout(
  playerId: string,
  flagKey: string,
  rolloutPercent: number,
): boolean {
  if (!Number.isFinite(rolloutPercent) || rolloutPercent <= 0) {
    return false;
  }
  if (rolloutPercent >= 100) {
    return true;
  }
  return evaluateRolloutBucket(playerId, flagKey) < rolloutPercent;
}

export interface HttpLiveOpsRemoteAdapterOptions {
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  /** Optional custom `fetch` implementation (ideal for deterministic unit tests). */
  readonly fetch?: typeof fetch;
  /** When `true`, sends `X-Player-Id`, `X-App-Version`, `X-Environment` headers if present. */
  readonly includeContextHeaders?: boolean;
}

/**
 * Creates an ETag-aware HTTP {@link LiveOpsRemoteAdapter} using either an
 * injected `fetch` or `globalThis.fetch`. Never throws on network errors.
 */
export function createHttpLiveOpsRemoteAdapter(
  options: HttpLiveOpsRemoteAdapterOptions,
): LiveOpsRemoteAdapter {
  const fetchImpl =
    options.fetch ??
    (typeof globalThis.fetch === 'function'
      ? globalThis.fetch.bind(globalThis)
      : undefined);

  return {
    async fetchConfig(
      request: LiveOpsRemoteFetchRequest,
    ): Promise<LiveOpsRemoteFetchResult> {
      if (fetchImpl === undefined) {
        return {
          status: 'error',
          message: 'Global fetch API is not available in this environment.',
        };
      }

      const headers: Record<string, string> = {
        Accept: 'application/json',
        ...options.headers,
      };
      if (request.etag !== null && request.etag.length > 0) {
        headers['If-None-Match'] = request.etag;
      }
      if (options.includeContextHeaders) {
        if (request.playerId !== undefined) {
          headers['X-Player-Id'] = request.playerId;
        }
        if (request.appVersion !== undefined) {
          headers['X-App-Version'] = request.appVersion;
        }
        if (request.environment !== undefined) {
          headers['X-Environment'] = request.environment;
        }
      }

      let controller: AbortController | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (
        options.timeoutMs !== undefined &&
        options.timeoutMs > 0 &&
        typeof AbortController !== 'undefined'
      ) {
        controller = new AbortController();
        timer = setTimeout(() => {
          controller?.abort();
        }, options.timeoutMs);
      }

      try {
        const response = await fetchImpl(options.url, {
          method: 'GET',
          headers,
          ...(controller !== undefined ? { signal: controller.signal } : {}),
        });

        const responseEtag = response.headers.get('etag');

        if (response.status === 304) {
          return {
            status: 'not_modified',
            etag: responseEtag ?? request.etag,
          };
        }

        if (!response.ok) {
          return {
            status: 'error',
            httpStatus: response.status,
            message: `Remote config HTTP error ${String(response.status)} ${response.statusText}`,
          };
        }

        const payload: unknown = await response.json();
        const payloadEtag =
          typeof payload === 'object' &&
          payload !== null &&
          'etag' in payload &&
          typeof (payload as { etag?: unknown }).etag === 'string'
            ? (payload as { etag: string }).etag
            : null;

        return {
          status: 'ok',
          snapshot: payload,
          etag: responseEtag ?? payloadEtag ?? null,
        };
      } catch (error) {
        return {
          status: 'error',
          message:
            error instanceof Error
              ? error.message
              : 'Remote config network fetch failed.',
        };
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
      }
    },
  };
}

/**
 * Creates a strictly offline {@link LiveOpsRemoteAdapter} that performs zero
 * network calls and always resolves to `{ status: 'offline' }`.
 */
export function createOfflineLiveOpsRemoteAdapter(): LiveOpsRemoteAdapter {
  return {
    fetchConfig(): Promise<LiveOpsRemoteFetchResult> {
      return Promise.resolve({ status: 'offline' });
    },
  };
}

export type RemoteConfigRefreshStatus =
  | 'updated'
  | 'not_modified'
  | 'offline'
  | 'invalid_payload'
  | 'network_error';

export interface RemoteConfigRefreshResult {
  readonly ok: boolean;
  readonly status: RemoteConfigRefreshStatus;
  readonly fromCache: boolean;
  readonly fallbackUsed: boolean;
  readonly version: string;
  readonly etag: string | null;
  readonly error?: string;
}

export interface RemoteConfigServiceOptions<
  TConfig extends Record<string, JsonValue>,
> {
  readonly schema: z.ZodType<TConfig>;
  readonly defaults: TConfig;
  readonly defaultFlags?: Readonly<Record<string, boolean | RemoteFlagRule>>;
  readonly defaultVersion?: string;
  readonly defaultPlayerId?: string | (() => string);
  readonly remoteAdapter?: LiveOpsRemoteAdapter;
  readonly clock?: LiveOpsClock;
  readonly logger?: LiveOpsLoggerLike;
}

function normalizeFlagRule(input: boolean | RemoteFlagRule): RemoteFlagRule {
  if (typeof input === 'boolean') {
    return { enabled: input };
  }
  return remoteFlagRuleSchema.parse(input);
}

export class RemoteConfigService<
  TConfig extends Record<string, JsonValue> = Record<string, JsonValue>,
> {
  private readonly schema: z.ZodType<TConfig>;
  private readonly defaults: TConfig;
  private readonly defaultFlags: Record<string, RemoteFlagRule>;
  private readonly defaultVersion: string;
  private readonly resolveDefaultPlayerId: () => string;
  private readonly defaultAdapter: LiveOpsRemoteAdapter;
  private readonly clock: LiveOpsClock;
  private readonly logger: LiveOpsLoggerLike;
  private readonly listeners = new Set<() => void>();

  private remoteSnapshot: RemoteConfigSnapshot | null = null;
  private eventConfigOverrides: Record<string, JsonValue> = {};
  private eventFlagOverrides: Record<string, boolean> = {};
  private effectiveConfig: TConfig;
  private lastCheckedAtMs: number | null = null;
  private dirty = false;

  constructor(options: RemoteConfigServiceOptions<TConfig>) {
    this.schema = options.schema;
    this.defaults = clonePlainJson(
      options.schema.parse(options.defaults),
      'remoteConfigDefaults',
    );
    this.defaultFlags = {};
    for (const [key, rule] of Object.entries(options.defaultFlags ?? {})) {
      this.defaultFlags[key] = normalizeFlagRule(rule);
    }
    this.defaultVersion = options.defaultVersion ?? 'defaults';
    const pidOpt = options.defaultPlayerId;
    this.resolveDefaultPlayerId =
      typeof pidOpt === 'function'
        ? pidOpt
        : () => pidOpt ?? 'anonymous';
    this.defaultAdapter =
      options.remoteAdapter ?? createOfflineLiveOpsRemoteAdapter();
    this.clock = options.clock ?? new SystemLiveOpsClock();
    this.logger = childLiveOpsLogger(options.logger, 'liveops.remoteConfig');
    this.effectiveConfig = clonePlainJson(this.defaults, 'effectiveConfig');
  }

  getConfig(): TConfig {
    return clonePlainJson(this.effectiveConfig, 'remoteConfig');
  }

  getValue<K extends keyof TConfig>(key: K): TConfig[K] {
    return clonePlainJson(this.effectiveConfig[key], `remoteConfig.${String(key)}`);
  }

  getVersion(): string {
    return this.remoteSnapshot?.version ?? this.defaultVersion;
  }

  getEtag(): string | null {
    return this.remoteSnapshot?.etag ?? null;
  }

  getLastCheckedAtMs(): number | null {
    return this.lastCheckedAtMs;
  }

  /**
   * Evaluates a feature flag deterministically for `playerId`:
   * 1. Explicit `denyPlayerIds` -> `false`
   * 2. Explicit `allowPlayerIds` -> `true`
   * 3. Active live-event flag override (when present)
   * 4. Rule `enabled === false` -> `false`
   * 5. Deterministic FNV-1a `${playerId}:${flagKey}` `rolloutPercent`
   * 6. Rule `enabled` (defaults to `false`)
   */
  getFlag(flagKey: string, playerId?: string): boolean {
    const resolvedPlayerId = playerId ?? this.resolveDefaultPlayerId();
    const rule =
      this.remoteSnapshot?.flags[flagKey] ?? this.defaultFlags[flagKey];

    if (rule?.denyPlayerIds?.includes(resolvedPlayerId)) {
      return false;
    }
    if (rule?.allowPlayerIds?.includes(resolvedPlayerId)) {
      return true;
    }
    if (flagKey in this.eventFlagOverrides) {
      return this.eventFlagOverrides[flagKey]!;
    }
    if (rule === undefined) {
      return false;
    }
    if (rule.enabled === false) {
      return false;
    }
    if (rule.rolloutPercent !== undefined) {
      return isInFlagRollout(resolvedPlayerId, flagKey, rule.rolloutPercent);
    }
    return rule.enabled ?? false;
  }

  getAllFlags(playerId?: string): Readonly<Record<string, boolean>> {
    const resolvedPlayerId = playerId ?? this.resolveDefaultPlayerId();
    const keys = new Set<string>([
      ...Object.keys(this.defaultFlags),
      ...Object.keys(this.remoteSnapshot?.flags ?? {}),
      ...Object.keys(this.eventFlagOverrides),
    ]);
    const evaluated: Record<string, boolean> = {};
    for (const key of [...keys].sort()) {
      evaluated[key] = this.getFlag(key, resolvedPlayerId);
    }
    return evaluated;
  }

  /**
   * Layers active live-event config and flag overrides on top of the active
   * remote/default configuration. Re-validates against `schema` and safely
   * ignores invalid event config overrides rather than throwing.
   */
  setEventOverrides(
    configOverrides: Readonly<Record<string, JsonValue>>,
    flagOverrides: Readonly<Record<string, boolean>> = {},
  ): void {
    this.eventConfigOverrides = clonePlainJson(
      { ...configOverrides },
      'eventConfigOverrides',
    );
    this.eventFlagOverrides = { ...flagOverrides };
    this.recomputeEffectiveConfig();
    this.emit();
  }

  /**
   * Fetches and validates updated remote configuration using `remoteAdapter`,
   * preserving ETag caching (304 Not Modified) and falling back cleanly to
   * last-known-valid cache or static defaults on invalid payload or network failure.
   */
  async refresh(
    remoteAdapter: LiveOpsRemoteAdapter = this.defaultAdapter,
    context: {
      readonly playerId?: string;
      readonly appVersion?: string;
      readonly environment?: string;
    } = {},
  ): Promise<RemoteConfigRefreshResult> {
    const now = this.clock.nowMs();
    this.lastCheckedAtMs = now;

    let fetchResult: LiveOpsRemoteFetchResult;
    try {
      fetchResult = await remoteAdapter.fetchConfig({
        etag: this.getEtag(),
        playerId: context.playerId ?? this.resolveDefaultPlayerId(),
        ...(context.appVersion !== undefined
          ? { appVersion: context.appVersion }
          : {}),
        ...(context.environment !== undefined
          ? { environment: context.environment }
          : {}),
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Remote config adapter threw.';
      this.logger.warn('Remote config refresh failed; keeping cached config', {
        message,
        version: this.getVersion(),
      });
      return {
        ok: false,
        status: 'network_error',
        fromCache: true,
        fallbackUsed: true,
        version: this.getVersion(),
        etag: this.getEtag(),
        error: message,
      };
    }

    if (fetchResult.status === 'offline') {
      return {
        ok: false,
        status: 'offline',
        fromCache: true,
        fallbackUsed: true,
        version: this.getVersion(),
        etag: this.getEtag(),
      };
    }

    if (fetchResult.status === 'not_modified') {
      if (
        this.remoteSnapshot !== null &&
        fetchResult.etag !== null &&
        fetchResult.etag !== this.remoteSnapshot.etag
      ) {
        this.remoteSnapshot = {
          ...this.remoteSnapshot,
          etag: fetchResult.etag,
        };
      }
      return {
        ok: true,
        status: 'not_modified',
        fromCache: true,
        fallbackUsed: false,
        version: this.getVersion(),
        etag: this.getEtag(),
      };
    }

    if (fetchResult.status === 'error') {
      this.logger.warn('Remote config fetch error; keeping cached config', {
        message: fetchResult.message,
        httpStatus: fetchResult.httpStatus,
        version: this.getVersion(),
      });
      return {
        ok: false,
        status: 'network_error',
        fromCache: true,
        fallbackUsed: true,
        version: this.getVersion(),
        etag: this.getEtag(),
        error: fetchResult.message,
      };
    }

    // Validate remote payload envelope and merged typed config against Zod 4 schema.
    const rawCandidate =
      typeof fetchResult.snapshot === 'object' &&
      fetchResult.snapshot !== null &&
      !Array.isArray(fetchResult.snapshot)
        ? {
            fetchedAtMs: now,
            etag: fetchResult.etag,
            flags: {},
            ...(fetchResult.snapshot as Record<string, unknown>),
          }
        : fetchResult.snapshot;

    const envelopeParsed = remoteConfigSnapshotSchema.safeParse(rawCandidate);
    if (!envelopeParsed.success) {
      const errorMsg = envelopeParsed.error.message;
      this.logger.warn(
        'Invalid remote config envelope; keeping previous valid config',
        { error: errorMsg },
      );
      return {
        ok: false,
        status: 'invalid_payload',
        fromCache: true,
        fallbackUsed: true,
        version: this.getVersion(),
        etag: this.getEtag(),
        error: errorMsg,
      };
    }

    const candidateSnapshot: RemoteConfigSnapshot = {
      ...envelopeParsed.data,
      etag: fetchResult.etag ?? envelopeParsed.data.etag,
    };

    const mergedBase = {
      ...this.defaults,
      ...candidateSnapshot.values,
    };
    const configParsed = this.schema.safeParse(mergedBase);
    if (!configParsed.success) {
      const errorMsg = configParsed.error.message;
      this.logger.warn(
        'Remote config values failed schema validation; keeping previous valid config',
        { version: candidateSnapshot.version, error: errorMsg },
      );
      return {
        ok: false,
        status: 'invalid_payload',
        fromCache: true,
        fallbackUsed: true,
        version: this.getVersion(),
        etag: this.getEtag(),
        error: errorMsg,
      };
    }

    this.remoteSnapshot = clonePlainJson(
      candidateSnapshot,
      'remoteConfigSnapshot',
    );
    this.recomputeEffectiveConfig();
    this.dirty = true;
    this.emit();

    this.logger.info('Remote config updated', {
      version: this.remoteSnapshot.version,
      etag: this.remoteSnapshot.etag,
    });

    return {
      ok: true,
      status: 'updated',
      fromCache: false,
      fallbackUsed: false,
      version: this.remoteSnapshot.version,
      etag: this.remoteSnapshot.etag,
    };
  }

  isDirty(): boolean {
    return this.dirty;
  }

  markClean(): void {
    this.dirty = false;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  snapshot(): RemoteConfigSnapshot | null {
    return this.remoteSnapshot !== null
      ? clonePlainJson(this.remoteSnapshot, 'remoteConfigSnapshot')
      : null;
  }

  restore(
    rawSnapshot: RemoteConfigSnapshot | null,
    options: { readonly preserveDirty?: boolean; readonly silent?: boolean } = {},
  ): void {
    if (rawSnapshot === null) {
      this.remoteSnapshot = null;
      this.recomputeEffectiveConfig();
    } else {
      const parsed = remoteConfigSnapshotSchema.parse(rawSnapshot);
      const mergedBase = {
        ...this.defaults,
        ...parsed.values,
      };
      const validConfig = this.schema.safeParse(mergedBase);
      if (!validConfig.success) {
        this.logger.warn(
          'Persisted remote config failed current schema validation; falling back to static defaults',
          { error: validConfig.error.message },
        );
        this.remoteSnapshot = null;
      } else {
        this.remoteSnapshot = clonePlainJson(parsed, 'remoteConfigSnapshot');
      }
      this.recomputeEffectiveConfig();
    }

    if (!options.preserveDirty) {
      this.dirty = false;
    }
    if (!options.silent) {
      this.emit();
    }
  }

  dispose(): void {
    this.listeners.clear();
  }

  private recomputeEffectiveConfig(): void {
    const baseMerged = {
      ...this.defaults,
      ...this.remoteSnapshot?.values,
    };
    const baseValidated = this.schema.safeParse(baseMerged);
    const validBase = baseValidated.success
      ? baseValidated.data
      : this.defaults;

    if (Object.keys(this.eventConfigOverrides).length === 0) {
      this.effectiveConfig = clonePlainJson(validBase, 'effectiveConfig');
      return;
    }

    const withOverrides = {
      ...validBase,
      ...this.eventConfigOverrides,
    };
    const overrideValidated = this.schema.safeParse(withOverrides);
    if (overrideValidated.success) {
      this.effectiveConfig = clonePlainJson(
        overrideValidated.data,
        'effectiveConfig',
      );
    } else {
      this.logger.warn(
        'Live event config overrides failed schema validation; ignoring event overrides',
        { error: overrideValidated.error.message },
      );
      this.effectiveConfig = clonePlainJson(validBase, 'effectiveConfig');
    }
  }

  private emit(): void {
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }
}
