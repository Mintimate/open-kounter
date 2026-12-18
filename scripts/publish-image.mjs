import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export function releaseInfo(env) {
  const { CNB_EVENT, CNB_BRANCH: tag, CNB_DOCKER_REGISTRY: registry, CNB_REPO_SLUG_LOWERCASE: repo } = env
  if (CNB_EVENT !== 'tag_push' || !registry || !repo) {
    throw new Error('镜像发布需要 CNB tag_push 事件和当前仓库的制品库配置')
  }
  // Preserve Git tags exactly. Rewriting incompatible names can overwrite another release.
  if (!tag || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(tag) || tag === 'latest') {
    throw new Error('请使用合法的 Docker 标签名。latest 仅由正式版本更新')
  }
  return {
    image: `${registry}/${repo}`, tag,
    prerelease: !/^v?\d+\.\d+\.\d+$/.test(tag) || env.CNB_TAG_IS_PRE_RELEASE === 'true'
  }
}

export function imageBuildArgs(env) {
  const { image, tag, prerelease } = releaseInfo(env)
  const args = ['buildx', 'build', '--platform', 'linux/amd64,linux/arm64', '--tag', `${image}:${tag}`]
  if (!prerelease) {
    args.push('--tag', `${image}:latest`)
  }
  return [...args, '--push', '.']
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  execFileSync('docker', imageBuildArgs(process.env), { stdio: 'inherit' })
}
