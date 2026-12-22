import fs from 'node:fs/promises'
import path from 'node:path'
import type { DailySpend, SpendStore, SpendUpdater } from './SpendStore.js'

export interface FileSpendStoreOptions {
  /**
   * A lock file whose mtime is older than this is treated as abandoned by a
   * crashed process and reclaimed. Must comfortably exceed the time a single
   * read-modify-write takes. Defaults to 10,000 ms.
   */
  staleLockMs?: number
  /**
   * Give up acquiring the lock after this long and throw, so a wedged peer
   * cannot hang a payment forever. Defaults to 15,000 ms.
   */
  lockTimeoutMs?: number
  /** Initial retry delay while the lock is held elsewhere. Defaults to 5 ms. */
  retryBaseDelayMs?: number
  /** Ceiling for the exponential retry delay. Defaults to 200 ms. */
  retryMaxDelayMs?: number
}

const DEFAULT_STALE_LOCK_MS = 10_000
const DEFAULT_LOCK_TIMEOUT_MS = 15_000
const DEFAULT_RETRY_BASE_DELAY_MS = 5
const DEFAULT_RETRY_MAX_DELAY_MS = 200

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * File-backed durable {@link SpendStore}.
 *
 * Persists the daily spend accumulator to a JSON file on disk, preserving
 * cumulative spending totals across process restarts, crashes, and redeploys.
 *
 * ### Error semantics
 * - File absent (ENOENT): returns null — legitimately no spend recorded yet.
 * - File present but unreadable or malformed: throws — a safety control must
 *   fail closed, not assume nothing was spent.
 *
 * ### Write atomicity
 * Writes go to a unique `<filePath>.<pid>.<n>.tmp` first, then `fs.rename`
 * onto the target. `rename` is atomic within a filesystem, so there is no
 * window where the target file is truncated but not yet fully written.
 *
 * ### Cross-process locking
 * Atomic writes alone do not stop two processes that share the file from
 * reading the same total, each adding their own spend, and clobbering one
 * another — bypassing the cap. {@link mutate} holds an advisory lock
 * (`<filePath>.lock`, created with `O_EXCL`) for the whole read-modify-write
 * so concurrent agents, workers and cluster nodes serialize. The lock is
 * always released when the updater finishes or throws, and a lock left behind
 * by a crashed process is reclaimed once it is older than `staleLockMs`.
 */
export class FileSpendStore implements SpendStore {
  readonly filePath: string
  readonly lockPath: string
  private readonly staleLockMs: number
  private readonly lockTimeoutMs: number
  private readonly retryBaseDelayMs: number
  private readonly retryMaxDelayMs: number
  private tmpCounter = 0

  constructor(filePath: string, options: FileSpendStoreOptions = {}) {
    this.filePath = filePath
    this.lockPath = `${filePath}.lock`
    this.staleLockMs = options.staleLockMs ?? DEFAULT_STALE_LOCK_MS
    this.lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS
  }

  async read(): Promise<DailySpend | null> {
    let data: string
    try {
      data = await fs.readFile(this.filePath, 'utf-8')
    } catch (err) {
      // ENOENT is expected on first run — no spend recorded yet.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null
      }
      // Any other I/O error (permission denied, EISDIR, etc.) must throw.
      // A cap that cannot read its state should refuse to spend, not assume zero.
      throw new Error(
        `[FileSpendStore] Failed to read spend file at ${this.filePath}: ${(err as Error).message}`,
      )
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      throw new Error(
        `[FileSpendStore] Spend file at ${this.filePath} contains invalid JSON. ` +
          `Delete or repair it before resuming. Raw content: ${data.slice(0, 120)}`,
      )
    }

    // Validate DailySpend structure at the persistence boundary.
    // Valid JSON with missing date, invalid amounts, or unexpected top-level type
    // must be rejected so consumers do not encounter conversion errors or treat
    // mismatched dates as different accounting days.
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(
        `[FileSpendStore] Spend file at ${this.filePath} is not a valid object. ` +
          `Expected { date, totalMicros, endpoints, ... } but got ${typeof parsed}. ` +
          `Delete or repair it before resuming. Raw content: ${data.slice(0, 120)}`,
      )
    }

    const obj = parsed as Record<string, unknown>

    if (typeof obj.date !== 'string') {
      throw new Error(
        `[FileSpendStore] Spend file at ${this.filePath} has invalid date field. ` +
          `Expected a string (YYYY-MM-DD) but got ${typeof obj.date}. ` +
          `Delete or repair it before resuming.`,
      )
    }

    if (typeof obj.totalMicros !== 'string') {
      throw new Error(
        `[FileSpendStore] Spend file at ${this.filePath} has invalid totalMicros field. ` +
          `Expected a string but got ${typeof obj.totalMicros}. ` +
          `Delete or repair it before resuming.`,
      )
    }

    if (!Number.isInteger(BigInt(obj.totalMicros)) || BigInt(obj.totalMicros) < 0n) {
      throw new Error(
        `[FileSpendStore] Spend file at ${this.filePath} has invalid totalMicros value. ` +
          `Expected a non-negative integer string but got "${obj.totalMicros}". ` +
          `Delete or repair it before resuming.`,
      )
    }

    if (typeof obj.endpoints !== 'object' || obj.endpoints === null || Array.isArray(obj.endpoints)) {
      throw new Error(
        `[FileSpendStore] Spend file at ${this.filePath} has invalid endpoints field. ` +
          `Expected an object but got ${typeof obj.endpoints}. ` +
          `Delete or repair it before resuming.`,
      )
    }

    // Validate all endpoint values are non-negative integer strings
    for (const [key, value] of Object.entries(obj.endpoints)) {
      if (typeof value !== 'string') {
        throw new Error(
          `[FileSpendStore] Spend file at ${this.filePath} has invalid endpoint value ` +
            `at key "${key}". Expected a string but got ${typeof value}. ` +
            `Delete or repair it before resuming.`,
        )
      }
      if (!Number.isInteger(BigInt(value)) || BigInt(value) < 0n) {
        throw new Error(
          `[FileSpendStore] Spend file at ${this.filePath} has invalid endpoint value ` +
            `at key "${key}". Expected a non-negative integer string but got "${value}". ` +
            `Delete or repair it before resuming.`,
        )
      }
    }

    return parsed as DailySpend
  }

  async write(state: DailySpend): Promise<void> {
    const dir = path.dirname(this.filePath)
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })

    // A per-process, per-write temp name: concurrent writers sharing one
    // `.tmp` path could rename each other's half-written file into place.
    const tmpPath = `${this.filePath}.${process.pid}.${this.tmpCounter++}.tmp`
    try {
      await fs.writeFile(tmpPath, JSON.stringify(state, null, 2), {
        encoding: 'utf-8',
        mode: 0o600,
      })
      // rename is atomic within a filesystem: the target is either the old
      // content or the new content, never a partial write.
      await fs.rename(tmpPath, this.filePath)
    } catch (err) {
      await fs.rm(tmpPath, { force: true }).catch(() => {})
      throw err
    }
  }

  /**
   * Atomically read, update and persist the accumulator while holding an
   * exclusive cross-process lock. `updateFn` receives the current state and
   * returns the state to persist, or `null`/`undefined` to leave the file
   * untouched. If `updateFn` throws, nothing is written and the error
   * propagates. The lock is released in every case.
   */
  async mutate(updateFn: SpendUpdater): Promise<void> {
    const release = await this.acquireLock()
    let primaryError: unknown
    try {
      const current = await this.read()
      const next = await updateFn(current)
      if (next !== null && next !== undefined) {
        await this.write(next)
      }
    } catch (err) {
      primaryError = err
      throw err
    } finally {
      try {
        await release()
      } catch (releaseErr) {
        if (primaryError !== undefined) {
          // Preserve the original updater failure while surfacing the release
          // failure alongside it, so neither is silently lost.
          const combined = new Error(
            `[FileSpendStore] Failed to release lock at ${this.lockPath} after an earlier error: ` +
              `${(releaseErr as Error).message}`,
            { cause: primaryError },
          )
          ;(combined as Error & { releaseError?: unknown }).releaseError = releaseErr
          throw combined
        }
        throw releaseErr
      }
    }
  }

  private async acquireLock(): Promise<() => Promise<void>> {
    const deadline = Date.now() + this.lockTimeoutMs
    let delay = this.retryBaseDelayMs

    for (;;) {
      try {
        const handle = await fs.open(this.lockPath, 'wx', 0o600)
        await handle.close()
        return async () => {
          await fs.rm(this.lockPath, { force: true })
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw err
        }

        // Reclaim a lock left behind by a crashed process.
        try {
          const stat = await fs.stat(this.lockPath)
          if (Date.now() - stat.mtimeMs > this.staleLockMs) {
            await fs.rm(this.lockPath, { force: true })
            continue
          }
        } catch {
          // Lock vanished between open and stat — retry immediately.
          continue
        }

        if (Date.now() >= deadline) {
          throw new Error(
            `[FileSpendStore] Timed out after ${this.lockTimeoutMs}ms waiting for lock at ${this.lockPath}`,
          )
        }

        await sleep(delay)
        delay = Math.min(delay * 2, this.retryMaxDelayMs)
      }
    }
  }
}
