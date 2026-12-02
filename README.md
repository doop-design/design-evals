# design-evals

Evals for visual design quality: web interfaces and marketing assets. Proof of concept.

It answers one question: **did this change (a prompt, a model, an effort level) make designs better or worse?**

```
case (brief + format + required copy) → model → HTML → Chromium → screenshots + checks → pairwise judge → report
```

- **Cases** (`cases/cases.yaml`): 10 web pages, judged at 1440px and 375px, and 5 marketing assets at their exact size.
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
