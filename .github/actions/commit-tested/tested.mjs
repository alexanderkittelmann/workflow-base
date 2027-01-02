// Did this commit already pass its tests on the main branch? (workflow-base#56)
//
// The answer decides whether a release skips its test run, so every doubt means "no": the
// tests then simply run again. That is also why nothing in here fails the job.
//
// A run that is still going is the one answer worth waiting for (workflow-base#60): a release cut
// right after the merge would otherwise run the same suite next to it. The wait is bounded.
//
// Env (set by action.yml): WORKFLOW, JOB, SHA, BRANCH, REPOSITORY, GH_TOKEN,
// WAIT_MINUTES, POLL_SECONDS;
// GITHUB_API_URL / GITHUB_OUTPUT / GITHUB_STEP_SUMMARY from the runner.
// Node only: the self-hosted build runner has node but no jq.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const no = (reason) => ({ tested: false, reason });
const notYet = (reason) => ({ ...no(reason), pending: true });

async function get(path) {
  const { GITHUB_API_URL: api = 'https://api.github.com', GH_TOKEN: token } = process.env;
  const res = await fetch(`${api}${path}`, {
    headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${path.split('?')[0]}`);
  return res.json();
}

const state = ({ status, conclusion }) => conclusion ?? status;

/** `{ tested, reason }` for `sha`; waits up to `waitMinutes` for a run that is still going. Never throws. */
export async function lookUp({ waitMinutes = 0, pollSeconds = 30, ...question }) {
  const deadline = Date.now() + waitMinutes * 60_000;
  let verdict = await lookUpOnce(question);
  let waiting = verdict.pending;
  while (waiting && Date.now() < deadline) {
    console.log(`Waiting: ${verdict.reason}`);
    await new Promise((r) => setTimeout(r, pollSeconds * 1000));
    verdict = await lookUpOnce(question);
    // Once the run was seen going, one unreadable answer does not end the wait.
    waiting = verdict.pending || verdict.unreadable;
  }
  return { tested: verdict.tested, reason: verdict.reason };
}

async function lookUpOnce({ repository, workflow, job, sha, branch }) {
  if (!workflow || !job) return no('workflow and job must both be set');
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) return no(`"${sha}" is not a full commit SHA`);
  try {
    const query = new URLSearchParams({ head_sha: sha, event: 'push', branch, per_page: '100' });
    const found = await get(`/repos/${repository}/actions/workflows/${encodeURIComponent(workflow)}/runs?${query}`);
    // Checked again here: a filter the API ignored must not let a PR run or another commit count.
    const runs = found.workflow_runs.filter((r) => r.head_sha === sha && r.event === 'push' && r.head_branch === branch);
    if (runs.length === 0) return no(`no push run of ${workflow} on ${branch}`);
    let going = null;
    for (const run of runs) {
      const running = run.status !== 'completed';
      if (!running && state(run) !== 'success') return no(`run ${run.html_url} is "${state(run)}"`);
      // A run is also green when the job that tests was skipped, so the job has to prove itself.
      const { jobs } = await get(`/repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
      const match = jobs.find((j) => j.name === job);
      if (running) {
        // A job that already ended badly settles it. A missing one may still be created.
        if (match?.status === 'completed' && match.conclusion !== 'success') {
          return no(`job "${job}" of run ${run.html_url} is "${state(match)}"`);
        }
        going ??= notYet(`run ${run.html_url} is "${state(run)}"`);
        continue;
      }
      if (!match) return no(`run ${run.html_url} has no job "${job}"`);
      if (state(match) !== 'success') return no(`job "${job}" of run ${run.html_url} is "${state(match)}"`);
    }
    return going ?? { tested: true, reason: `job "${job}" passed in ${runs[0].html_url}` };
  } catch (e) {
    return { ...no(`the result is not readable: ${e.message}`), unreadable: true };
  }
}

async function main() {
  const env = process.env;
  const { tested, reason } = await lookUp({
    repository: env.REPOSITORY,
    workflow: env.WORKFLOW,
    job: env.JOB,
    sha: env.SHA,
    branch: env.BRANCH,
    waitMinutes: Number(env.WAIT_MINUTES) || 0,
    pollSeconds: Number(env.POLL_SECONDS) || 30,
  });
  const text = `${env.SHA} ${tested ? 'is already tested' : 'does not count as tested'}: ${reason}`.replace(/\s+/g, ' ');
  console.log(`::notice title=Commit tested::${text.replace(/%/g, '%25')}`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `### Commit tested\n${text}\n`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `tested=${tested}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
