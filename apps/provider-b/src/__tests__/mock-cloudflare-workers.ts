export class DurableObject<Env = unknown> {
  constructor(public state: unknown, public env: Env) {}
}

export interface MockStorage {
  put(key: string, value: unknown): Promise<void>
  get<T = unknown>(key: string): Promise<T | undefined>
  delete(key: string): Promise<boolean>
  list<T = unknown>(): Promise<Map<string, T>>
}

export function createMockStorage(): MockStorage {
  const store = new Map<string, unknown>()
  return {
    async put(key: string, value: unknown): Promise<void> {
      store.set(key, value)
    },
    async get<T = unknown>(key: string): Promise<T | undefined> {
      return store.get(key) as T | undefined
    },
    async delete(key: string): Promise<boolean> {
      return store.delete(key)
    },
    async list<T = unknown>(): Promise<Map<string, T>> {
      return new Map(store) as Map<string, T>
    },
  }
}
