# design-evals

[![Doop Design Evals showing model results for brand colors and fonts](.github/design-evals.png)](https://doop.design/c/1cuVrEwm96?frame=8bawVhT4MH)

Design evals help you check whether LLMs follow your design, brand, and other guidelines. Give each model a brief and score its output against those guidelines. You can see which rules each model follows and where a prompt change improves or hurts the result.

- **Deterministic checks** measure the rendered HTML. For example, they can flag overlapping text or verify that a required font loaded.
- **LLM-as-a-judge** uses a model to review the design against a rubric. For example, the judge can assess whether the most important message stands out and explain what draws the eye.

## Score a design

Install Bun, Node.js 24+, and Chrome. A case YAML file names the HTML, its viewport, the original prompt, and the rules to check. Keep images and stylesheets beside the HTML or in subdirectories. See the [sample case](examples/saved-design/case.yaml).

```bash
bun install
bun run check examples/saved-design/case.yaml --measure-only
bun run check examples/saved-design/case.yaml --judge claude:claude-opus-5-5
```

The first command measures text fit and overlap. The second also judges a screenshot against your rules in the context of the prompt. Sign in to the judge’s CLI (Claude Code or Codex). Both commands print JSON and exit with code 1 if a check fails.

Chrome captures the static HTML at the specified viewport. To judge an existing render, set `screenshot` to a PNG path in the case. Add `brandKit` to check colors, fonts, logos, and the kit’s rules. All paths are relative to the YAML file. [Included brand kits](brand-kits/)

## Run in CI

Score your own design on pull requests and download the per-check results as JSON. The [GitHub Actions setup](docs/ci.md) includes a copyable workflow for browser checks and an optional visual judge.

## Example

This repo includes a [social banner design eval](examples/social-banners/evals.yaml). Claude Opus, Claude Sonnet, and OpenAI GPT generate designs for the same six briefs. Each design is saved as HTML with a case file and scored by the same evaluator.

```bash
bun run example --only doop/agents --repeat 1   # compare all models on one brief
```

Sign in to both model CLIs to run the default lineup. Open `runs/<id>/report.html` to compare models. Select a result to inspect its design and check evidence. To rescore a saved design, pass its `case.yaml` to `bun run check`. HTML from other models, including Kimi and DeepSeek, can use the same case format.

![Run overview with model pass rates, banner previews, and per-check results for one Doop brief](.github/eval-report.png)
