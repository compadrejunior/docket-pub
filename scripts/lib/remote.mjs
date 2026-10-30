/**
 * Git remote inspection — which host is this repository on, and how do we address it?
 *
 * Two consumers care. The Markdown→ADF converter needs the file-browsing URL shape,
 * which differs per provider (/blob/<ref>/ on GitHub, /src/<ref>/ on Bitbucket). The
 * pull-request skill needs to know whether to reach for the `gh` CLI or the Bitbucket
 * REST API, and needs a comparison URL to fall back to when neither is usable.
 */
import { execSync } from 'node:child_process';

function git(args, cwd) {
  try {
    return execSync(`git ${args}`, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}

/** Normalize any remote URL form to `{ host, owner, repo }`, or null when unparseable. */
export function parseRemote(raw) {
  if (!raw) return null;
  let m =
    raw.match(/^git@([^:]+):(.+?)(?:\.git)?$/) ||
    raw.match(/^ssh:\/\/git@([^/]+)\/(.+?)(?:\.git)?$/) ||
    raw.match(/^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?$/);
  if (!m) return null;

  const host = m[1];
  const parts = m[2].split('/').filter(Boolean);
  if (parts.length < 2) return null;
  // Bitbucket https URLs carry a /scm/ segment on some deployments; drop known noise.
  const cleaned = parts.filter((p) => p !== 'scm');
  return { host, owner: cleaned.slice(0, -1).join('/'), repo: cleaned[cleaned.length - 1] };
}

export function providerFor(host) {
  if (/github\.com$/i.test(host)) return 'github';
  if (/bitbucket\.org$/i.test(host)) return 'bitbucket';
  return 'other';
}

/**
 * Everything known about `origin`. `provider` honors an explicit config override; `auto`
 * (the default) means detect it from the host.
 */
export function describeRemote(cwd = process.cwd(), override = 'auto') {
  const raw = git('config --get remote.origin.url', cwd);
  const parsed = parseRemote(raw);
  const branch = git('rev-parse --abbrev-ref HEAD', cwd) || 'main';

  if (!parsed) {
    return { configured: false, raw, provider: 'none', webUrl: null, branch: branch === 'HEAD' ? 'main' : branch };
  }

  const provider = override && override !== 'auto' ? override : providerFor(parsed.host);
  const webUrl = `https://${parsed.host}/${parsed.owner}/${parsed.repo}`;

  return {
    configured: true,
    raw,
    host: parsed.host,
    owner: parsed.owner,
    repo: parsed.repo,
    provider,
    webUrl,
    branch: branch === 'HEAD' ? 'main' : branch,
    fileSegment: provider === 'bitbucket' ? 'src' : 'blob',
  };
}

/** URL that opens a "create pull request" comparison view — the manual fallback. */
export function compareUrl(remote, base, head) {
  if (!remote?.webUrl) return null;
  if (remote.provider === 'bitbucket') {
    return `${remote.webUrl}/pull-requests/new?source=${encodeURIComponent(head)}&dest=${encodeURIComponent(base)}`;
  }
  return `${remote.webUrl}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?expand=1`;
}

/**
 * The branch pull requests normally target: whatever `origin/HEAD` points at, then the first of
 * main, master and develop that exists on the remote. Used when `repository.baseBranch` is not
 * set, so the default follows the repository instead of assuming one name for everybody.
 *
 * A repository with no `origin` yet — the normal state right after `git init`, before a first
 * push — has none of those remote refs, so the search falls back to the same three names as
 * local branches. This deliberately never falls back to "whatever branch we are currently on":
 * resolved while standing on a feature branch, that would make the feature branch its own base,
 * which is a true-looking diff of nothing. Only a repository with none of the three names, locally
 * or on the remote, falls through to the literal `main`.
 */
export function defaultBranch(cwd = process.cwd()) {
  const head = git('symbolic-ref --short refs/remotes/origin/HEAD', cwd);
  if (head.startsWith('origin/')) return head.slice('origin/'.length);
  for (const name of ['main', 'master', 'develop']) {
    if (git(`rev-parse --verify --quiet refs/remotes/origin/${name}`, cwd)) return name;
  }
  for (const name of ['main', 'master', 'develop']) {
    if (git(`rev-parse --verify --quiet refs/heads/${name}`, cwd)) return name;
  }
  return 'main';
}

/** Is the GitHub CLI installed AND authenticated? Both, since either alone is useless. */
export function ghAvailable(cwd = process.cwd()) {
  if (!git('--version', cwd)) return false;
  try {
    execSync('gh auth status', { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
