/**
 * Contract every analytical platform adapter implements. The central system calls only these
 * operations; a new platform needs a new adapter (or the generic HTTP one), nothing else.
 */
export interface RemoteAccount {
  id: string;
  username: string;
  status: 'active' | 'disabled';
  access_until: string | null;
}

export interface CreateAccountInput {
  external_ref: string;       // our stable reference: the Telegram user id
  username: string;
  password: string;           // temporary; the platform must hash it and force a change on first login
  access_until: Date | null;
}

export interface PlatformAdapter {
  readonly mode: 'api' | 'manual';
  createAccount(input: CreateAccountInput, idempotencyKey: string): Promise<RemoteAccount>;
  findAccount(externalRef: string): Promise<RemoteAccount | null>;
  setAccessUntil(id: string, until: Date | null, idempotencyKey: string): Promise<void>;
  setStatus(id: string, status: 'active' | 'disabled', idempotencyKey: string): Promise<void>;
  resetPassword(id: string, password: string, idempotencyKey: string): Promise<void>;
  health(): Promise<boolean>;
}

/** Thrown by adapters. retryable = worth trying again later (timeouts, 5xx, 429). */
export class AdapterError extends Error {
  constructor(message: string, public readonly retryable: boolean, public readonly status?: number) {
    super(message);
  }
}

/** A platform without an API: every operation becomes a task for an admin. */
export class ManualRequired extends Error {
  constructor() {
    super('manual');
  }
}
