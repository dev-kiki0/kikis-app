export interface ProviderManifest {
  name: string;
  version: string;
  signature: string;
  endpoints?: Record<string, string>;
}

export class ManifestValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManifestValidationError';
  }
}

/**
 * Parse and validate a provider manifest against the SDK schema.
 * Throws ManifestValidationError when the manifest is incompatible.
 */
export function parseManifest(input: unknown): ProviderManifest {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ManifestValidationError('manifest must be a JSON object');
  }

  const manifest = input as Record<string, unknown>;

  if (typeof manifest.name !== 'string' || manifest.name.trim().length === 0) {
    throw new ManifestValidationError('manifest.name must be a non-empty string');
  }

  if (typeof manifest.version !== 'string' || manifest.version.trim().length === 0) {
    throw new ManifestValidationError('manifest.version must be a non-empty string');
  }

  if (typeof manifest.signature !== 'string' || manifest.signature.trim().length === 0) {
    throw new ManifestValidationError('manifest.signature must be a non-empty string');
  }

  if (manifest.endpoints !== undefined) {
    if (
      typeof manifest.endpoints !== 'object' ||
      manifest.endpoints === null ||
      Array.isArray(manifest.endpoints)
    ) {
      throw new ManifestValidationError('manifest.endpoints must be an object');
    }
    for (const [key, value] of Object.entries(manifest.endpoints as Record<string, unknown>)) {
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new ManifestValidationError(`manifest.endpoints.${key} must be a non-empty string`);
      }
    }
  }

  return {
    name: manifest.name,
    version: manifest.version,
    signature: manifest.signature,
    endpoints: manifest.endpoints as Record<string, string> | undefined,
  };
}
