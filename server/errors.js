/**
 * Error type that can safely cross the HTTP / WebSocket boundary.
 * `status` is the HTTP status, `code` is a stable machine-readable value.
 */
export class BridgeError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.status = status;
    this.extra = extra;
  }

  toJSON() {
    return { code: this.code, message: this.message, ...this.extra };
  }
}

export function asBridgeError(error) {
  if (error instanceof BridgeError) return error;
  if (error && error.code && typeof error.status === 'number') {
    return new BridgeError(error.code, error.message, error.status, error.extra || {});
  }
  const message = error && error.message ? error.message : 'Unexpected bridge error';
  return new BridgeError('INTERNAL_ERROR', message, 500);
}
