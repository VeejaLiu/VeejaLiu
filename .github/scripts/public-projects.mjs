// Only verified public GitHub repository names can enter this README section.
const OPEN = '<!--START_SECTION:public-projects-->';
const CLOSE = '<!--END_SECTION:public-projects-->';
const FULL_NAME = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const SHOWCASE = ['duolinting', 'fc-career-top', 'xiaowen-wechat-miniprogram', 'sciencefictioncollection'];

export function repositoryKey(repository) {
  const value = typeof repository === 'string' ? repository
    : repository?.html_url ?? repository?.full_name;
  if (typeof value !== 'string') return null;
  const name = value.replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '');
  return FULL_NAME.test(name) ? name.toLowerCase() : null;
}

export function publicRepositories(repositories, owner) {
  const valid = new Map();
  for (const repo of repositories) {
    const name = repo?.full_name;
    if (typeof name !== 'string' || !FULL_NAME.test(name) ||
        name.split('/')[0].toLowerCase() !== owner.toLowerCase() ||
        repo.private !== false || repo.visibility !== 'public') continue;
    valid.set(name.toLowerCase(), name);
  }
  return valid;
}

export function matchProjects(projects, weekly, publicRepos) {
  const mappings = new Map();
  for (const project of projects) {
    if (typeof project?.name !== 'string') continue;
    const names = mappings.get(project.name) ?? [];
    names.push(repositoryKey(project.repository));
    mappings.set(project.name, names);
  }
  const totals = new Map();
  for (const item of weekly) {
    const mappingsForName = mappings.get(item?.name);
    if (mappingsForName?.length !== 1 || !publicRepos.has(mappingsForName[0]) ||
        !Number.isFinite(item.total_seconds) || item.total_seconds <= 0) continue;
    const name = publicRepos.get(mappingsForName[0]);
    totals.set(name, (totals.get(name) ?? 0) + item.total_seconds);
  }
  return [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function link(name) {
  return '[' + name.split('/')[1] + '](https://github.com/' + name + ')';
}

export function renderProjects(matches, publicRepos, owner) {
  if (matches.length) {
    return matches.map(([name, seconds]) => {
      const mins = Math.round(seconds / 60);
      const time = mins === 0 ? '<1 min' : (mins >= 60 ? Math.floor(mins / 60) + ' h ' : '') + (mins % 60) + ' min';
      return '- ' + link(name) + ' · ' + time;
    }).join('\n');
  }
  const links = SHOWCASE.map(name => publicRepos.get(owner.toLowerCase() + '/' + name))
    .filter(Boolean).map(name => '- ' + link(name));
  const note = '_Weekly hours are shown only when WakaTime links the project to a verified public repository._';
  return links.length ? note + '\n\n' + links.join('\n') : note;
}

export function replaceProjects(readme, body) {
  const start = readme.indexOf(OPEN);
  const end = readme.indexOf(CLOSE);
  if (start < 0 || end < start || readme.lastIndexOf(OPEN) !== start || readme.lastIndexOf(CLOSE) !== end) {
    throw new Error('README Projects markers are missing or ambiguous');
  }
  return readme.slice(0, start + OPEN.length) + '\n' + body + '\n' + readme.slice(end);
}

export async function main(env = process.env, request = fetch) {
  const repository = env.GITHUB_REPOSITORY;
  const branch = env.PROFILE_BRANCH;
  if (!FULL_NAME.test(repository ?? '') || !branch || !env.PROFILE_GITHUB_TOKEN) {
    throw new Error('Missing profile workflow context');
  }
  const owner = repository.split('/')[0];
  const gh = {
    Authorization: 'Bearer ' + env.PROFILE_GITHUB_TOKEN,
    Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
  };
  const waka = { Authorization: 'Bearer ' + env.PROFILE_WAKATIME_TOKEN };
  async function get(url, headers, label, options = {}) {
    // Never follow redirects with credentials or print provider response bodies.
    const response = await request(url, { headers, redirect: 'error', signal: AbortSignal.timeout(15000), ...options });
    if (!response.ok) throw new Error(label + ' returned HTTP ' + response.status);
    return response.json();
  }

  const repos = [];
  for (let page = 1; ; page++) {
    const rows = await get('https://api.github.com/users/' + owner + '/repos?type=owner&per_page=100&page=' + page, gh, 'Public repository list');
    if (!Array.isArray(rows)) throw new Error('Unexpected GitHub repository list');
    repos.push(...rows);
    if (rows.length < 100) break;
  }
  const publicRepos = publicRepositories(repos, owner);
  let matches = [];
  try {
    if (!env.PROFILE_WAKATIME_TOKEN) throw new Error('Missing WakaTime token');
    const [projects, stats] = await Promise.all([
      get('https://api.wakatime.com/api/v1/users/current/projects', waka, 'WakaTime project mapping'),
      get('https://api.wakatime.com/api/v1/users/current/stats/last_7_days', waka, 'WakaTime weekly stats'),
    ]);
    if (!Array.isArray(projects.data) || !Array.isArray(stats.data?.projects) ||
        stats.data.is_up_to_date === false) {
      throw new Error('Project statistics unavailable or stale');
    }
    matches = matchProjects(projects.data, stats.data.projects, publicRepos);
  } catch {
    console.log('::warning::Weekly linked project hours unavailable; only verified public links will be displayed.');
  }

  const url = 'https://api.github.com/repos/' + repository + '/contents/README.md';
  const file = await get(url + '?ref=' + encodeURIComponent(branch), gh, 'Profile README read');
  if (file.encoding !== 'base64' || typeof file.content !== 'string' || !file.sha) {
    throw new Error('Unexpected GitHub README response');
  }
  const original = Buffer.from(file.content, 'base64').toString('utf8');
  const updated = replaceProjects(original, renderProjects(matches, publicRepos, owner));
  if (updated === original) return;
  await get(url, { ...gh, 'Content-Type': 'application/json' }, 'Profile README update', {
    method: 'PUT', body: JSON.stringify({
      sha: file.sha, branch, message: 'Update public project activity',
      content: Buffer.from(updated, 'utf8').toString('base64'),
    }),
  });
}
