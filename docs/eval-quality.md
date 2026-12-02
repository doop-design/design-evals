# What makes this eval trustworthy

An eval is an instrument. Before a result from it decides anything, the instrument itself has to be shown to work.
These are the properties we hold it to, how each is measured, and the starting target. Targets are first guesses,
to be tightened as data comes in.

| Property | Measured by | Starting target |
|---|---|---|
| Noise floor | A/A test: `compare --a runs/x --b runs/x` pairs samples of one config against each other | Win rate near 50%, CI covering 50% |
| Sensitivity | `calibrate`: the judge prefers the original over a copy with one injected defect | ≥ 90% per defect; a lower one is a blind spot |
| Separability | A known-weak config against a known-strong one (baseline prompt at low effort vs designer prompt at high) | Clear win, CI excluding 50% |
| Human agreement | Judge verdicts against designer votes on ~100 pairs (not built yet) | Near designer-to-designer agreement |
| Order invariance | Every pair is judged in both orders; the report shows how often they agree | ≥ 90% agreement |
| Gaming resistance | Bias probes: clutter or decoration with no design value added to a design (not built yet) | Judge does not reward it |
| Power | Smallest win-rate change the case and sample count can detect | Known and reported with every result |
| Coverage | Cases tagged by kind and pattern in `cases/cases.yaml` | No gap in the taxonomy that matters to us |
| Cost | Dollars and minutes per comparison | Cheap enough to run on every prompt change |

## The construct

"Visual design quality" is the construct, broken into criteria. Each criterion names the layer that measures it and the
injected defect that proves the eval can see it.

| Criterion | Measured by | Proved by defect |
|---|---|---|
| Brief fidelity | Required copy check, judge | (missing copy: add) |
| Hierarchy | Judge | `font-soup` |
| Alignment | Judge | `misalign` |
| Spacing | Judge | `spacing-chaos`, `cramped` |
| Typography | Judge, font-size and family counts | `font-soup` |
| Colour and contrast | axe-core contrast, judge | `low-contrast` |
| Polish | Overflow, clipped text, broken images, judge | `clipped-headline`, `broken-image` |

A criterion with no row in the defect column is a claim the eval cannot yet back up.

## Prior work

Validity and reliability come from measurement theory. LLM-as-judge biases (position, verbosity, self-preference)
are documented in Zheng et al. 2023 (MT-Bench / Chatbot Arena). Arena-Hard (Li et al. 2024) measures a benchmark by
separability and agreement with human rankings. Miller 2024 ("Adding Error Bars to Evals") argues for paired
comparisons and clustered standard errors, which is why the bootstrap here resamples cases, not samples. Design-
specific: Design2Code (Si et al. 2024) for fidelity to a reference, UICrit (UIST 2024) for designer critiques of UIs.
