import { ManualRequired, type PlatformAdapter } from './types';

/** Used until a platform has an API: the accounts service turns each call into a task for an admin. */
export class ManualPlatformAdapter implements PlatformAdapter {
  readonly mode = 'manual' as const;
  createAccount(): never { throw new ManualRequired(); }
  findAccount() { return Promise.resolve(null); }
  setAccessUntil(): never { throw new ManualRequired(); }
  setStatus(): never { throw new ManualRequired(); }
  resetPassword(): never { throw new ManualRequired(); }
  health() { return Promise.resolve(true); }
}
