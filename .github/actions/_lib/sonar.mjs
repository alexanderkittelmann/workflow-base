// SonarQube client shared by `sonar-pr-new-issues` and `sonar-gate-tracking-issue` (workflow-base#47).
//
// Not an action itself (no action.yml). The runner downloads the whole repo at the
// caller's pinned SHA, so an action's relative import of this file always resolves
// to the same commit. Env: SONAR_HOST_URL, SONAR_TOKEN.

/** Timeout, DNS, TLS or a 5xx: an outage, which callers report as a warning, never as a red run. */
export class ServerUnavailable extends Error {}

/** Calls the SonarQube web API. `null` on a 404 with `allow404`, `{}` on an empty body. */
export async function sonar(path, { method = 'GET', allow404 = false } = {}) {
  const { SONAR_HOST_URL: host, SONAR_TOKEN: token } = process.env;
  let res;
  try {
    res = await fetch(`${host}${path}`, {
      method,
      headers: { Authorization: `Basic ${Buffer.from(`${token}:`).toString('base64')}` },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new ServerUnavailable(`${method} ${path}: ${e.message}`);
  }
  if (allow404 && res.status === 404) return null;
  if (res.status >= 500) throw new ServerUnavailable(`${method} ${path}: HTTP ${res.status}`);
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

/**
 * Key of the analysis of `revision`, or `null` when none appeared within `waitSeconds`. An outage is
 * retried until then (workflow-base#60): callers end green on `ServerUnavailable`, so one dropped
 * request would skip the whole check. It is thrown only when the last request still failed.
 */
export async function waitForAnalysis(projectKey, revision, waitSeconds, pollSeconds) {
  const deadline = Date.now() + waitSeconds * 1000;
  let outage = null;
  while (Date.now() < deadline) {
    // 404 until the compute engine has created the project (a PR's scratch project is new).
    try {
      const page = await sonar(`/api/project_analyses/search?project=${encodeURIComponent(projectKey)}&ps=5`, { allow404: true });
      const hit = page?.analyses?.find((a) => a.revision === revision);
      if (hit) return hit.key;
      outage = null;
      console.log(`Waiting for SonarQube to process the analysis of ${revision}...`);
    } catch (e) {
      if (!(e instanceof ServerUnavailable)) throw e;
      outage = e;
      console.log(`SonarQube unreachable, trying again: ${e.message}`);
    }
    await new Promise((r) => setTimeout(r, pollSeconds * 1000));
  }
  if (outage) throw outage;
  return null;
}

/** Escapes a value for a Markdown table cell. */
export function cell(value) {
  return String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}
