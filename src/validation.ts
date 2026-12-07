import { IUI_DECLARATIVE_DIALECT, validateDeclarativeSpec } from './declarative.ts';
import {
  InferenceUIError,
  type Actor,
  type ArtifactKind,
  type ArtifactOrigin,
  type BranchStatus,
  type ConvergenceStrategy,
  type InferenceRunReference,
  type InferenceRunStatus,
  type InteractionEdgeKind,
  type InteractionEvent,
  type InteractionNodePayload,
  type NativeSessionBinding,
  type PendingApprovalRef,
  type RunError,
  type SurfaceDescriptor,
  type SurfaceStatus,
} from './contracts.ts';

const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

export const TERMINAL_RUN_STATUSES: readonly InferenceRunStatus[] = [
  'completed',
  'failed',
  'cancelled',
];

export const CAUSAL_EDGE_KINDS: readonly InteractionEdgeKind[] = [
  'sequence',
  'branch_fork',
  'convergence_input',
];

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    return false;
  }
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function assertPlainObject(
  v: unknown,
  label: string,
): Record<string, unknown> {
  if (!isPlainObject(v)) {
    throw new InferenceUIError('VALIDATION_ERROR', `${label} must be a plain object`);
  }
  return v;
}

export function assertNonEmptyString(v: unknown, label: string): string {
  if (typeof v !== 'string' || v.trim().length === 0 || v.includes('\0')) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      `${label} must be a non-empty string without NUL`,
    );
  }
  return v;
}

export function assertNullableString(v: unknown, label: string): string | null {
  if (v === null) {
    return null;
  }
  return assertNonEmptyString(v, label);
}

export function assertTimestamp(v: unknown, label: string): string {
  if (
    typeof v !== 'string' ||
    !ISO_TIMESTAMP_RE.test(v) ||
    !Number.isFinite(Date.parse(v))
  ) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      `${label} must be a valid ISO-8601 timestamp`,
    );
  }
  return v;
}

export function assertSha256OrNull(v: unknown, label: string): string | null {
  if (v === null) {
    return null;
  }
  if (typeof v !== 'string' || !SHA256_HEX_RE.test(v)) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      `${label} must be null or 64 lowercase hex characters`,
    );
  }
  return v;
}

export function assertAllowedFields(
  obj: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string,
): void {
  for (const key of required) {
    if (!Object.hasOwn(obj, key) || obj[key] === undefined) {
      throw new InferenceUIError(
        'VALIDATION_ERROR',
        `${label} is missing required field "${key}"`,
      );
    }
  }
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new InferenceUIError(
        'VALIDATION_ERROR',
        `${label} contains unknown field "${key}"`,
      );
    }
  }
}

export function validateJsonSafe(v: unknown, label: string, seen = new Set<unknown>()): void {
  if (
    v === null ||
    typeof v === 'string' ||
    typeof v === 'boolean'
  ) {
    return;
  }
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) {
      throw new InferenceUIError('VALIDATION_ERROR', `${label} contains non-finite number`);
    }
    return;
  }
  if (typeof v !== 'object') {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      `${label} contains unsupported JSON value of type ${typeof v}`,
    );
  }
  if (seen.has(v)) {
    throw new InferenceUIError('VALIDATION_ERROR', `${label} contains a circular reference`);
  }
  seen.add(v);
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i += 1) {
      validateJsonSafe(v[i], `${label}[${i}]`, seen);
    }
  } else {
    const obj = assertPlainObject(v, label);
    for (const key of Object.keys(obj)) {
      if (obj[key] !== undefined) {
        validateJsonSafe(obj[key], `${label}.${key}`, seen);
      }
    }
  }
  seen.delete(v);
}

export function validateActor(v: unknown, label = 'actor'): Actor {
  const obj = assertPlainObject(v, label);
  assertAllowedFields(obj, ['kind', 'id'], ['label'], label);
  if (!['user', 'agent', 'system', 'runtime'].includes(String(obj.kind))) {
    throw new InferenceUIError('VALIDATION_ERROR', `${label}.kind is invalid`);
  }
  assertNonEmptyString(obj.id, `${label}.id`);
  if (obj.label !== undefined) {
    assertNonEmptyString(obj.label, `${label}.label`);
  }
  return obj as unknown as Actor;
}

export function validateNativeSessionBinding(
  v: unknown,
  label = 'nativeSessionBinding',
): NativeSessionBinding {
  const obj = assertPlainObject(v, label);
  assertAllowedFields(obj, ['mode', 'providerSessionRef'], ['connectorId'], label);
  const mode = obj.mode;
  if (mode !== 'none' && mode !== 'ephemeral' && mode !== 'attached') {
    throw new InferenceUIError('VALIDATION_ERROR', `${label}.mode is invalid`);
  }
  const providerSessionRef = assertNullableString(
    obj.providerSessionRef,
    `${label}.providerSessionRef`,
  );
  if (mode === 'none' && providerSessionRef !== null) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      `${label}.providerSessionRef must be null when mode is "none"`,
    );
  }
  if (mode === 'attached' && providerSessionRef === null) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      `${label}.providerSessionRef is required when mode is "attached"`,
    );
  }
  if (obj.connectorId !== undefined) {
    assertNonEmptyString(obj.connectorId, `${label}.connectorId`);
  }
  return obj as unknown as NativeSessionBinding;
}

export function validateSurfaceDescriptor(
  v: unknown,
  label = 'descriptor',
): SurfaceDescriptor {
  const obj = assertPlainObject(v, label);
  const mode = obj.mode;
  if (mode === 'component-based') {
    assertAllowedFields(obj, ['mode', 'componentId', 'props'], [], label);
    assertNonEmptyString(obj.componentId, `${label}.componentId`);
    validateJsonSafe(assertPlainObject(obj.props, `${label}.props`), `${label}.props`);
    return obj as unknown as SurfaceDescriptor;
  }
  if (mode === 'declarative') {
    assertAllowedFields(obj, ['mode', 'dialect', 'spec'], [], label);
    assertNonEmptyString(obj.dialect, `${label}.dialect`);
    if (obj.dialect === IUI_DECLARATIVE_DIALECT) validateDeclarativeSpec(obj.spec);
    else validateJsonSafe(assertPlainObject(obj.spec, `${label}.spec`), `${label}.spec`);
    return obj as unknown as SurfaceDescriptor;
  }
  if (mode === 'code-based') {
    assertAllowedFields(
      obj,
      ['mode', 'runtime', 'sandboxPolicy', 'entryRef'],
      ['digest'],
      label,
    );
    assertNonEmptyString(obj.runtime, `${label}.runtime`);
    assertNonEmptyString(obj.sandboxPolicy, `${label}.sandboxPolicy`);
    assertNonEmptyString(obj.entryRef, `${label}.entryRef`);
    if (obj.digest !== undefined) {
      if (typeof obj.digest !== 'string' || !SHA256_HEX_RE.test(obj.digest)) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          `${label}.digest must be 64 lowercase hex characters`,
        );
      }
    }
    return obj as unknown as SurfaceDescriptor;
  }
  throw new InferenceUIError(
    'VALIDATION_ERROR',
    `${label}.mode must be "component-based", "declarative", or "code-based"`,
  );
}

export function validatePendingApproval(
  v: unknown,
  at: string,
  label = 'approval',
): PendingApprovalRef {
  const obj = assertPlainObject(v, label);
  assertAllowedFields(
    obj,
    ['id', 'executionId', 'nativeRequestRef', 'description', 'expiresAt', 'options'],
    ['schemaVersion'],
    label,
  );
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== 'approval/v1') {
    throw new InferenceUIError('VALIDATION_ERROR', `${label}.schemaVersion must be "approval/v1"`);
  }
  assertNonEmptyString(obj.id, `${label}.id`);
  assertNonEmptyString(obj.executionId, `${label}.executionId`);
  assertNonEmptyString(obj.nativeRequestRef, `${label}.nativeRequestRef`);
  assertNonEmptyString(obj.description, `${label}.description`);
  const expiresAt = assertTimestamp(obj.expiresAt, `${label}.expiresAt`);
  if (Date.parse(expiresAt) <= Date.parse(at)) {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      `${label}.expiresAt must be strictly after event timestamp`,
    );
  }
  if (
    !Array.isArray(obj.options) ||
    obj.options.length === 0 ||
    obj.options.some((o) => o !== 'approve' && o !== 'reject')
  ) {
    throw new InferenceUIError('VALIDATION_ERROR', `${label}.options is invalid`);
  }
  return obj as unknown as PendingApprovalRef;
}

export function validateRunError(v: unknown, label = 'error'): RunError {
  const obj = assertPlainObject(v, label);
  assertAllowedFields(obj, ['code', 'message', 'at'], [], label);
  assertNonEmptyString(obj.code, `${label}.code`);
  assertNonEmptyString(obj.message, `${label}.message`);
  assertTimestamp(obj.at, `${label}.at`);
  return obj as unknown as RunError;
}

export function validateNodePayload(
  v: unknown,
  label = 'payload',
): InteractionNodePayload {
  const obj = assertPlainObject(v, label);
  const kind = obj.kind;
  switch (kind) {
    case 'root': {
      assertAllowedFields(obj, ['kind', 'goal'], ['metadata'], label);
      assertNonEmptyString(obj.goal, `${label}.goal`);
      if (obj.metadata !== undefined) {
        validateJsonSafe(
          assertPlainObject(obj.metadata, `${label}.metadata`),
          `${label}.metadata`,
        );
      }
      break;
    }
    case 'chat_turn': {
      assertAllowedFields(obj, ['kind', 'role', 'content'], [], label);
      if (!['user', 'assistant', 'system'].includes(String(obj.role))) {
        throw new InferenceUIError('VALIDATION_ERROR', `${label}.role is invalid`);
      }
      assertNonEmptyString(obj.content, `${label}.content`);
      break;
    }
    case 'surface_mutation': {
      assertAllowedFields(
        obj,
        ['kind', 'surfaceId', 'patch', 'triggerInference'],
        [],
        label,
      );
      assertNonEmptyString(obj.surfaceId, `${label}.surfaceId`);
      validateJsonSafe(assertPlainObject(obj.patch, `${label}.patch`), `${label}.patch`);
      if (obj.triggerInference !== false) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          `${label}.triggerInference must be false`,
        );
      }
      break;
    }
    case 'surface_projection': {
      assertAllowedFields(obj, ['kind', 'surfaceId', 'mode'], [], label);
      assertNonEmptyString(obj.surfaceId, `${label}.surfaceId`);
      if (
        obj.mode !== 'component-based' &&
        obj.mode !== 'declarative' &&
        obj.mode !== 'code-based'
      ) {
        throw new InferenceUIError('VALIDATION_ERROR', `${label}.mode is invalid`);
      }
      break;
    }
    case 'inference_dispatch': {
      assertAllowedFields(obj, ['kind', 'intent', 'dispatchedRunIds'], [], label);
      assertNonEmptyString(obj.intent, `${label}.intent`);
      if (
        !Array.isArray(obj.dispatchedRunIds) ||
        obj.dispatchedRunIds.some((id) => typeof id !== 'string' || id.trim().length === 0)
      ) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          `${label}.dispatchedRunIds must be an array of non-empty IDs`,
        );
      }
      break;
    }
    case 'approval_request': {
      assertAllowedFields(obj, ['kind', 'runId', 'approval'], [], label);
      assertNonEmptyString(obj.runId, `${label}.runId`);
      assertPlainObject(obj.approval, `${label}.approval`);
      break;
    }
    case 'approval_decision': {
      assertAllowedFields(obj, ['kind', 'runId', 'approvalId', 'decision'], [], label);
      assertNonEmptyString(obj.runId, `${label}.runId`);
      assertNonEmptyString(obj.approvalId, `${label}.approvalId`);
      if (obj.decision !== 'approve' && obj.decision !== 'reject') {
        throw new InferenceUIError('VALIDATION_ERROR', `${label}.decision is invalid`);
      }
      break;
    }
    case 'artifact_emission': {
      assertAllowedFields(obj, ['kind', 'artifactId'], ['runId'], label);
      assertNonEmptyString(obj.artifactId, `${label}.artifactId`);
      if (obj.runId !== undefined) {
        assertNonEmptyString(obj.runId, `${label}.runId`);
      }
      break;
    }
    case 'convergence': {
      assertAllowedFields(
        obj,
        ['kind', 'strategy', 'summary', 'sourceBranchIds', 'sourceNodeIds'],
        [],
        label,
      );
      if (!['synthesis', 'comparison', 'selection', 'custom'].includes(String(obj.strategy))) {
        throw new InferenceUIError('VALIDATION_ERROR', `${label}.strategy is invalid`);
      }
      assertNonEmptyString(obj.summary, `${label}.summary`);
      if (
        !Array.isArray(obj.sourceBranchIds) ||
        obj.sourceBranchIds.some((id) => typeof id !== 'string' || id.trim().length === 0) ||
        !Array.isArray(obj.sourceNodeIds) ||
        obj.sourceNodeIds.some((id) => typeof id !== 'string' || id.trim().length === 0)
      ) {
        throw new InferenceUIError(
          'VALIDATION_ERROR',
          `${label}.sourceBranchIds and sourceNodeIds must be non-empty ID arrays`,
        );
      }
      break;
    }
    case 'system_note': {
      assertAllowedFields(obj, ['kind', 'message'], ['metadata'], label);
      assertNonEmptyString(obj.message, `${label}.message`);
      if (obj.metadata !== undefined) {
        validateJsonSafe(
          assertPlainObject(obj.metadata, `${label}.metadata`),
          `${label}.metadata`,
        );
      }
      break;
    }
    default:
      throw new InferenceUIError(
        'VALIDATION_ERROR',
        `${label}.kind "${String(kind)}" is unknown`,
      );
  }
  return obj as unknown as InteractionNodePayload;
}

export function validateBranchStatus(v: unknown, label = 'status'): BranchStatus {
  if (!['active', 'paused', 'failed', 'converged', 'archived'].includes(String(v))) {
    throw new InferenceUIError('VALIDATION_ERROR', `${label} is invalid`);
  }
  return v as BranchStatus;
}

export function validateSurfaceStatus(v: unknown, label = 'status'): SurfaceStatus {
  if (!['active', 'superseded', 'archived'].includes(String(v))) {
    throw new InferenceUIError('VALIDATION_ERROR', `${label} is invalid`);
  }
  return v as SurfaceStatus;
}

export function validateConvergenceStrategy(
  v: unknown,
  label = 'strategy',
): ConvergenceStrategy {
  if (!['synthesis', 'comparison', 'selection', 'custom'].includes(String(v))) {
    throw new InferenceUIError('VALIDATION_ERROR', `${label} is invalid`);
  }
  return v as ConvergenceStrategy;
}

export function validateArtifactKind(v: unknown, label = 'artifactKind'): ArtifactKind {
  if (!['code', 'document', 'image', 'file', 'data', 'other'].includes(String(v))) {
    throw new InferenceUIError('VALIDATION_ERROR', `${label} is invalid`);
  }
  return v as ArtifactKind;
}

export function validateArtifactOrigin(v: unknown, label = 'origin'): ArtifactOrigin {
  if (
    !['inference-run', 'local-interaction', 'convergence', 'external'].includes(String(v))
  ) {
    throw new InferenceUIError('VALIDATION_ERROR', `${label} is invalid`);
  }
  return v as ArtifactOrigin;
}

export function validateRunStatus(v: unknown, label = 'status'): InferenceRunStatus {
  if (
    ![
      'created',
      'authorizing',
      'running',
      'awaiting_approval',
      'cancelling',
      'disconnected',
      'completed',
      'failed',
      'cancelled',
    ].includes(String(v))
  ) {
    throw new InferenceUIError('VALIDATION_ERROR', `${label} is invalid`);
  }
  return v as InferenceRunStatus;
}

export function assertValidRunTransition(
  current: InferenceRunReference,
  nextStatus: InferenceRunStatus,
  executionSeq: number,
  at: string,
  options: {
    textDelta?: string;
    pendingApproval?: PendingApprovalRef | null;
    approvalDecision?: { approvalId: string; decision: 'approve' | 'reject' };
    reconciledFromDisconnected?: boolean;
  },
): void {
  if (!Number.isSafeInteger(executionSeq) || executionSeq !== current.lastExecutionSeq + 1) {
    throw new InferenceUIError(
      'INVALID_RUN_TRANSITION',
      `Run ${current.id} expected executionSeq ${current.lastExecutionSeq + 1}, got ${executionSeq}`,
      { runId: current.id, expectedSeq: current.lastExecutionSeq + 1, gotSeq: executionSeq },
    );
  }
  if (TERMINAL_RUN_STATUSES.includes(current.status)) {
    throw new InferenceUIError(
      'TERMINAL_RUN',
      `Run ${current.id} is already in terminal status "${current.status}"`,
      { runId: current.id, status: current.status },
    );
  }

  const from = current.status;
  if (options.reconciledFromDisconnected) {
    if (from !== 'disconnected') {
      throw new InferenceUIError(
        'INVALID_RUN_TRANSITION',
        `Run ${current.id} cannot reconcile from status "${from}"`,
      );
    }
    if (
      ![
        'running',
        'awaiting_approval',
        'cancelling',
        'completed',
        'failed',
        'cancelled',
      ].includes(nextStatus)
    ) {
      throw new InferenceUIError(
        'INVALID_RUN_TRANSITION',
        `Invalid reconciled remote status "${nextStatus}"`,
      );
    }
    if (nextStatus === 'awaiting_approval') {
      const approval = options.pendingApproval ?? current.pendingApproval;
      if (!approval || Date.parse(at) >= Date.parse(approval.expiresAt)) {
        throw new InferenceUIError(
          'INVALID_RUN_TRANSITION',
          'Reconciliation to awaiting_approval requires a non-expired approval snapshot',
        );
      }
    }
    return;
  }

  if (nextStatus === 'created') {
    throw new InferenceUIError('INVALID_RUN_TRANSITION', 'Cannot transition back to created');
  }
  if (nextStatus === 'authorizing') {
    if (from !== 'created') {
      throw new InferenceUIError(
        'INVALID_RUN_TRANSITION',
        `Cannot transition from "${from}" to "authorizing"`,
      );
    }
    return;
  }
  if (nextStatus === 'running') {
    if (from === 'authorizing') {
      if (options.textDelta !== undefined || options.approvalDecision !== undefined) {
        throw new InferenceUIError(
          'INVALID_RUN_TRANSITION',
          'Transition authorizing -> running cannot carry textDelta or approvalDecision',
        );
      }
      return;
    }
    if (from === 'running') {
      return;
    }
    if (from === 'awaiting_approval') {
      const decision = options.approvalDecision;
      if (!decision || !current.pendingApproval) {
        throw new InferenceUIError(
          'INVALID_RUN_TRANSITION',
          'Resuming from awaiting_approval requires approvalDecision',
        );
      }
      if (decision.approvalId !== current.pendingApproval.id) {
        throw new InferenceUIError(
          'INVALID_RUN_TRANSITION',
          `Approval ID mismatch: expected ${current.pendingApproval.id}, got ${decision.approvalId}`,
        );
      }
      if (!current.pendingApproval.options.includes(decision.decision)) {
        throw new InferenceUIError(
          'INVALID_RUN_TRANSITION',
          `Approval decision "${decision.decision}" is not permitted`,
        );
      }
      if (Date.parse(at) >= Date.parse(current.pendingApproval.expiresAt)) {
        throw new InferenceUIError(
          'INVALID_RUN_TRANSITION',
          `Approval ${current.pendingApproval.id} has expired`,
        );
      }
      return;
    }
    throw new InferenceUIError(
      'INVALID_RUN_TRANSITION',
      `Cannot transition from "${from}" to "running"`,
    );
  }
  if (nextStatus === 'awaiting_approval') {
    if (from !== 'running' || !options.pendingApproval) {
      throw new InferenceUIError(
        'INVALID_RUN_TRANSITION',
        'awaiting_approval requires current status "running" and pendingApproval',
      );
    }
    if (options.pendingApproval.executionId !== current.executionId) {
      throw new InferenceUIError(
        'INVALID_RUN_TRANSITION',
        'pendingApproval.executionId does not match run.executionId',
      );
    }
    validatePendingApproval(options.pendingApproval, at, 'pendingApproval');
    return;
  }
  if (nextStatus === 'cancelling') {
    if (from !== 'running' && from !== 'awaiting_approval' && from !== 'cancelling') {
      throw new InferenceUIError(
        'INVALID_RUN_TRANSITION',
        `Cannot transition from "${from}" to "cancelling"`,
      );
    }
    return;
  }
  if (nextStatus === 'disconnected') {
    if (!['authorizing', 'running', 'awaiting_approval', 'cancelling'].includes(from)) {
      throw new InferenceUIError(
        'INVALID_RUN_TRANSITION',
        `Cannot disconnect from "${from}"`,
      );
    }
    return;
  }
  if (nextStatus === 'completed' || nextStatus === 'failed' || nextStatus === 'cancelled') {
    if (!['authorizing', 'running', 'awaiting_approval', 'cancelling'].includes(from)) {
      throw new InferenceUIError(
        'INVALID_RUN_TRANSITION',
        `Cannot reach terminal status "${nextStatus}" from "${from}"`,
      );
    }
    if (nextStatus === 'completed' && from === 'authorizing') {
      throw new InferenceUIError(
        'INVALID_RUN_TRANSITION',
        'Cannot complete an execution that never started',
      );
    }
  }
}

export function validateEventStructure(v: unknown): InteractionEvent {
  const obj = assertPlainObject(v, 'event');
  if (obj.schemaVersion !== 'interaction-event/v1') {
    throw new InferenceUIError(
      'VALIDATION_ERROR',
      'event.schemaVersion must be "interaction-event/v1"',
    );
  }
  assertNonEmptyString(obj.id, 'event.id');
  assertNonEmptyString(obj.graphId, 'event.graphId');
  if (typeof obj.seq !== 'number' || !Number.isSafeInteger(obj.seq) || obj.seq < 1) {
    throw new InferenceUIError(
      'SEQUENCE_ERROR',
      'event.seq must be a positive safe integer',
    );
  }
  assertTimestamp(obj.at, 'event.at');
  validateActor(obj.actor, 'event.actor');
  if (obj.causationEventId !== undefined) {
    assertNonEmptyString(obj.causationEventId, 'event.causationEventId');
  }
  assertNonEmptyString(obj.kind, 'event.kind');
  validateJsonSafe(obj, 'event');
  return obj as unknown as InteractionEvent;
}
