import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const workflow = readFileSync(new URL("../.github/workflows/select-ci.yml", import.meta.url), "utf8");
const script = workflow.split(/          script: \|\r?\n/)[1];
const checks = {
  storybook: "Builds component stories.",
  visual: "Checks desktop and portal screenshots.",
  e2e: "Runs browser journeys.",
};
const choice = (name, value) => ({ type: "choice", name, choice: value });

async function run({
  answers = [],
  descriptions = checks,
  key = "test-key",
  files = [{ filename: "docs/current.md", previous_filename: "docs/old.md" }],
  responseOk = true,
  patchPaths = [],
} = {}) {
  const outputs = new Map();
  const requests = [];
  const notices = [];
  const core = {
    setOutput: (name, value) => outputs.set(name, value),
    notice: (message) => notices.push(message),
    warning: (message) => notices.push(message),
  };
  const github = {
    request: async (_route, { basehead }) => {
      assert.equal(basehead, "base...head");
      return { data: { files } };
    },
    rest: {
      repos: {
        getContent: async ({ path, ref }) => {
          assert.equal(path, "docs/architecture.md");
          assert.equal(ref, "base");
          return { data: { type: "file", encoding: "base64", content: Buffer.from("Repo context").toString("base64") } };
        },
      },
    },
  };
  await runInNewContext(`(async () => {\n${script}\n})()`, {
    AbortSignal,
    Buffer,
    context: { repo: {}, payload: { pull_request: { base: { sha: "base" }, head: { sha: "head" } } } },
    core,
    github,
    process: { env: { CHECKS: JSON.stringify(descriptions), CODEMAP: "docs/architecture.md", DECISIONS_API_KEY: key, PATCH_PATHS: JSON.stringify(patchPaths) } },
    fetch: async (url, request) => {
      assert.equal(url, "https://api.openai.com/v1/decisions");
      requests.push(JSON.parse(request.body));
      return { ok: responseOk, status: 429, json: async () => ({ answers }) };
    },
  });
  return { decisions: JSON.parse(outputs.get("decisions")), skips: outputs.get("skip-list"), requests, notices };
}

test("shares one payload across three independently named checks", async () => {
  const { decisions, skips, requests } = await run({
    answers: [choice("e2e", "run"), choice("storybook", "skip"), choice("visual", "unsure")],
  });
  assert.deepEqual(decisions, { storybook: "skip", visual: "unsure", e2e: "run" });
  assert.equal(requests.length, 1);
  assert.equal(skips, ",storybook,");
  assert.equal(requests[0].model, "gpt-6-luna");
  assert.deepEqual(requests[0].questions.map(({ name }) => name), Object.keys(checks));
  assert.deepEqual(JSON.parse(requests[0].input), {
    codemap: "Repo context",
    changedPaths: ["docs/old.md", "docs/current.md"],
  });
});

test("missing, duplicate, and invalid answers run the affected checks", async () => {
  const { decisions } = await run({
    answers: [choice("storybook", "skip"), choice("storybook", "skip"), choice("e2e", "invalid")],
  });
  assert.deepEqual(decisions, { storybook: "unsure", visual: "unsure", e2e: "unsure" });
});

test("missing key, invalid input and incomplete comparisons avoid the model call", async () => {
  for (const options of [{ key: "" }, { descriptions: { "bad id": "test" } }, { files: Array(300).fill({}) }]) {
    const result = await run(options);
    assert.deepEqual(result.decisions, {});
    assert.equal(result.requests.length, 0);
    assert.equal(result.skips, "");
  }
});

test("an API failure produces no skips", async () => {
  const result = await run({ responseOk: false });
  assert.deepEqual(result.decisions, {});
  assert.equal(result.skips, "");
  assert.ok(result.notices.some((notice) => notice.includes("HTTP 429")));
});

test("only opted-in file patches are sent, including when a path is renamed", async () => {
  const patch = "@@ -1 +1 @@\n-old job\n+new job";
  const files = [
    { filename: "new-workflow.yml", previous_filename: "workflow.yml", additions: 1, deletions: 1, patch },
    { filename: "app.ts", additions: 1, deletions: 1, patch },
  ];
  const { requests } = await run({ files, patchPaths: ["workflow.yml"] });
  assert.deepEqual(JSON.parse(requests[0].input).patches, [{ path: "new-workflow.yml", patch }]);
});

test("a requested patch must be complete and bounded before any skips are allowed", async () => {
  for (const patch of [undefined, "@@ -1 +1 @@\n+partial", `@@ -1 +1 @@\n-old\n+${"x".repeat(24_000)}`]) {
    const result = await run({
      patchPaths: ["workflow.yml"],
      files: [{ filename: "workflow.yml", additions: 1, deletions: 1, patch }],
      answers: [choice("e2e", "skip")],
    });
    assert.equal(result.requests.length, 0);
    assert.equal(result.skips, "");
  }
});
