/**
 * Typed error raised when the Nulth SDK is misconfigured.
 *
 * Used, for example, when a requested manifest pricing mode is absent.
 */
export class NulthConfigurationError extends Error {
  readonly code: string;
  readonly mode?: string;

  constructor(message: string, options: { code?: string; mode?: string } = {}) {
    super(message);
    this.name = "NulthConfigurationError";
    this.code = options.code ?? "NULTH_CONFIGURATION_ERROR";
    this.mode = options.mode;
    Object.setPrototypeOf(this, NulthConfigurationError.prototype);
  }
}
