import {
  InferenceUIError,
  type ISOTimestamp,
  type Ref,
} from './contracts.ts';
import {
  assertAllowedFields,
  assertNonEmptyString,
  assertNullableString,
  assertPlainObject,
} from './validation.ts';

export type RegistryResourceKind =
  | 'models'
  | 'agents'
  | 'tools'
  | 'skills'
  | 'mcp'
  | 'plugins'
  | 'apps'
  | 'commands'
  | 'profiles';

const RESOURCE_KINDS: readonly RegistryResourceKind[] = [
  'models',
  'agents',
  'tools',
  'skills',
  'mcp',
  'plugins',
  'apps',
  'commands',
  'profiles',
];

const LIMIT_KEYS = [
  'minContextTokens',
  'minOutputTokens',
  'maxLatencyMs',
  'minRemainingRequests',
] as const;

export interface RegistryScope {
  consumerRef: Ref;
  workspaceRef: Ref | null;
  sessionRef?: Ref | null;
  accountRef?: Ref | null;
}

export interface RegistryResourceRequirement {
  kind: RegistryResourceKind;
  ref: Ref;
}

export interface RegistryLimits {
  minContextTokens?: number;
  minOutputTokens?: number;
  maxLatencyMs?: number;
  minRemainingRequests?: number;
}

export interface RegistryCompatibilityQuery {
  scope: RegistryScope;
  profileIds?: readonly Ref[];
  allowEmulated?: boolean;
  required: readonly string[];
  preferred?: readonly string[];
  resources?: readonly RegistryResourceRequirement[];
  limits?: RegistryLimits;
}

export interface RegistryCriterion {
  kind: string;
  id: string;
  state: 'satisfied' | 'unsatisfied' | 'unknown';
  value?: number;
  reason: string;
}

export type RegistryMatchStatus = 'eligible' | 'candidate' | 'unknown' | 'excluded';

export interface RegistryProfileMatch {
  profileId: Ref;
  origin?: string;
  status: RegistryMatchStatus;
  eligible: boolean;
  required: readonly RegistryCriterion[];
  preferred: readonly RegistryCriterion[];
}

export interface RegistryCompatibilityResult {
  schemaVersion: 'compatibility-search/v1';
  asOf: ISOTimestamp;
  results: readonly RegistryProfileMatch[];
}

export interface RegistryPort {
  search(
    query: RegistryCompatibilityQuery,
    signal?: AbortSignal,
  ): Promise<RegistryCompatibilityResult>;
}

export interface HttpRegistryPortOptions {
  baseUrl: string;
  mode?: 'catalog-search' | 'v1-match';
  bearerToken?: string;
  timeoutMs?: number;
  allowNonLoopback?: boolean;
  fetchImpl?: typeof fetch;
}

export interface CompatibilityReport {
  asOf: ISOTimestamp;
  eligible: readonly RegistryProfileMatch[];
  candidates: readonly RegistryProfileMatch[];
  unknown: readonly RegistryProfileMatch[];
  excluded: readonly RegistryProfileMatch[];
  raw: RegistryCompatibilityResult;
}

export interface ProfileEligibilityCheck {
  profileId: Ref;
  eligible: boolean;
  status: RegistryMatchStatus | 'not_found';
  reasons: readonly string[];
  match: RegistryProfileMatch | null;
}

export function validateRegistryQuery(
  input: unknown,
): RegistryCompatibilityQuery {
  const obj = assertPlainObject(input, 'registryQuery');
  assertAllowedFields(
    obj,
    ['scope', 'required'],
    ['profileIds', 'allowEmulated', 'preferred', 'resources', 'limits'],
    'registryQuery',
  );

  const scope = assertPlainObject(obj.scope, 'registryQuery.scope');
  assertAllowedFields(
    scope,
    ['consumerRef', 'workspaceRef'],
    ['sessionRef', 'accountRef'],
    'registryQuery.scope',
  );
  assertNonEmptyString(scope.consumerRef, 'registryQuery.scope.consumerRef');
  assertNullableString(scope.workspaceRef, 'registryQuery.scope.workspaceRef');
  if (scope.sessionRef !== undefined) {
    assertNullableString(scope.sessionRef, 'registryQuery.scope.sessionRef');
  }
  if (scope.accountRef !== undefined) {
    assertNullableString(scope.accountRef, 'registryQuery.scope.accountRef');
  }

  if (
    !Array.isArray(obj.required) ||
    obj.required.length === 0 ||
    obj.required.some((id) => typeof id !== 'string' || id.trim().length === 0)
  ) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'registryQuery.required must be a non-empty array of capability IDs',
    );
  }
  const preferred = obj.preferred === undefined ? [] : obj.preferred;
  if (
    !Array.isArray(preferred) ||
    preferred.some((id) => typeof id !== 'string' || id.trim().length === 0)
  ) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'registryQuery.preferred must be an array of capability IDs',
    );
  }
  const combined = [...obj.required, ...preferred];
  if (new Set(combined).size !== combined.length) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'registryQuery.required and preferred capability IDs must be unique and disjoint',
    );
  }

  if (obj.allowEmulated !== undefined && typeof obj.allowEmulated !== 'boolean') {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'registryQuery.allowEmulated must be boolean',
    );
  }

  if (obj.profileIds !== undefined) {
    if (
      !Array.isArray(obj.profileIds) ||
      obj.profileIds.some((id) => typeof id !== 'string' || id.trim().length === 0)
    ) {
      throw new InferenceUIError(
        'VALIDATION_ERROR',
        'registryQuery.profileIds must be an array of profile IDs',
      );
    }
  }

  if (obj.resources !== undefined) {
    if (!Array.isArray(obj.resources) || obj.resources.length > 64) {
      throw new InferenceUIError(
        'VALIDATION_ERROR',
        'registryQuery.resources must be an array of at most 64 items',
      );
    }
    const seenRes = new Set<string>();
    for (const rawRes of obj.resources) {
      const r = assertPlainObject(rawRes, 'registryQuery.resources[]');
      assertAllowedFields(r, ['kind', 'ref'], [], 'registryQuery.resources[]');
      if (!RESOURCE_KINDS.includes(r.kind as RegistryResourceKind)) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          `Unknown resource kind "${String(r.kind)}"`,
        );
      }
      assertNonEmptyString(r.ref, 'registryQuery.resources[].ref');
      const key = `${r.kind}:${r.ref}`;
      if (seenRes.has(key)) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          `Duplicate resource requirement "${key}"`,
        );
      }
      seenRes.add(key);
    }
  }

  if (obj.limits !== undefined) {
    const limits = assertPlainObject(obj.limits, 'registryQuery.limits');
    for (const [k, val] of Object.entries(limits)) {
      if (!(LIMIT_KEYS as readonly string[]).includes(k)) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          `Unknown quantitative limit "${k}"`,
        );
      }
      if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 1) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          `Limit "${k}" must be a positive safe integer`,
        );
      }
    }
  }

  return structuredClone(obj) as unknown as RegistryCompatibilityQuery;
}

function normalizeCompatibilityResult(raw: unknown): RegistryCompatibilityResult {
  const obj = assertPlainObject(raw, 'registryResponse');
  if (obj.schemaVersion !== 'compatibility-search/v1') {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'Registry response schemaVersion must be "compatibility-search/v1"',
    );
  }
  assertNonEmptyString(obj.asOf, 'registryResponse.asOf');
  if (!Array.isArray(obj.results)) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'registryResponse.results must be an array',
    );
  }
  for (const item of obj.results) {
    const m = assertPlainObject(item, 'registryResponse.results[]');
    assertNonEmptyString(m.profileId, 'result.profileId');
    if (!['eligible', 'candidate', 'unknown', 'excluded'].includes(String(m.status))) {
      throw new InferenceUIError(
        'VALIDATION_ERROR',
        `Invalid match status "${String(m.status)}"`,
      );
    }
    if (typeof m.eligible !== 'boolean') {
      throw new InferenceUIError('VALIDATION_ERROR', 'result.eligible must be boolean');
    }
    if (!Array.isArray(m.required) || !Array.isArray(m.preferred)) {
      throw new InferenceUIError(
        'VALIDATION_ERROR',
        'result.required and result.preferred must be arrays',
      );
    }
  }
  return structuredClone(obj) as unknown as RegistryCompatibilityResult;
}

function normalizeV1MatchResult(raw: unknown): RegistryCompatibilityResult {
  const obj = assertPlainObject(raw, 'v1MatchResponse');
  if (!Array.isArray(obj.eligible) || !Array.isArray(obj.excluded)) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'v1/match response must contain eligible and excluded arrays',
    );
  }

  const convertAssess = (item: unknown): RegistryCriterion => {
    const a = assertPlainObject(item, 'criterion');
    const id = assertNonEmptyString(a.id, 'criterion.id');
    const isOk = Boolean(a.eligible);
    const reasons = Array.isArray(a.reasons) ? a.reasons.map(String) : [];
    const unknownOnly = reasons.length > 0 && reasons.every((r) => r === 'unknown');
    return {
      kind: 'capability',
      id,
      state: isOk ? 'satisfied' : unknownOnly ? 'unknown' : 'unsatisfied',
      reason: isOk ? 'qualified' : reasons.join(',') || 'unverified',
    };
  };

  const results: RegistryProfileMatch[] = [];
  for (const rawProfile of [...obj.eligible, ...obj.excluded]) {
    const p = assertPlainObject(rawProfile, 'v1MatchProfile');
    const profileId = assertNonEmptyString(p.profileId, 'v1MatchProfile.profileId');
    const isEligible = Boolean(p.eligible);
    const required = (Array.isArray(p.required) ? p.required : []).map(convertAssess);
    const preferred = (Array.isArray(p.preferred) ? p.preferred : []).map(convertAssess);
    const status: RegistryMatchStatus = isEligible
      ? 'eligible'
      : required.some((c) => c.state === 'unsatisfied')
        ? 'excluded'
        : 'unknown';
    results.push({
      profileId,
      origin: 'trusted',
      status,
      eligible: isEligible,
      required,
      preferred,
    });
  }

  return {
    schemaVersion: 'compatibility-search/v1',
    asOf: new Date().toISOString(),
    results,
  };
}

export function createHttpRegistryPort(
  options: HttpRegistryPortOptions,
): RegistryPort {
  assertNonEmptyString(options.baseUrl, 'baseUrl');
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(options.baseUrl);
  } catch {
    throw new InferenceUIError('VALIDATION_ERROR', `Invalid baseUrl "${options.baseUrl}"`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      `Unsupported Registry URL protocol "${parsedUrl.protocol}"`,
    );
  }
  const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(
    parsedUrl.hostname,
  );
  if (!isLoopback && options.allowNonLoopback !== true) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      `Refusing non-loopback Registry host "${parsedUrl.hostname}" without allowNonLoopback=true`,
    );
  }

  const mode = options.mode ?? 'catalog-search';
  const timeoutMs = options.timeoutMs ?? 5000;
  const fetchFn = options.fetchImpl ?? fetch;

  return {
    async search(query, signal) {
      const validated = validateRegistryQuery(query);
      if (
        mode === 'v1-match' &&
        (validated.resources !== undefined ||
          validated.limits !== undefined ||
          validated.profileIds !== undefined)
      ) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          'v1-match mode does not support resources, limits, or profileIds filters',
        );
      }

      const path = mode === 'catalog-search' ? '/v1/catalog/search' : '/v1/match';
      const targetUrl = new URL(path, parsedUrl).toString();
      const bodyPayload =
        mode === 'catalog-search'
          ? validated
          : {
              required: validated.required,
              scope: validated.scope,
              ...(validated.preferred ? { preferred: validated.preferred } : {}),
              ...(validated.allowEmulated !== undefined
                ? { allowEmulated: validated.allowEmulated }
                : {}),
            };

      const timeoutController = new AbortController();
      const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
      const combinedSignal = signal
        ? AbortSignal.any([signal, timeoutController.signal])
        : timeoutController.signal;

      try {
        const headers: Record<string, string> = {
          'content-type': 'application/json',
        };
        if (options.bearerToken) {
          headers.authorization = `Bearer ${options.bearerToken}`;
        }

        const res = await fetchFn(targetUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(bodyPayload),
          signal: combinedSignal,
        });

        if (!res.ok) {
          throw new InferenceUIError(
            'INVALID_REFERENCE',
            `Inference Registry returned HTTP ${res.status} on ${path}`,
            { status: res.status, path },
          );
        }

        const data = await res.json();
        return mode === 'catalog-search'
          ? normalizeCompatibilityResult(data)
          : normalizeV1MatchResult(data);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * Read-only adapter over Inference Registry.
 * Preserves Inference Registry as sole discovery/qualification authority;
 * never ranks, mutates profiles, or selects a silent fallback provider.
 */
export function createRegistryBridge(port: RegistryPort) {
  return {
    async checkCompatibility(
      query: RegistryCompatibilityQuery,
      signal?: AbortSignal,
    ): Promise<CompatibilityReport> {
      const validated = validateRegistryQuery(query);
      const raw = normalizeCompatibilityResult(await port.search(validated, signal));
      return {
        asOf: raw.asOf,
        eligible: raw.results.filter((r) => r.status === 'eligible' && r.eligible),
        candidates: raw.results.filter((r) => r.status === 'candidate'),
        unknown: raw.results.filter((r) => r.status === 'unknown'),
        excluded: raw.results.filter((r) => r.status === 'excluded'),
        raw,
      };
    },

    async verifyProfileEligible(
      query: RegistryCompatibilityQuery,
      profileId: Ref,
      signal?: AbortSignal,
    ): Promise<ProfileEligibilityCheck> {
      assertNonEmptyString(profileId, 'profileId');
      const report = await this.checkCompatibility(query, signal);
      const match =
        report.raw.results.find((r) => r.profileId === profileId) ?? null;
      if (!match) {
        return {
          profileId,
          eligible: false,
          status: 'not_found',
          reasons: ['profile_not_in_scope_or_absent'],
          match: null,
        };
      }
      const reasons = match.required
        .filter((c) => c.state !== 'satisfied')
        .map((c) => `${c.id}:${c.state}:${c.reason}`);
      return {
        profileId,
        eligible: match.eligible && match.status === 'eligible',
        status: match.status,
        reasons,
        match: structuredClone(match),
      };
    },
  };
}

export type RegistryBridge = ReturnType<typeof createRegistryBridge>;
