// Reads public GitHub data for the configured user and saves it to profile/data/github.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.log('GITHUB_TOKEN is not set: nothing fetched. Cards will use sample data unless profile/data/github.json exists.');
  process.exit(0);
}

const here = new URL('./', import.meta.url);
const { username } = JSON.parse(await readFile(new URL('config.json', here), 'utf8'));
// GitHub Actions sets GITHUB_GRAPHQL_URL itself.
const endpoint = process.env.GITHUB_GRAPHQL_URL || 'https://api.github.com/graphql';

async function graphql(query, variables) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'profile-cards' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GitHub API answered ${res.status}: ${await res.text()}`);
  const body = await res.json();
  if (body.errors) throw new Error(`GitHub API: ${body.errors.map((e) => e.message).join('; ')}`);
  if (!body.data?.user) throw new Error(`GitHub user "${username}" was not found`);
  return body.data.user;
}

const profile = await graphql(
  `query($login: String!) {
    user(login: $login) {
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      contributionsCollection {
        contributionYears
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount contributionLevel } }
        }
      }
    }
  }`,
  { login: username },
);

async function fetchRepos() {
  const repos = [];
  let after = null;
  do {
    const { repositories } = await graphql(
      `query($login: String!, $after: String) {
        user(login: $login) {
          repositories(first: 100, after: $after, ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false) {
            totalCount
            pageInfo { hasNextPage endCursor }
            nodes {
              stargazerCount
              languages(first: 50, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name } } }
            }
          }
        }
      }`,
      { login: username, after },
    );
    repos.push(...repositories.nodes);
    after = repositories.pageInfo.hasNextPage ? repositories.pageInfo.endCursor : null;
  } while (after);
  return repos;
}

// contributionsCollection covers one year at most, so ask for each year and add them up.
async function fetchCommits(years) {
  if (!years.length) return 0;
  const fields = years.map(
    (y) => `y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y}-12-31T23:59:59Z") { totalCommitContributions }`,
  );
  const user = await graphql(`query($login: String!) { user(login: $login) { ${fields.join('\n')} } }`, { login: username });
  return years.reduce((sum, y) => sum + user[`y${y}`].totalCommitContributions, 0);
}

const { contributionYears, contributionCalendar } = profile.contributionsCollection;
const [repos, commits] = await Promise.all([fetchRepos(), fetchCommits(contributionYears)]);

const languages = {};
for (const repo of repos) {
  for (const { size, node } of repo.languages.edges) languages[node.name] = (languages[node.name] ?? 0) + size;
}

const LEVELS = ['NONE', 'FIRST_QUARTILE', 'SECOND_QUARTILE', 'THIRD_QUARTILE', 'FOURTH_QUARTILE'];
const data = {
  username,
  stats: {
    commits,
    prs: profile.pullRequests.totalCount,
    issues: profile.issues.totalCount,
    stars: repos.reduce((sum, r) => sum + r.stargazerCount, 0),
    repos: repos.length,
    followers: profile.followers.totalCount,
  },
  languages,
  calendar: {
    total: contributionCalendar.totalContributions,
    days: contributionCalendar.weeks.flatMap((w) =>
      w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, level: LEVELS.indexOf(d.contributionLevel) })),
    ),
  },
};

await mkdir(new URL('data/', here), { recursive: true });
await writeFile(new URL('data/github.json', here), JSON.stringify(data, null, 2));
console.log(`Saved profile/data/github.json: ${data.calendar.total} contributions this year, ${repos.length} repos.`);
