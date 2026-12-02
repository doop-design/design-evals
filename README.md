# design-evals

Evals for visual design quality: web interfaces and marketing assets. Proof of concept.

It answers one question: **did this change (a prompt, a model, an effort level) make designs better or worse?**

Version 1 asks it about **on-brand landing pages**: given a brand kit and a brief, does the design follow the kit,
and is it still a good page? `suites/general.yaml` keeps the earlier mixed set of web pages and marketing assets.

## On-brand (default suite)

`suites/on-brand/` crosses 4 invented brand kits (`brands/*.yaml`: palette, fonts, logo, visual rules, voice) with
3 landing-page briefs (home, launch, campaign): 12 cases. Brands are invented so a model cannot recall them. Each
kit's logo is served to the page from `assets/<brand>/logo.svg` at `https://assets.design-evals.test/...`.

| Metric | How | Layer |
|---|---|---|
| Palette | Share of painted area, of text, and of chromatic colour within the kit's colours, tints and shades (CIE76 ΔE ≤ 6) | Check |
| Type | Share of text set in a kit font that actually loaded | Check |
| Logo | The kit's logo loaded and visible in the first screen | Check |
| Device | The kit's device artwork is used, or the page draws large cut shapes itself (clip-path, SVG polygons) | Check |
| Imagery | Every photo comes from the kit's image library, and none is one of its off-brand decoys | Check |
| Proportions | Each colour's share of painted area is within the kit's min/max | Check |
| Rules followed | Every kit rule (visual, device, layout, imagery, voice) as a follows/breaks/not-applicable question to a judge, which also sees the kit's reference sheet | Judge |
| Recognised (blind) | A judge sees the page and every kit, anonymised and shuffled, and picks one; chance is 1 in 4 | Judge |
| Default leakage | Slop tells the kit did not ask for | Check |
| Separation | Style similarity of two brands' pages for one brief (lower is better), and of one brand's pages across briefs | Check |
| Overall | The pairwise judge, with the kit in its brief and a brand_fidelity criterion | Judge |

A kit can go beyond palette, type and logo, the way real brand guidelines do: `proportions` (a colour's share of the
page), `devices` (the brand's own shapes, with artwork in `assets/<brand>/` and usage rules), `layouts` (named layout
types and when each is for) and `imagery` (an art direction plus an image library; library entries marked
`onBrand: false` are decoys that break it). The `brand` command renders each kit as a reference sheet
(`runs/kits/<brand>.png`) for the rule judge and the report.

### Zoom (a real brand)

`suites/zoom/` holds one real kit, summarised from Zoom's public guidelines (brand.zoom.com): the full palette, Newsreader
and Inter (Zoom's open companions to Zoom Serif and Zoom Sans), the Reveal device and its four layout types, the art
direction, and an image library of six photos from the guidelines plus two posed-stock decoys. Briefs: home page,
product page (AI Companion) and a 1080x1080 social ad. Zoom's logo and photos are not committed:
`suites/zoom/fetch-assets.sh` downloads them. Run it with the full kit and with `--kit name-only` to see what the kit
adds over what a model already knows about Zoom. With one brand there is no blind recognition.

```bash
suites/zoom/fetch-assets.sh
node src/cli.ts run --name zoom-opus --suite suites/zoom/suite.yaml --prompt prompts/brand-designer.md --model claude-cli:claude-opus-5-5 --samples 2
node src/cli.ts run --name zoom-opus-nokit --suite suites/zoom/suite.yaml --prompt prompts/brand-designer.md --model claude-cli:claude-opus-5-5 --kit name-only --samples 2
node src/cli.ts brand --runs runs/zoom-opus,runs/zoom-opus-nokit
```

`--kit name-only` gives the generator only the brand's name, product, logo and image library: the baseline every brand metric must
clearly separate from. Calibration adds four off-brand defects (`generic-palette`, `generic-font`, `no-logo`,
`template-style`) that each take one part of the kit away.

```bash
node src/cli.ts run --name brand-opus --prompt prompts/brand-designer.md --model claude-cli:claude-opus-5-5 --samples 2
node src/cli.ts run --name brand-opus-nokit --prompt prompts/brand-designer.md --model claude-cli:claude-opus-5-5 --kit name-only --samples 2
node src/cli.ts brand --runs runs/brand-opus,runs/brand-opus-nokit
node src/cli.ts calibrate --run runs/brand-opus
```

```
case (brief + format + required copy) → model → HTML → Chromium → screenshots + checks → pairwise judge → report
```

- **Suites** (`suites/`): the on-brand suite above; `general.yaml` has 10 web pages, judged at 1440px and 375px, and 5
  marketing assets at their exact size (`--suite suites/general.yaml`).
- **Generator** (`src/generate.ts`): one Claude call per sample, returning one HTML document. The system prompt is
  the variable under test (`prompts/`); the output contract (single file, allowed image, icon and font sources) is
  fixed by the harness. Refusals are recorded, never retried on another model, so every sample is the model it says.
- **Checks** (`src/checks.ts`): renders without script errors or broken images, no horizontal overflow or text off
  the canvas, no clipped text, required copy present, WCAG AA contrast (axe-core), font-size and colour counts.
- **Judge** (`src/judge.ts`): pairwise A or B, per criterion and overall, with structured output. Every pair is asked
  in both orders; when the orders disagree it counts as a tie.
- **Stats** (`src/stats.ts`): win rate with a 95% bootstrap interval that resamples cases, not samples.
- **Calibration** (`src/perturb.ts`): injects known defects (misalign, low contrast, spacing chaos, font soup,
  clipped headline, broken image, cramped) and measures whether the checks and the judge catch them.

See [docs/eval-quality.md](docs/eval-quality.md) for how the eval itself is judged.

## Setup

```bash
bun install
export ANTHROPIC_API_KEY=...        # generation and judging; checks and defect injection need none
export CHROME_PATH=/path/to/chrome  # optional: otherwise found in the usual places
```

The CLI backends start `claude` and `codex` from `PATH`, not through your shell, so an alias or shell function is
not seen. If `claude --version` and `which claude` disagree, point the eval at the right binary:
`export CLAUDE_BIN="$(command -v claude)"` won't help with an alias, so use its real path (for example
`~/.claude/local/claude`); `CODEX_BIN` does the same for Codex.

Node 24+ runs the TypeScript directly (`node src/cli.ts`, or `bun run evals`).

## Use

```bash
# Generate 15 cases x 3 samples with each prompt, render and check them
node src/cli.ts run --name baseline --prompt prompts/baseline.md
node src/cli.ts run --name designer --prompt prompts/designer.md

# Is the eval's noise floor where it should be? (A/A: sample 0 vs 1 of the same run)
node src/cli.ts compare --a runs/designer --b runs/designer

# Does the judge catch known defects? (--no-judge for checks only, free)
node src/cli.ts calibrate --run runs/designer

# The actual question: is designer better than baseline?
node src/cli.ts compare --a runs/baseline --b runs/designer
```

Every command writes an HTML report under `runs/` with screenshots side by side, failed checks and the judge's
reasoning. `run` resumes: designs already generated are kept.

Offline smoke test with the hand-made designs in `fixtures/goldens`:

```bash
node src/cli.ts import --name goldens --dir fixtures/goldens
node src/cli.ts calibrate --run runs/goldens --no-judge
```

On those three designs the checks catch clipped headlines, low contrast and most broken images, and none of
misalignment, spacing chaos, font soup or cramped padding. That gap is the judge's job, and `calibrate` without
`--no-judge` measures whether it does it.

## Cost (rough)

A run of 15 cases x 3 samples on Claude Opus 5.5 at high effort is in the tens of dollars, mostly output tokens; judging a
comparison (45 pairs, two orders each) is a few dollars more. Use `--cases` and `--samples` to try it small first.

## Known limits

- Photos are random seeded placeholders (picsum.photos); the judge is told to ignore their subject.
- Screenshots of long pages are cut at 3600px (desktop) and 2800px (mobile).
- The checks' thresholds (10 font sizes, 14 colours) are untuned guesses.
- No human ratings yet, so the judge's agreement with designers is unmeasured. Next steps: a small human-vote set,
  bias probes, a Doop generator adapter, a CI subset for prompt changes.
