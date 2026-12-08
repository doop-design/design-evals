# design-evals

A minimal design eval. Models make 1080×1080 social ads from a brand kit (Zoom and Doop so far), and every banner is
checked: by code where a rule can be measured, by a judge where it cannot. The results land in a report you can open in
a browser.

```bash
bun install
./kits/zoom/fetch-assets.sh   # once: Zoom's logo and photos (not committed)
npm run eval                  # 3 models × 6 ads (3 per brand) × 2 tries
npm run eval -- --only doop --only opus --repeat 1   # fewer: banners whose model or ad matches every --only
```

Each run writes `runs/<id>/`: `results.json` (the run, one row per banner with its scores), `report.html` and every
banner's HTML and screenshot. The report is drawn from `results.json` alone and redrawn as banners come in; open it
straight from disk. `npm run report runs/<id>` redraws it, and `npm run serve` serves `runs/` on port 4173 for viewing
from another machine.

The report has a summary of every model's pass rate per check, then each ad with its banners side by side: the
checks as chips (hover for the measurement), what failed, and the judge's verdict on every rule.

Models run through the Claude Code and Codex CLIs, on the subscriptions they are signed in to. If `claude` on your PATH
is not the one you use (a shell alias, say), set `CLAUDE_BIN`; `CODEX_BIN` likewise. Chrome is found in the usual
places, or set `CHROME_PATH`.

## CI

`.github/workflows/eval.yml` runs the eval on GitHub Actions: on pull requests that touch the eval (every model and
ad once), nightly (the whole set, which catches a model getting worse) and by hand (Actions → eval → Run workflow,
with optional `only` words and `repeat`). The job fails when the gate in `evals.yaml` fails: a model given the kit
passes under 80% of its checks. The report is the run's `eval-report` artifact, the pass rates are on the job's summary page.

It needs repository secrets: `ANTHROPIC_API_KEY` (or `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`) for the
Claude models and the judge, and `OPENAI_API_KEY` for the Codex model. A full run makes 36 banners and 36 judge
calls, so it costs real money on API keys, and takes one to two hours.

## Checks

Deterministic, measured from the rendered banner:

| Check | Fails when |
|---|---|
| `brand-colours` | under 85% of area or text in the palette (tints and shades count), or under 80% of the colour |
| `brand-fonts` | under 85% of text in a kit font that loaded |
| `brand-logo` | the kit logo is missing or did not load |
| `fits` | text reaches past the canvas, or is cut off by its box |
| `text-overlap` | two pieces of text overlap |
| `type-scale` | more than 4 font sizes |
| `min-text-size` | text under 20px |

Judged (`brand-rules`): a model looks at the screenshot and decides, for every kit rule (visual rules, graphic devices,
layouts, art direction, voice), whether the banner follows it, breaks it, or does not use it, saying what it saw.
Passes when 80% of the rules it could decide are followed. `judge` in `evals.yaml` picks the judge
(`JUDGE_MODEL` overrides it).

The thresholds are first guesses, to be set from where good and bad banners separate.

To check that a check measures the brand at all, add a model with `kit: name-only` to `evals.yaml` for a run by hand:
it gets the brand's name, logo and photos without the kit. A brand check should score it lower than the models given
the kit; when there is one, the gate fails if it does not. It is left out of the nightly run.

## Layout

| Path | What it is |
|---|---|
| `evals.yaml` | the models, the ads (brand kit, message, call to action), tries and concurrency |
| `prompts/designer.md` | the designer's system prompt |
| `kits/zoom/` | Zoom's brand kit, from its public guidelines; its logo and photos come from `fetch-assets.sh` |
| `kits/doop/` | Doop's brand kit, from the Doop repo's tokens, logo, home wave and README screenshots |
| `src/run.ts` | runs every model × ad × try, checks each banner, writes the results and the report |
| `src/banner.ts` | asks a model for the banner, renders it, screenshots and measures it |
| `src/checks.ts` | the deterministic checks and the judge |
| `src/results.ts` | the results format: a run of rows, one per banner, with their scores |
| `src/report.ts` | the HTML report |
| `src/serve.ts` | serves `runs/` for viewing on another machine |
| `src/render.ts` | Chrome, with the kit's files served locally |
| `src/measure.ts` | what the deterministic checks read off the page |
| `src/kit.ts` | loads a kit; the kit text the designer reads and the rules the judge holds it to |
| `src/models.ts` | runs a model through the Claude Code or Codex CLI |

## Adding a brand

Make `kits/<brand>/kit.yaml` (name, palette, fonts, logos, rules, then optionally graphic devices, layout types,
imagery with an image library, and voice; `src/kit.ts` has the schema) with its files in `kits/<brand>/assets/`, and
add ads to `evals.yaml` with `kit: kits/<brand>`.
