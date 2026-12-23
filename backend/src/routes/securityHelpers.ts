import path from 'node:path';
import { ALL_PERMISSIONS } from '../permissions.js';

export type LoginRateBucket = {
  attempts: number[];
  blockedUntil: number;
};

export interface LoginRateLimiterOptions {
  windowMs: number;
  maxAttempts: number;
  blockMs: number;
  maxEntries?: number;
}

const DEFAULT_MAX_RATE_LIMIT_ENTRIES = 10_000;

export class LoginRateLimiter {
  private readonly windowMs: number;
  private readonly maxAttempts: number;
  private readonly blockMs: number;
  private readonly maxEntries: number;
  private readonly byIp = new Map<string, LoginRateBucket>();
  private readonly byIdentifier = new Map<string, LoginRateBucket>();

  constructor(options: LoginRateLimiterOptions) {
    this.windowMs = options.windowMs;
    this.maxAttempts = options.maxAttempts;
    this.blockMs = options.blockMs;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_RATE_LIMIT_ENTRIES);
  }

  private pruneBucket(bucket: LoginRateBucket, now: number): void {
    const minTs = now - this.windowMs;
    bucket.attempts = bucket.attempts.filter((ts) => ts >= minTs);
    if (bucket.blockedUntil <= now) {
      bucket.blockedUntil = 0;
    }
  }

  private pruneMap(map: Map<string, LoginRateBucket>, now: number): void {
    for (const [key, bucket] of map) {
      this.pruneBucket(bucket, now);
      if (bucket.attempts.length === 0 && bucket.blockedUntil === 0) {
        map.delete(key);
      }
    }

    while (map.size >= this.maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }

  private getOrCreateBucket(map: Map<string, LoginRateBucket>, key: string, now: number): LoginRateBucket {
    let bucket = map.get(key);
    if (bucket) {
      // Refresh insertion order for LRU-like eviction.
      map.delete(key);
      map.set(key, bucket);
      return bucket;
    }

    if (map.size >= this.maxEntries) {
      this.pruneMap(map, now);
    }

    bucket = { attempts: [], blockedUntil: 0 };
    map.set(key, bucket);
    return bucket;
  }

  private getBucketRetryAfterMs(map: Map<string, LoginRateBucket>, key: string, now: number): number {
    const bucket = map.get(key);
    if (!bucket) return 0;

    this.pruneBucket(bucket, now);
    if (bucket.attempts.length === 0 && bucket.blockedUntil === 0) {
      map.delete(key);
      return 0;
    }

    return bucket.blockedUntil > now ? bucket.blockedUntil - now : 0;
  }

  private registerBucketFailure(map: Map<string, LoginRateBucket>, key: string, now: number): void {
    const bucket = this.getOrCreateBucket(map, key, now);
    this.pruneBucket(bucket, now);
    bucket.attempts.push(now);

    if (bucket.attempts.length >= this.maxAttempts) {
      bucket.blockedUntil = now + this.blockMs;
      bucket.attempts = [];
    }
  }

  getRetryAfterMs(ipKey: string, identifier: string, now = Date.now()): number {
    const idKey = identifier.toLowerCase();
    return Math.max(
      this.getBucketRetryAfterMs(this.byIp, ipKey, now),
      this.getBucketRetryAfterMs(this.byIdentifier, idKey, now)
    );
  }

  recordFailure(ipKey: string, identifier: string, now = Date.now()): void {
    const idKey = identifier.toLowerCase();
    this.registerBucketFailure(this.byIp, ipKey, now);
    this.registerBucketFailure(this.byIdentifier, idKey, now);
  }

  clearIdentifier(identifier: string): void {
    this.byIdentifier.delete(identifier.toLowerCase());
  }

  getSizes(): { ip: number; identifier: number } {
    return {
      ip: this.byIp.size,
      identifier: this.byIdentifier.size,
    };
  }
}

export type PermissionGrantValidationResult =
  | { ok: true }
  | { ok: false; status: 400 | 403; error: string };

export function validateGlobalPermissionsGrant(params: {
  requested: readonly string[];
  isRoot: boolean;
  callerPermissions: readonly string[];
  allPermissions?: ReadonlySet<string>;
}): PermissionGrantValidationResult {
  const allPerms = params.allPermissions ?? ALL_PERMISSIONS;

  if (params.requested.includes('*')) {
    return {
      ok: false,
      status: 400,
      error: 'Wildcard permission "*" is reserved for root',
    };
  }

  for (const perm of params.requested) {
    if (!allPerms.has(perm)) {
      return {
        ok: false,
        status: 400,
        error: `Unknown permission: ${perm}`,
      };
    }
  }

  if (!params.isRoot) {
    const held = new Set(params.callerPermissions);
    if (!held.has('*')) {
      for (const perm of params.requested) {
        if (!held.has(perm)) {
          return {
            ok: false,
            status: 403,
            error: `Cannot grant permission you do not hold: ${perm}`,
          };
        }
      }
    }
  }

  return { ok: true };
}

const ACTIVE_CONTENT_EXTENSIONS = new Set(['.html', '.htm', '.js', '.mjs', '.xml', '.svg']);

export function getSafeInlineFileHeaders(
  filename: string,
  defaultContentType: string
): Record<string, string> {
  const ext = path.posix.extname(filename).toLowerCase();
  if (ACTIVE_CONTENT_EXTENSIONS.has(ext)) {
    return {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Security-Policy': 'sandbox',
      'X-Content-Type-Options': 'nosniff',
    };
  }

  return {
    'Content-Type': defaultContentType,
    'X-Content-Type-Options': 'nosniff',
  };
}
