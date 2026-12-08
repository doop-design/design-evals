# Score a design in GitHub Actions

1. Put a copy of the evaluator in `tools/design-evals/` in your repository. Include `src/`, `package.json`, and `bun.lock`. Include any `brand-kits/` you use.
2. Add `design/case.yaml` using the [sample case](../examples/saved-design/case.yaml). Set `html` to your design’s HTML file, relative to the case. Commit the HTML and assets, or build them before the scoring step.
3. Save this workflow as `.github/workflows/design-check.yml`.

```yaml
name: Design check
on: [pull_request, workflow_dispatch]

permissions:
  contents: read

jobs:
  score:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '24'
      - uses: oven-sh/setup-bun@v2
      - name: Install evaluator dependencies
        working-directory: tools/design-evals
        run: bun install --frozen-lockfile
      - name: Score the design
        working-directory: tools/design-evals
        run: bun run check ../../design/case.yaml --measure-only > ../../scores.json
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: design-scores
          path: scores.json
```

The browser checks run without model credentials. A failed check exits with code 1 and fails the job. Download `design-scores` from the Actions run to see each result and its reason. To block merges on failures, make the `score` job a required status check for your branch.

## Include the visual judge

For Claude, add `ANTHROPIC_API_KEY` as an Actions secret. Insert this step before scoring, then replace the scoring step with the one below. Run credentialed checks on trusted changes.

```yaml
      - name: Install Claude Code
        run: bun add --global --trust @anthropic-ai/claude-code
      - name: Score the design
        working-directory: tools/design-evals
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
        run: bun run check ../../design/case.yaml --judge claude:claude-opus-5-5 > ../../scores.json
```

For Codex, see the CLI installation and API-key sign-in steps in the [banner benchmark workflow](../.github/workflows/eval.yml). Pass `--judge codex:<model>` to the same scoring command.
