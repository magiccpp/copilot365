export const EXIT = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  AUTH: 3,
  TIMEOUT: 4,
  BROWSER: 5,
};

export class CliError extends Error {
  constructor(message, { exitCode = EXIT.ERROR, cause, ...details } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'CliError';
    this.exitCode = exitCode;
    Object.assign(this, details);
  }
}

export function usageError(message) {
  return new CliError(message, { exitCode: EXIT.USAGE });
}

export function authError(message = 'Not signed in to Microsoft Copilot. Run "copilot365 login" first.') {
  return new CliError(message, { exitCode: EXIT.AUTH });
}

export function browserError(message, cause) {
  return new CliError(message, { exitCode: EXIT.BROWSER, cause });
}

export function timeoutError(message, details = {}) {
  return new CliError(message, { exitCode: EXIT.TIMEOUT, ...details });
}
