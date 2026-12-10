# CI selector

Use GPT-6 Luna to decide which optional pull request checks can be skipped. The reusable workflow sends the repository context and changed paths to OpenAI in one request.

## Adopt it

1. Add a short `.github/ci-context.md` to the base branch or pass the path to an existing architecture document. Explain what the product does, where its main parts live, and which boundaries the checks exercise.
2. Add a Decisions API key as a repository Actions secret. Pass only that secret to the selector.
3. Give every eligible check a stable ID and a short description. Use a reviewed commit SHA for the shared workflow.

```yaml
jobs:
  select-ci:
    uses: BITRATE-Labs/ci-select/.github/workflows/select-ci.yml@<commit-sha>
    permissions:
      contents: read
    with:
      checks: |
        {
          "storybook": "Builds component stories and runs interaction tests."
        }
    secrets:
      decisions-api-key: ${{ secrets.CI_DECISIONS_API_KEY }}

  storybook:
    needs: select-ci
    if: ${{ !cancelled() && (needs.select-ci.result != 'success' || !contains(needs.select-ci.outputs.skip-list, ',storybook,')) }}
    runs-on: ubuntu-latest
    steps:
      - run: echo "Run the repository's Storybook checks here"
```

Add repo-specific conditions to force checks when CI wiring and known direct inputs change. The `decisions` output is a JSON map for inspection. Use `skip-list` in job conditions. Check for a complete ID with commas on both sides, as in the example. An empty skip list runs every eligible check. IDs start with a lowercase letter and may contain lowercase letters, digits, underscores, and hyphens.

The selector runs on same-repository `pull_request` events. It reads the context file from the event's base commit and compares the event's base and head. A comparison that reaches GitHub's file limit, an unreadable context file, a missing key, or a failed request yields no skips.

Set `patch-paths` to a JSON array of exact repository paths when filenames
alone are ambiguous. The selector sends changed hunks only for those files.
Absent, incomplete, or over-budget requested hunks yield no skips. The
combined patch limit is 24,000 UTF-8 bytes. By default, the selector sends
changed paths and the base codemap without any diff hunks.

Run the workflow-script tests with `node --test`.

## Maintain the shared workflow

Use a dedicated OpenAI API key with the least available permissions for the Decisions API. Review changes to the pinned commit before updating a caller that supplies the key. The job runs with read-only repository access, a two-minute timeout, and a guard for same-repository pull requests. The protected default branch keeps published commits reachable.

If GitHub cannot load the pinned workflow, restore access to the shared repository or pin a prior verified commit. To recover CI while the shared workflow is unavailable, remove the selector call in the consumer and set the affected checks to run under their repo-local conditions.
