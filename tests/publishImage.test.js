import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse } from 'yaml'
import { publishRelease } from '../scripts/publish-release.mjs'
import { imageBuildArgs } from '../scripts/publish-image.mjs'

const readConfig = file => parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'))
const env = {
  CNB_EVENT: 'tag_push', CNB_BRANCH: 'v1.2.3',
  CNB_DOCKER_REGISTRY: 'docker.cnb.cool', CNB_REPO_SLUG_LOWERCASE: 'mintimate/tool-forge/open-kounter'
}
const image = 'docker.cnb.cool/mintimate/tool-forge/open-kounter'

test('CNB publishes only on tags after running the tests, separately from main deployments', () => {
  const config = readConfig('.cnb.yml')
  const [release] = config.$.tag_push
  assert.ok(release.services.includes('docker'))
  assert.equal(release.imports, undefined)
  assert.deepEqual(release.stages.map(s => s.script), [
    'npm ci && npm test', 'node scripts/publish-image.mjs',
    'node scripts/publish-release.mjs cnb', 'node scripts/publish-release.mjs github'
  ])
  assert.ok(release.stages.slice(0, -1).every(stage => !stage.imports))
  assert.deepEqual(release.stages.at(-1).imports, config.main.push[0].imports)
  assert.ok(release.stages.at(-1).if.includes(env.CNB_REPO_SLUG_LOWERCASE))
  assert.ok(config.main.push.length && config.main.web_trigger_deploy_makers.length)
  assert.ok(!JSON.stringify(config.main).includes('publish-image'))
})

test('stable tags publish one multi-platform build to both release and latest', () => {
  for (const tag of ['v1.2.3', '2.0.0']) {
    assert.deepEqual(imageBuildArgs({ ...env, CNB_BRANCH: tag }), [
      'buildx', 'build', '--platform', 'linux/amd64,linux/arm64',
      '--tag', image + ':' + tag, '--tag', image + ':latest', '--push', '.'
    ])
  }
})

test('prerelease and custom tags do not change latest and forks publish to their own repository', () => {
  for (const tag of ['v1.0.0-rc.1', 'nightly', 'v1.2.3']) {
    const args = imageBuildArgs({ ...env, CNB_BRANCH: tag, CNB_REPO_SLUG_LOWERCASE: 'owner/fork',
      CNB_TAG_IS_PRE_RELEASE: String(tag === 'v1.2.3') })
    assert.equal(args.filter(arg => arg === '--tag').length, 1)
    assert.ok(args.includes('docker.cnb.cool/owner/fork:' + tag))
  }
})

test('invalid refs or missing CI settings cannot publish an image', () => {
  for (const tag of ['', 'latest', 'release/v1', 'v1+meta', 'x'.repeat(129), '--push', '$(pwd)']) {
    assert.throws(() => imageBuildArgs({ ...env, CNB_BRANCH: tag }))
  }
  assert.throws(() => imageBuildArgs({ ...env, CNB_EVENT: 'push' }))
  assert.throws(() => imageBuildArgs({ ...env, CNB_DOCKER_REGISTRY: '' }))
  assert.throws(() => imageBuildArgs({ ...env, CNB_REPO_SLUG_LOWERCASE: '' }))
})

test('each deployment template is a standalone compose.yml with a prebuilt image', () => {
  for (const name of ['compose.yml', 'compose.external.yml', 'compose.mysql.yml']) {
    const config = readConfig(name)
    const { app, db } = config.services
    assert.equal(app.image, '${OPEN_KOUNTER_IMAGE:-' + image + ':latest}')
    assert.equal(app.environment.DB_TYPE, name === 'compose.mysql.yml' ? 'mysql' : 'postgres')
    for (const service of Object.values(config.services)) {
      for (const key of ['extends', 'build', 'env_file']) assert.equal(service[key], undefined)
      for (const mount of service.volumes ?? []) {
        assert.ok(Object.hasOwn(config.volumes, mount.split(':')[0]))
      }
    }
    if (name === 'compose.external.yml') {
      assert.deepEqual(Object.keys(config.services), ['app'])
      assert.equal(app.depends_on, undefined)
      assert.equal(app.environment.DB_PASSWORD, '')
    } else {
      assert.ok(db.image)
      assert.equal(db.ports, undefined)
      assert.equal(app.depends_on.db.condition, 'service_healthy')
      assert.equal(app.environment.DB_PASSWORD, undefined)
      assert.ok(app.environment.DB_PASSWORD_FILE)
      assert.ok(app.volumes.every(v => v.endsWith(':ro')))
    }
  }
})

const releaseEnv = { ...env, CNB_COMMIT: 'a'.repeat(40), CNB_TOKEN: 'fake-cnb', GIT_ACCESS_TOKEN: 'fake-gh' }
const source = { tag_name: env.CNB_BRANCH, name: '版本标题', body: '更新内容', prerelease: true }

function mockApi(responses) {
  const calls = []
  const request = async (url, options) => {
    const { hostname, pathname } = new URL(url)
    const cnb = hostname === 'api.cnb.cool'
    const token = cnb ? releaseEnv.CNB_TOKEN : releaseEnv.GIT_ACCESS_TOKEN
    assert.equal(options.headers.Accept, cnb ? 'application/vnd.cnb.api+json' : 'application/vnd.github+json')
    assert.equal(options.headers.Authorization, 'Bearer ' + token)
    calls.push({ pathname, method: options.method, data: options.body && JSON.parse(options.body) })
    assert.ok(responses.length, 'unexpected request ' + pathname)
    const value = responses.shift()
    return typeof value === 'number' ? new Response('', { status: value }) : Response.json(value)
  }
  return { calls, request }
}

test('CNB creates releases with pinned images and preserves existing notes', async () => {
  for (const tag of ['v1.2.3', 'nightly']) {
    const { calls, request } = mockApi([404, {}, { ...source, tag_name: tag }])
    const settings = { ...releaseEnv, CNB_BRANCH: tag, CNB_TAG_MESSAGE: '说明' }
    await publishRelease('cnb', settings, request)
    await publishRelease('cnb', settings, request)
    assert.equal(calls.length, 3)
    assert.equal(calls[1].pathname, '/' + env.CNB_REPO_SLUG_LOWERCASE + '/-/releases')
    assert.equal(calls[1].method, 'POST')
    assert.equal(calls[1].data.body, '说明\n\n`docker pull ' + image + ':' + tag + '`')
    assert.equal(calls[1].data.prerelease, tag === 'nightly')
    assert.equal(calls[1].data.make_latest, String(tag !== 'nightly'))
  }
})

test('GitHub mirrors CNB at the exact SHA and reconciles existing releases', async () => {
  for (const action of ['POST', 'PATCH', 'skip']) {
    const exists = action !== 'POST'
    const { calls, request } = mockApi([source, { status: 'ahead' },
      ...(exists ? [{}, { sha: releaseEnv.CNB_COMMIT }, action === 'PATCH' ? { id: 42 } : source] : [404, 404]),
      {}
    ])
    await publishRelease('github', releaseEnv, request)
    const writes = calls.filter(c => c.method !== 'GET')
    assert.equal(writes.length, action === 'skip' ? 0 : 1)
    if (!writes.length) continue
    const [{ pathname, method, data }] = writes
    assert.equal(method, action)
    assert.equal(pathname, '/repos/Mintimate/open-kounter/releases' + (exists ? '/42' : ''))
    assert.equal(data.target_commitish, exists ? undefined : releaseEnv.CNB_COMMIT)
    assert.equal(data.body, source.body)
    assert.equal(data.name, source.name)
    assert.equal(data.make_latest, 'false')
    assert.equal(data.prerelease, true)
  }
})

test('forks, API failures, missing main commits and tag conflicts cannot write GitHub releases', async () => {
  for (const responses of [[source], [403], [source, { status: 'behind' }],
    [source, { status: 'identical' }, {}, { sha: 'b'.repeat(40) }]]) {
    const fork = responses.length === 1 && responses[0] === source
    const { calls, request } = mockApi(responses)
    await assert.rejects(publishRelease('github', fork ? { ...releaseEnv, CNB_REPO_SLUG_LOWERCASE: 'org/fork' } : releaseEnv, request),
      /主仓库|HTTP 403|GitHub main|其他提交/)
    assert.ok(calls.every(c => c.method === 'GET'))
  }
})

test('CNB 406 is not treated as a missing release', async () => {
  const { calls, request } = mockApi([406])
  await assert.rejects(publishRelease('cnb', releaseEnv, request), /HTTP 406/)
  assert.deepEqual(calls.map(call => call.method), ['GET'])
})
