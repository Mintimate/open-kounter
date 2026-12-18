import { fileURLToPath } from 'node:url'
import { releaseInfo } from './publish-image.mjs'

function api(base, token, accept, request) {
  if (!token) throw new Error(`缺少 ${new URL(base).hostname} 发布凭据`)
  return async (path, method = 'GET', data, optional = false) => {
    const response = await request(base + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { Accept: accept, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    })
    if (optional && response.status === 404) return null
    if (!response.ok) throw new Error(`${method} ${base}${path} 失败 (HTTP ${response.status})`)
    return response.json()
  }
}

export async function publishRelease(target, env, request = fetch) {
  const { tag, image, prerelease } = releaseInfo(env)
  const { CNB_REPO_SLUG_LOWERCASE: repo, CNB_COMMIT: sha } = env
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('缺少有效的 CNB_COMMIT')
  const cnb = api(`https://api.cnb.cool/${repo}/-/releases`, env.CNB_TOKEN, 'application/vnd.cnb.api+json', request)
  const source = await cnb('/tags/' + tag, 'GET', undefined, true)
  if (source && (source.draft || source.tag_name !== tag)) throw new Error('CNB 版本未公开或标签不匹配')

  if (target === 'cnb') {
    // Preserve release notes supplied through the CNB release editor.
    if (source) return
    const notes = env.CNB_TAG_RELEASE_DESC || env.CNB_TAG_MESSAGE || env.CNB_COMMIT_MESSAGE_TITLE
    const body = [notes, `\`docker pull ${image}:${tag}\``].filter(Boolean).join('\n\n')
    return cnb('', 'POST', {
      tag_name: tag, target_commitish: sha, name: env.CNB_TAG_RELEASE_TITLE || `Open Kounter ${tag}`,
      body, draft: false, prerelease, make_latest: String(!prerelease)
    })
  }

  if (target !== 'github' || repo !== 'mintimate/tool-forge/open-kounter' || !source) {
    throw new Error('仅允许从主仓库同步已发布的 CNB Release')
  }
  const github = api('https://api.github.com/repos/Mintimate/open-kounter', env.GIT_ACCESS_TOKEN, 'application/vnd.github+json', request)
  const comparison = await github(`/compare/${sha}...main`)
  if (!['identical', 'ahead'].includes(comparison.status)) throw new Error('请先将该提交同步到 GitHub main')

  // GitHub ignores target_commitish when the tag already exists.
  const ref = await github('/git/ref/tags/' + tag, 'GET', undefined, true)
  if (ref) {
    const commit = await github('/commits/tags%2F' + tag)
    if (commit.sha !== sha) throw new Error('GitHub 同名标签指向其他提交')
  }
  const existing = await github('/releases/tags/' + tag, 'GET', undefined, true)
  const fields = {
    name: source.name, body: source.body, draft: false, prerelease: source.prerelease,
    make_latest: String(!source.prerelease)
  }
  if (existing) {
    if (!ref || existing.draft) throw new Error('GitHub 版本缺少标签或仍为草稿')
    if (['name', 'body', 'prerelease'].every(key => existing[key] === fields[key])) return
    return github('/releases/' + existing.id, 'PATCH', fields)
  }
  return github('/releases', 'POST', { ...fields, tag_name: tag, target_commitish: sha })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await publishRelease(process.argv[2], process.env)
}
