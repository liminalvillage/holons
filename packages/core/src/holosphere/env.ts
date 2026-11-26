// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Deployment-environment isolation for Holosphere.
 *
 * ONE place reads `HOLONS_ENV` / `HOLONS_ALLOW_PROD_WRITES`. Non-production
 * environments must never write to the live namespace by accident.
 *
 * Unset `HOLONS_ENV` keeps legacy behaviour (treated as `production`, no
 * guard) so existing community deployments run unchanged. Set it explicitly
 * to `development` or `staging` to enable the guard.
 */

export type HolonsEnvironment = 'development' | 'staging' | 'production';

/** The live production namespace. */
export const PRODUCTION_NAMESPACE = 'Holons';

/** Default namespace per environment (used when no namespace is configured). */
export const DEFAULT_NAMESPACE: Record<HolonsEnvironment, string> = {
  development: 'HolonsDebug',
  staging: 'HolonsStaging',
  production: PRODUCTION_NAMESPACE,
};

export interface EnvLike {
  [key: string]: string | undefined;
}

/** Best-effort env source: `process.env` when present (Node), else empty. */
export function defaultEnv(): EnvLike {
  const p = (globalThis as { process?: { env?: EnvLike } }).process;
  return p?.env ?? {};
}

/** Parse `HOLONS_ENV`. Unset/empty → `production` (legacy); invalid → throws. */
export function resolveEnvironment(env: EnvLike = defaultEnv()): HolonsEnvironment {
  const raw = (env.HOLONS_ENV ?? '').trim().toLowerCase();
  if (!raw) return 'production';
  if (raw === 'development' || raw === 'staging' || raw === 'production') return raw;
  throw new Error(
    `Invalid HOLONS_ENV "${env.HOLONS_ENV}": expected development, staging or production.`
  );
}

/** Namespace to use when the caller does not name one. */
export function defaultNamespace(env: EnvLike = defaultEnv()): string {
  return env.HOLONS_APP?.trim() || DEFAULT_NAMESPACE[resolveEnvironment(env)];
}

/**
 * Throw unless `appName` may be written in the current environment.
 * Non-production envs may not use the production namespace unless
 * `HOLONS_ALLOW_PROD_WRITES=1`.
 */
export function assertNamespaceAllowed(appName: string, env: EnvLike = defaultEnv()): void {
  const environment = resolveEnvironment(env);
  if (environment === 'production') return;
  if (appName !== PRODUCTION_NAMESPACE) return;
  if (env.HOLONS_ALLOW_PROD_WRITES === '1') return;
  throw new Error(
    `Refusing to use the production namespace "${PRODUCTION_NAMESPACE}" in HOLONS_ENV=${environment}. ` +
      `Use "${DEFAULT_NAMESPACE[environment]}" (set HOLONS_APP), or set HOLONS_ALLOW_PROD_WRITES=1 to override deliberately.`
  );
}
