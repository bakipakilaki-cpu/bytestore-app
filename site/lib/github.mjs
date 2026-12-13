// Read-only GitHub REST client: just enough to list releases.
import { execFileSync } from 'node:child_process';

const API = 'https://api.github.com';

/** Token from GITHUB_TOKEN / GH_TOKEN, else `gh auth token`, else none (anonymous, 60 requests/hour). */
export function findToken(env = process.env) {
  if (env.GITHUB_TOKEN) return { token: env.GITHUB_TOKEN.trim(), source: 'GITHUB_TOKEN' };
  if (env.GH_TOKEN) return { token: env.GH_TOKEN.trim(), source: 'GH_TOKEN' };
  try {
    const t = execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10000,
    }).trim();
    if (t) return { token: t, source: 'gh auth token' };
  } catch {
    // gh is not installed or not logged in
  }
  return { token: '', source: 'anonymous' };
}

function nextLink(header) {
  if (!header) return null;
  for (const part of header.split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (m) return m[1];
  }
  return null;
}

export class GitHub {
  constructor({ token = '', fetchImpl = globalThis.fetch, maxPages = 10 } = {}) {
    this.token = token;
    this.fetch = fetchImpl;
    this.maxPages = maxPages;
    this.cache = new Map();
  }

  async get(url) {
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'bytestore-catalog-builder',
    };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const res = await this.fetch(url, { headers });
    if (res.status === 404) return { status: 404, data: null, next: null };
    if (!res.ok) {
      let msg = '';
      try {
        msg = (await res.json()).message || '';
      } catch {
        // not JSON
      }
      const limited = res.headers.get('x-ratelimit-remaining') === '0';
      throw new Error(
        `GitHub ${res.status} for ${url}${msg ? `: ${msg}` : ''}` +
          (limited ? ' (rate limit reached; set GITHUB_TOKEN or log in with `gh auth login`)' : ''),
      );
    }
    return { status: res.status, data: await res.json(), next: nextLink(res.headers.get('link')) };
  }

  /** All releases of owner/name (drafts included as GitHub returns them), or null if the repo does not exist. */
  async releases(repo) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`bad repo name: ${repo}`);
    if (this.cache.has(repo)) return this.cache.get(repo);
    const all = [];
    let url = `${API}/repos/${repo}/releases?per_page=100`;
    for (let page = 0; url && page < this.maxPages; page++) {
      const r = await this.get(url);
      if (r.status === 404) {
        this.cache.set(repo, null);
        return null;
      }
      all.push(...r.data);
      url = r.next;
    }
    this.cache.set(repo, all);
    return all;
  }
}
