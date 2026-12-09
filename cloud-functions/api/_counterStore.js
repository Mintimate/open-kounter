import { createPostgresCounters } from './_postgresCounters.js'

export function createCounterStore(env) {
  return createPostgresCounters(env)
}
