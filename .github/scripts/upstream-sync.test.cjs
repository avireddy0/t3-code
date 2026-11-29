const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");

const { syncUpstream } = require("./upstream-sync.cjs");

const upstreamSha = "a".repeat(40);
const previousSha = "b".repeat(40);
const repository = "Envision-Construction/envision-code";
const fork = { owner: "Envision-Construction", repo: "envision-code" };
const failure = (status) => Object.assign(new Error(`GitHub ${status}`), { status });

function fixture({ ahead = 3, branch = null, pulls = [], updateError, branchError } = {}) {
  const calls = [];
  const record = (name, fn) => async (args) => {
    calls.push({ name, args });
    return { data: await fn(args) };
  };
  const github = {
    rest: {
      git: {
        getRef: record("getRef", (args) => {
          if (args.owner === "pingdotgg") {
            assert.deepEqual(args, { owner: "pingdotgg", repo: "t3code", ref: "heads/main" });
            return { object: { type: "commit", sha: upstreamSha } };
          }
          assert.deepEqual(args, { ...fork, ref: "heads/sync/upstream" });
          if (branchError) throw branchError;
          if (!branch) throw failure(404);
          return { object: { type: "commit", sha: branch } };
        }),
        createRef: record("createRef", () => ({})),
        updateRef: record("updateRef", () => {
          if (updateError) throw updateError;
          return {};
        }),
      },
      repos: {
        compareCommitsWithBasehead: record("compare", (args) => {
          assert.deepEqual(args, {
            ...fork,
            basehead: `Envision-Construction:main...pingdotgg:${upstreamSha}`,
            per_page: 1,
          });
          return { ahead_by: ahead };
        }),
      },
      pulls: {
        list: record("listPulls", (args) => {
          assert.deepEqual(args, {
            ...fork,
            state: "open",
            base: "main",
            head: "Envision-Construction:sync/upstream",
            per_page: 100,
          });
          return pulls;
        }),
        create: record("createPull", () => ({ number: 23 })),
        update: record("updatePull", () => ({ number: 17 })),
      },
    },
    paginate: async (method, args) => (await method(args)).data,
  };
  const writes = () =>
    calls.filter(({ name }) =>
      ["createRef", "updateRef", "createPull", "updatePull"].includes(name),
    );
  return { github, calls, writes };
}

test("no incoming upstream commits leaves branches and PRs untouched", async () => {
  const f = fixture({ ahead: 0 });
  assert.deepEqual(await syncUpstream({ github: f.github, repository }), {
    status: "up-to-date",
    upstreamSha,
  });
  assert.deepEqual(
    f.calls.map(({ name }) => name),
    ["getRef", "compare"],
  );
  assert.deepEqual(f.writes(), []);
});

test("new upstream commits create the fixed branch and one review PR", async () => {
  const f = fixture();
  const result = await syncUpstream({ github: f.github, repository });
  assert.equal(result.status, "created");
  assert.equal(result.pullRequest, 23);
  assert.deepEqual(
    f.writes().map(({ name }) => name),
    ["createRef", "createPull"],
  );
  assert.deepEqual(f.writes()[0].args, {
    ...fork,
    ref: "refs/heads/sync/upstream",
    sha: upstreamSha,
  });
  const pull = f.writes()[1].args;
  assert.equal(pull.head, "sync/upstream");
  assert.equal(pull.base, "main");
  assert.match(pull.title, /^chore: sync upstream/);
  assert.ok(pull.body.includes(`https://github.com/pingdotgg/t3code/commit/${upstreamSha}`));
  assert.match(pull.body, /review|Review/);
});

test("an existing PR is reused only after a non-force fast-forward", async () => {
  const f = fixture({ branch: previousSha, pulls: [{ number: 17, title: "old", body: "old" }] });
  const result = await syncUpstream({ github: f.github, repository });
  assert.equal(result.status, "updated");
  assert.equal(result.pullRequest, 17);
  assert.deepEqual(
    f.writes().map(({ name }) => name),
    ["updateRef", "updatePull"],
  );
  assert.deepEqual(f.writes()[0].args, {
    ...fork,
    ref: "heads/sync/upstream",
    sha: upstreamSha,
    force: false,
  });
  assert.equal(f.writes()[1].args.pull_number, 17);
});

test("a fast-forward rejection leaves the existing PR unchanged", async () => {
  const error = failure(422);
  const f = fixture({ branch: previousSha, pulls: [{ number: 17 }], updateError: error });
  await assert.rejects(
    syncUpstream({ github: f.github, repository }),
    (actual) => actual === error,
  );
  assert.deepEqual(
    f.writes().map(({ name }) => name),
    ["updateRef"],
  );
  assert.equal(f.writes()[0].args.force, false);
});

test("a branch already at the upstream SHA can recover a missing PR", async () => {
  const f = fixture({ branch: upstreamSha });
  await syncUpstream({ github: f.github, repository });
  assert.deepEqual(
    f.writes().map(({ name }) => name),
    ["createPull"],
  );
});

test("repeated runs do not rewrite an unchanged PR", async () => {
  const first = fixture({ branch: upstreamSha });
  await syncUpstream({ github: first.github, repository });
  const { title, body } = first.writes()[0].args;
  const second = fixture({ branch: upstreamSha, pulls: [{ number: 17, title, body }] });
  const result = await syncUpstream({ github: second.github, repository });
  assert.equal(result.status, "unchanged");
  assert.deepEqual(second.writes(), []);
});

test("unexpected ref API errors never masquerade as an absent branch", async () => {
  const error = failure(403);
  const f = fixture({ branchError: error });
  await assert.rejects(
    syncUpstream({ github: f.github, repository }),
    (actual) => actual === error,
  );
  assert.deepEqual(f.writes(), []);
});

test("ambiguous duplicate PRs stop before branch or PR mutation", async () => {
  const f = fixture({ branch: previousSha, pulls: [{ number: 17 }, { number: 18 }] });
  await assert.rejects(syncUpstream({ github: f.github, repository }), /multiple|Multiple/);
  assert.deepEqual(f.writes(), []);
});

test("an unrecognized repository or comparison fails closed", async () => {
  const f = fixture();
  await assert.rejects(
    syncUpstream({ github: f.github, repository: "someone/else" }),
    /repository/,
  );
  assert.deepEqual(f.calls, []);
  const broken = fixture({ ahead: undefined });
  broken.github.rest.repos.compareCommitsWithBasehead = async () => ({ data: {} });
  await assert.rejects(syncUpstream({ github: broken.github, repository }), /comparison/);
  assert.deepEqual(broken.writes(), []);
});

test("workflow is pinned, fork-scoped, serialized and limited to review PR updates", () => {
  const workflow = readFileSync(join(__dirname, "..", "workflows", "upstream-sync.yml"), "utf8");
  assert.match(workflow, /schedule:\n\s+- cron:/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /github\.repository == 'Envision-Construction\/envision-code'/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /ref: main/);
  const permissions = [
    ...workflow.matchAll(/^\s+(contents|pull-requests|actions|workflows|id-token): (\w+)$/gm),
  ].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(permissions.sort(), ["contents:write", "pull-requests:write"]);
  const actions = [...workflow.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
  assert.equal(actions.length, 2);
  for (const action of actions)
    assert.match(action, /^actions\/(?:checkout|github-script)@[a-f0-9]{40}$/);
  assert.doesNotMatch(
    workflow,
    /pull_request_target|secrets\.|auto-merge|npm install|vp install|deploy/i,
  );
});
