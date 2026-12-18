import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parse } from 'yaml'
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
  assert.deepEqual(release.stages.map(s => s.script), ['npm ci && npm test', 'node scripts/publish-image.mjs'])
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
