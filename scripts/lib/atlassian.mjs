/**
 * Atlassian Cloud REST client for the `api` route — Jira, Confluence and Bitbucket.
 *
 * ROUTING, THE EXPENSIVE PART TO REDISCOVER
 * Atlassian's scoped ("granular") API tokens are only honored through the gateway at
 * https://api.atlassian.com/ex/{product}/{cloudId}/... . Calling the site domain
 * directly (https://{site}.atlassian.net/rest/api/3/...) with a scoped token does not
 * fail loudly: it accepts the Basic auth header and then behaves as an unauthenticated
 * request, returning 200s with empty results and 404s on resources that plainly exist.
 * That reads as a permissions problem but is a routing one. So this client always
 * resolves the site's cloudId first — via the unauthenticated /_edge/tenant_info
 * endpoint — and calls through the gateway, which works for classic and scoped tokens
 * alike, meaning no configuration has to change based on which kind of token is in use.
 *
 * Bitbucket is the exception: it is not a cloudId-addressed product, so it keeps its own
 * api.bitbucket.org base while reusing the same Atlassian credentials.
 */

const cloudIdCache = new Map();

export class AtlassianError extends Error {
  constructor(message, { status, body, url } = {}) {
    super(message);
    this.name = 'AtlassianError';
    this.status = status;
    this.body = body;
    this.url = url;
  }
}

export async function resolveCloudId(site) {
  if (!site) throw new AtlassianError('No Atlassian site configured');
  if (cloudIdCache.has(site)) return cloudIdCache.get(site);

  const url = `https://${site}/_edge/tenant_info`;
  let res;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new AtlassianError(`could not reach ${site}: ${e.message}`, { url });
  }
  if (!res.ok) {
    throw new AtlassianError(`could not resolve cloudId for ${site} (HTTP ${res.status})`, {
      status: res.status,
      url,
    });
  }
  const { cloudId } = await res.json();
  cloudIdCache.set(site, cloudId);
  return cloudId;
}

const basicAuth = (email, token) =>
  'Basic ' + Buffer.from(`${email}:${token}`).toString('base64');

/**
 * Build a request function bound to one product and one set of credentials.
 * `product` is 'jira' or 'confluence'; `prefix` is the path prefix appended after the
 * cloudId, e.g. '/rest/api/3' for Jira or '/wiki/api/v2' for Confluence.
 */
export function createClient({ site, email, token, product, prefix }) {
  if (!email || !token) throw new AtlassianError('Missing ATLASSIAN_USER_NAME / ATLASSIAN_API_TOKEN');

  return async function request(method, path, body, { raw = false } = {}) {
    const cloudId = await resolveCloudId(site);
    const url = `https://api.atlassian.com/ex/${product}/${cloudId}${prefix}${path}`;
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: basicAuth(email, token),
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    const text = await res.text();
    if (!res.ok) {
      throw new AtlassianError(`${method} ${path} → HTTP ${res.status}`, {
        status: res.status,
        body: text,
        url,
      });
    }
    if (raw) return text;
    return text ? JSON.parse(text) : null;
  };
}

export const createJiraClient = (o) => createClient({ ...o, product: 'jira', prefix: '/rest/api/3' });
export const createConfluenceClient = (o) =>
  createClient({ ...o, product: 'confluence', prefix: '/wiki/api/v2' });

/**
 * Bitbucket Cloud. Not cloudId-addressed, so it talks to api.bitbucket.org directly.
 *
 * Two credentials work, and which one you have decides the header:
 *
 *   Atlassian API token   Basic base64(email:token). Reuses the same credential as Jira
 *                         and Confluence, so there is no second secret — but the token
 *                         must have been created WITH Bitbucket scopes, since scopes are
 *                         fixed at creation and cannot be added later.
 *
 *   Bitbucket access token  Bearer <token>. A repository- or workspace-scoped token that
 *                         belongs to the repo rather than to a person, so it survives
 *                         someone leaving and can be limited to exactly one repository.
 *
 * The Bearer form wins when both are present: a credential scoped to one repository is
 * the safer thing to be holding.
 */
export function createBitbucketClient({ email, token, accessToken }) {
  if (!accessToken && (!email || !token)) {
    throw new AtlassianError('Missing BITBUCKET_ACCESS_TOKEN, or ATLASSIAN_USER_NAME / ATLASSIAN_API_TOKEN');
  }
  const authorization = accessToken ? `Bearer ${accessToken}` : basicAuth(email, token);

  return async function request(method, path, body) {
    const url = `https://api.bitbucket.org/2.0${path}`;
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: authorization,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new AtlassianError(`${method} ${path} → HTTP ${res.status}`, {
        status: res.status,
        body: text,
        url,
      });
    }
    return text ? JSON.parse(text) : null;
  };
}
