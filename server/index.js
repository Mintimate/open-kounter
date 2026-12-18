import { SQL_DATABASE } from '../cloud-functions/api/_postgresRpc.js'
import { getPasskeyConfig } from '../cloud-functions/api/_passkey.js'
import { connect } from './sql/database.js'
import { httpServer, scheduleCleanup } from './http.js'

async function start() {
  const origin = new URL(process.env.PASSKEY_ORIGIN || 'http://localhost:8080')
  if (!['https:', 'http:'].includes(origin.protocol) || origin.href !== origin.origin + '/') {
    throw new Error('Invalid PASSKEY_ORIGIN')
  }
  const env = {
    ADMIN_TOKEN: process.env.ADMIN_TOKEN,
    PASSKEY_ORIGIN: origin.origin, PASSKEY_RP_ID: process.env.PASSKEY_RP_ID,
    PASSKEY_RP_NAME: process.env.PASSKEY_RP_NAME,
    OPEN_KOUNTER_CLEANUP_SECRET: process.env.OPEN_KOUNTER_CLEANUP_SECRET
  }
  getPasskeyConfig({ url: origin.href }, env)
  const db = await connect(process.env)
  env[SQL_DATABASE] = db
  const stopCleanup = scheduleCleanup(env)
  const server = httpServer(env)
  server.listen(8080, '0.0.0.0', () => console.info('Open Kounter listening on port 8080'))
  function shutdown() {
    stopCleanup()
    server.close(() => db.close())
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}

start().catch(error => {
  const code = /^[A-Z0-9_]{2,40}$/.test(error.code) ? error.code : 'CONFIG_OR_SCHEMA'
  console.error('Open Kounter startup failed. Check configuration and database access.', code)
  process.exit(1)
})
