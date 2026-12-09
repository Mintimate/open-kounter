import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { babelParse } from '@vue/compiler-sfc'

import { storageMode } from '../cloud-functions/api/_postgresRpc.js'
import { createScheduledCleanupToken } from '../cloud-functions/api/_scheduledCleanupAuth.js'
import { MIGRATION_NAME, readAppliedPostgresMigrations } from './postgres-migration-history.mjs'

const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']
const HANDLERS = new Map([
  ['onRequest', METHODS],
  ...METHODS.map(method => [`onRequest${method[0]}${method.slice(1).toLowerCase()}`, [method]])
])
const CLEANUP_NAME = 'passkey-challenge-cleanup'
const CLEANUP_PATH = '/api/maintenance/challenges'
const CONFIG_FIELDS = new Set([
  '$schema', 'buildCommand', 'installCommand', 'outputDirectory', 'nodeVersion', 'framework',
  'cloudFunctions', 'integrations', 'headers', 'redirects', 'rewrites', 'schedules'
])
const POSTGRES_UPLOAD = '.edgeone/postgres'
const BLOB_MARKER = 'blob.txt'
const CURRENT_MARKER = 'current.txt'

function object(value, description) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${description}`)
  return value
}

function fields(value, allowed, description) {
  object(value, description)
  if (Object.keys(value).some(key => !allowed.has(key))) throw new Error(`Unsupported ${description} field`)
}

function array(value, description) {
  if (!Array.isArray(value)) throw new Error(`Invalid ${description}`)
  return value
}

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Inspect statement-level commands only. Function bodies and quoted SQL remain
// opaque here; the original bytes, including comments, go into the upload.
function topLevelSql(sql) {
  const quoted = /--[^\r\n]*|\/\*|\b[Ee]'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|(?<![\p{L}\p{N}_$])(?<tag>\$(?:[_\p{L}][_\p{L}\p{N}]*)?\$)[\s\S]*?\k<tag>/gu
  let visible = ''
  let previous = 0
  for (let match; (match = quoted.exec(sql));) {
    visible += sql.slice(previous, match.index)
    if (match[0] === '/*') {
      const delimiter = /\/\*|\*\//g
      delimiter.lastIndex = quoted.lastIndex
      let depth = 1
      while (depth) {
        const next = delimiter.exec(sql)
        if (!next) throw new Error('Unclosed PostgreSQL migration comment')
        depth += next[0] === '/*' ? 1 : -1
      }
      quoted.lastIndex = delimiter.lastIndex
      visible += ' '
    } else {
      visible += match[0].startsWith('--') ? ' ' : '?'
    }
    previous = quoted.lastIndex
  }
  return visible + sql.slice(previous)
}

function postgresUploadFiles(root, integrations, mode, appliedMigrations) {
  const files = new Map()
  if (integrations !== undefined) fields(integrations, new Set(['postgres']), 'integrations')
  if (integrations?.postgres === undefined) {
    if (mode === 'postgresql') throw new Error('PostgreSQL storage requires integrations.postgres.migrations')
    return files
  }
  fields(integrations.postgres, new Set(['migrations']), 'integrations.postgres')
  if (integrations.postgres.migrations !== POSTGRES_UPLOAD) {
    throw new Error('Invalid integrations.postgres.migrations path')
  }
  if (mode === 'blob') {
    // The CLI archives files, so retain the declared directory without scheduling SQL.
    files.set(BLOB_MARKER, 'Blob storage selected.\n')
    return files
  }
  const source = path.join(root, 'db', 'migrations')
  for (const directory of [path.dirname(source), source]) {
    if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('db/migrations and its parent must be regular directories')
    }
  }
  const names = readdirSync(source).sort()
  if (!names.length) throw new Error('No SQL migrations in db/migrations')
  if (!Array.isArray(appliedMigrations) || appliedMigrations.length > names.length) {
    throw new Error('PostgreSQL migration history does not match the repository')
  }
  for (const [index, name] of names.entries()) {
    const filename = path.join(source, name)
    if (!MIGRATION_NAME.test(name) || !lstatSync(filename).isFile()) {
      throw new Error('Unexpected file in db/migrations (expected NNN-name.sql)')
    }
    if (index && names[index - 1].slice(0, 3) === name.slice(0, 3)) {
      throw new Error('Duplicate PostgreSQL migration number: ' + name)
    }
    const bytes = readFileSync(filename)
    const sql = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    if (sql.length > 10_000) throw new Error('PostgreSQL migration exceeds the 10000-character limit: ' + name)
    const commands = topLevelSql(sql)
    if (!/[^;\s]/u.test(commands)) throw new Error('Empty PostgreSQL migration: ' + name)
    if (/(?:^|;)\s*(?:BEGIN\b|START\s+TRANSACTION\b|COMMIT\b|ROLLBACK\b|CREATE\s+EXTENSION\b|COPY\b)/i.test(commands)) {
      throw new Error('Unsupported top-level command in PostgreSQL migration: ' + name)
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (index < appliedMigrations.length) {
      const row = appliedMigrations[index]
      if (row?.name !== name || row.sha256 !== sha256) {
        throw new Error('PostgreSQL migration history differs at ' + name)
      }
      continue
    }
    // End the original statement even when the source ends with a line comment.
    const separator = commands.trimEnd().endsWith(';') ? '\n' : '\n;\n'
    const receipt = separator + "INSERT INTO public.open_kounter_schema_migrations (name, sha256) VALUES ('"
      + name + "', '" + sha256 + "');\n"
    if (sql.length + receipt.length > 10_000) {
      throw new Error('PostgreSQL migration and receipt exceed the 10000-character limit: ' + name)
    }
    files.set(name, Buffer.concat([bytes, Buffer.from(receipt)]))
  }
  if (!files.size) files.set(CURRENT_MARKER, 'PostgreSQL migrations are current.\n')
  return files
}

function writePrivateFile(filename, contents) {
  const temporary = path.join(path.dirname(filename), '.build-' + randomUUID() + '.tmp')
  try {
    writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600 })
    renameSync(temporary, filename)
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary)
  }
}

function stagePostgresUpload(root, files) {
  const directory = path.join(root, POSTGRES_UPLOAD)
  const existing = lstatSync(directory, { throwIfNoEntry: false })
  if (existing && !existing.isDirectory()) throw new Error('Private migrations path must be a regular directory')
  if (!existing && !files.size) return
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const previous = readdirSync(directory, { withFileTypes: true })
  for (const entry of previous) {
    // The older packager also generated this marker in this private directory.
    if (!entry.isFile() || !(entry.name.endsWith('.sql') || entry.name === BLOB_MARKER
        || entry.name === CURRENT_MARKER || entry.name === 'baseline-009.txt')) {
      throw new Error('Unexpected entry in private migrations directory')
    }
  }
  for (const [name, bytes] of files) writePrivateFile(path.join(directory, name), bytes)
  for (const { name } of previous) {
    if (!files.has(name)) unlinkSync(path.join(directory, name))
  }
}

function handlerMethods(source, filename) {
  let ast
  try {
    ast = babelParse(source, { sourceType: 'module' })
  } catch {
    throw new Error(`Cannot parse function module: ${filename}`)
  }
  const methods = new Set()
  const exported = new Set()
  const defaults = []
  for (const statement of ast.program.body) {
    if (statement.type === 'ExportAllDeclaration') throw new Error(`Unsupported function re-export: ${filename}`)
    if (statement.type === 'ExportDefaultDeclaration') {
      defaults.push(statement.declaration)
      continue
    }
    if (statement.type !== 'ExportNamedDeclaration') continue
    if (statement.source || statement.specifiers.length > 0) throw new Error(`Unsupported function re-export: ${filename}`)
    const declaration = statement.declaration
    const declarations = declaration?.type === 'VariableDeclaration' ? declaration.declarations : [declaration]
    for (const item of declarations) {
      const name = item?.id?.name
      if (!HANDLERS.has(name)) continue
      if (item.type !== 'FunctionDeclaration'
        && !['ArrowFunctionExpression', 'FunctionExpression'].includes(item.init?.type)) {
        throw new Error(`Unsupported function handler: ${filename}`)
      }
      exported.add(name)
      HANDLERS.get(name).forEach(method => methods.add(method))
    }
  }
  for (const declaration of defaults) {
    // Existing modules also expose a redundant default { onRequest } object.
    if (declaration.type !== 'ObjectExpression' || !declaration.properties.every(property =>
      property.type === 'ObjectProperty' && property.shorthand && !property.computed && exported.has(property.key.name))) {
      throw new Error(`Unsupported default/framework function export: ${filename}`)
    }
  }
  return METHODS.filter(method => methods.has(method))
}

function functionRoutes(cwd, directory, serverName) {
  const base = path.join(cwd, directory)
  if (!existsSync(base)) return []
  const routes = []
  const paths = new Set()
  const visit = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue
      const filename = path.join(folder, entry.name)
      const relative = path.relative(base, filename).split(path.sep).join('/')
      if (entry.isSymbolicLink()) throw new Error(`Unsupported function symlink: ${directory}/${relative}`)
      if (entry.isDirectory()) { visit(filename); continue }
      if (!entry.isFile()) continue
      if (/\.(?:ts|tsx|jsx|mjs|cjs|mts|cts|py|go)$/.test(entry.name)) throw new Error(`Unsupported function runtime: ${directory}/${relative}`)
      if (!entry.name.endsWith('.js')) continue
      const methods = handlerMethods(readFileSync(filename, 'utf8'), `${directory}/${relative}`)
      if (methods.length === 0) continue
      if (!/^[A-Za-z0-9_./-]+$/.test(relative)) throw new Error(`Unsupported dynamic function route: ${directory}/${relative}`)
      const segments = relative.slice(0, -3).split('/')
      if (segments.at(-1) === 'index') segments.pop()
      const routePath = `/${segments.join('/')}`
      if (paths.has(routePath)) throw new Error(`Duplicate function route: ${routePath}`)
      paths.add(routePath)
      routes.push({ src: routePath === '/' ? '^/$' : `^${escapeRegex(routePath)}/?$`, methods, 'server-name': serverName })
    }
  }
  visit(base)
  return routes
}

function scheduledCleanup(config, env) {
  const schedules = array(config.schedules ?? [], 'schedules')
  if (schedules.length > 1) throw new Error('Only the Challenge cleanup schedule is supported')
  for (const schedule of schedules) {
    fields(schedule, new Set(['name', 'cron', 'timezone', 'path', 'method']), 'public schedule')
    if (schedule.name !== CLEANUP_NAME || schedule.path !== CLEANUP_PATH || schedule.method !== 'POST'
      || typeof schedule.cron !== 'string' || !/^([0-5]?\d) ([01]?\d|2[0-3]) \* \* \*$/.test(schedule.cron)
      || typeof schedule.timezone !== 'string' || !schedule.timezone) throw new Error('Unsupported Challenge cleanup schedule')
    try { new Intl.DateTimeFormat('en', { timeZone: schedule.timezone }) } catch { throw new Error('Invalid schedule timezone') }
  }
  const secret = env.OPEN_KOUNTER_CLEANUP_SECRET
  if (secret === undefined || secret === '') return []
  const cleanupToken = createScheduledCleanupToken(secret)
  if (!cleanupToken) throw new Error('OPEN_KOUNTER_CLEANUP_SECRET must contain at least 32 characters')
  return schedules.map(schedule => ({ ...schedule, payload: { cleanupToken } }))
}

export function buildMakersManifest({ cwd = process.cwd(), env = process.env, log = console.log, appliedMigrations = [] } = {}) {
  const root = path.resolve(cwd)
  let config
  try {
    config = JSON.parse(readFileSync(path.join(root, 'edgeone.json'), 'utf8'))
  } catch {
    throw new Error('Cannot read edgeone.json as valid JSON')
  }
  fields(config, CONFIG_FIELDS, 'edgeone.json')
  for (const name of ['headers', 'redirects', 'rewrites']) {
    if (array(config[name] ?? [], name).length > 0) {
      throw new Error(`Custom ${name} require extending this manifest builder before deployment`)
    }
  }
  if (config.outputDirectory !== 'dist') throw new Error('This manifest builder requires outputDirectory: dist')
  if (config.framework !== undefined && config.framework !== 'vite') throw new Error('This manifest builder supports the Vite project only')
  const mode = storageMode(env)
  const uploadFiles = postgresUploadFiles(root, config.integrations, mode, appliedMigrations)
  const migrationCount = [...uploadFiles.keys()].filter(name => name.endsWith('.sql')).length
  if (!existsSync(path.join(root, 'dist', 'index.html'))) throw new Error('Build dist/index.html before generating the Makers manifest')
  if (lstatSync(path.join(root, 'dist')).isSymbolicLink()) throw new Error('dist must not be a symlink')
  if (existsSync(path.join(root, 'middleware.js')) || existsSync(path.join(root, 'middleware.ts'))
    || existsSync(path.join(root, 'agents')) || existsSync(path.join(root, 'node-functions'))) {
    throw new Error('Middleware, Agents, and legacy node-functions need a different manifest builder')
  }
  const cloudRoutes = functionRoutes(root, 'cloud-functions', 'api-node')
  const edgeRoutes = functionRoutes(root, 'edge-functions', 'edge')
  if (cloudRoutes.some(cloud => edgeRoutes.some(edge => edge.src === cloud.src))) throw new Error('Conflicting Cloud and Edge function routes')
  const schedules = scheduledCleanup(config, env)
  if ((config.schedules?.length || 0) > 0 && !cloudRoutes.some(route => new RegExp(route.src).test(CLEANUP_PATH)
    && route.methods.includes('POST'))) throw new Error('The Challenge cleanup schedule requires its POST Cloud Function')

  const manifest = {
    version: 3,
    routes: [
      { handle: 'filesystem' },
      ...edgeRoutes,
      ...cloudRoutes,
      { src: '/.*', dest: '/index.html', 'server-name': 'file' }
    ],
    ...(config.cloudFunctions ? { conf: { cloudFunctions: object(config.cloudFunctions, 'cloudFunctions') } } : {}),
    schedules
  }
  const privateDirectory = path.join(root, '.edgeone')
  if (existsSync(privateDirectory) && lstatSync(privateDirectory).isSymbolicLink()) throw new Error('.edgeone must not be a symlink')
  mkdirSync(privateDirectory, { recursive: true })
  stagePostgresUpload(root, uploadFiles)
  const manifestPath = path.join(privateDirectory, 'routes.json')
  writePrivateFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  log(`Makers storage: ${mode}. PostgreSQL migrations: ${migrationCount}.`)
  if ((config.schedules?.length || 0) > 0 && schedules.length === 0) {
    log('OPEN_KOUNTER_CLEANUP_SECRET is not configured; native Challenge cleanup scheduling is disabled.')
  } else {
    log(`Makers manifest generated with ${schedules.length} native Challenge cleanup schedule(s).`)
  }
  return { manifestPath, routeCount: cloudRoutes.length + edgeRoutes.length, scheduleCount: schedules.length, migrationCount }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const appliedMigrations = await readAppliedPostgresMigrations(process.env)
    buildMakersManifest({ appliedMigrations })
  } catch (error) {
    // Validation errors contain field/file names only; never print config or environment values.
    console.error(`Makers manifest generation failed: ${error.message}`)
    process.exitCode = 1
  }
}
