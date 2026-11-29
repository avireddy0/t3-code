const FORK = { owner: "Envision-Construction", repo: "envision-code" };
const UPSTREAM = { owner: "pingdotgg", repo: "t3code" };
const BASE = "main";
const BRANCH = "sync/upstream";

function commitSha(reference) {
  const object = reference.data.object;
  if (object?.type !== "commit" || !/^[a-f0-9]{40}$/.test(object.sha)) {
    throw new Error("GitHub returned an invalid commit reference");
  }
  return object.sha;
}

async function syncUpstream({ github, repository }) {
  if (repository !== `${FORK.owner}/${FORK.repo}`) {
    throw new Error("Upstream sync is restricted to the Envision Code repository");
  }
  const upstreamSha = commitSha(
    await github.rest.git.getRef({ ...UPSTREAM, ref: `heads/${BASE}` }),
  );
  const { data: comparison } = await github.rest.repos.compareCommitsWithBasehead({
    ...FORK,
    basehead: `${FORK.owner}:${BASE}...${UPSTREAM.owner}:${upstreamSha}`,
    per_page: 1,
  });
  if (!Number.isInteger(comparison.ahead_by) || comparison.ahead_by < 0) {
    throw new Error("GitHub returned an invalid upstream comparison");
  }
  if (comparison.ahead_by === 0) return { status: "up-to-date", upstreamSha };

  let branchSha = null;
  try {
    branchSha = commitSha(await github.rest.git.getRef({ ...FORK, ref: `heads/${BRANCH}` }));
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  const pulls = await github.paginate(github.rest.pulls.list, {
    ...FORK,
    state: "open",
    base: BASE,
    head: `${FORK.owner}:${BRANCH}`,
    per_page: 100,
  });
  if (pulls.length > 1) throw new Error("Multiple upstream-sync PRs require maintainer review");

  if (branchSha === null) {
    await github.rest.git.createRef({ ...FORK, ref: `refs/heads/${BRANCH}`, sha: upstreamSha });
  } else if (branchSha !== upstreamSha) {
    // GitHub enforces ancestry at mutation time, including concurrent branch changes.
    await github.rest.git.updateRef({
      ...FORK,
      ref: `heads/${BRANCH}`,
      sha: upstreamSha,
      force: false,
    });
  }

  const title = `chore: sync upstream ${upstreamSha.slice(0, 12)}`;
  const body = [
    `Review upstream [pingdotgg/t3code@${upstreamSha}](https://github.com/pingdotgg/t3code/commit/${upstreamSha}) for Envision Code.`,
    "",
    "This PR updates source only. Review the diff, approve and run the required checks, then merge with a merge commit to preserve upstream ancestry.",
    "Keep sync/upstream as an upstream-only branch; resolve conflicts on a separate integration branch. Installation and runtime acceptance are separate steps.",
    "",
    "Created by the upstream-sync GitHub Actions workflow. No automatic merge or deployment.",
  ].join("\n");
  const existing = pulls[0];
  if (existing) {
    if (existing.title === title && existing.body === body) {
      return { status: "unchanged", upstreamSha, pullRequest: existing.number };
    }
    await github.rest.pulls.update({ ...FORK, pull_number: existing.number, title, body });
    return { status: "updated", upstreamSha, pullRequest: existing.number };
  }
  const { data: created } = await github.rest.pulls.create({
    ...FORK,
    head: BRANCH,
    base: BASE,
    title,
    body,
  });
  return { status: "created", upstreamSha, pullRequest: created.number };
}

module.exports = { syncUpstream };
