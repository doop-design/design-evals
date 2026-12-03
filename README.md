# design-evals

A minimal design eval. Models make a 1080×1080 Zoom social ad from Zoom's brand kit, and every banner is checked: by
code where a rule can be measured, by a judge where it cannot. Runs on [promptfoo](https://promptfoo.dev).

```bash
bun install
./kits/zoom/fetch-assets.sh   # once: Zoom's logo and photos (not committed)
npm run eval                  # 4 models × 3 messages × 2 tries
npm run view                  # every banner with its checks
```

Models run through the Claude Code and Codex CLIs, on the subscriptions they are signed in to. If `claude` on your PATH
is not the one you use (a shell alias, say), set `CLAUDE_BIN`; `CODEX_BIN` likewise. Chrome is found in the usual
places, or set `CHROME_PATH`. Banners are saved in `runs/`.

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

Judged (`brand-rules`): a model looks at the screenshot and decides, for every kit rule (visual rules, the Reveal,
layouts, art direction, voice), whether the banner follows it, breaks it, or does not use it, saying what it saw.
Passes when 80% of the rules it could decide are followed. `JUDGE_MODEL` picks the judge (default
`claude:claude-opus-5-5`).

The thresholds are first guesses, to be set from where good and bad banners separate.

`claude-opus-5-5 (name only)` is the baseline: the brand's name, logo and photos without the kit. A check is only
worth keeping if it scores the baseline lower than the models given the kit.

## Layout

| Path | What it is |
|---|---|
| `eval.yaml` | the models, the three ad messages, the checks every banner gets |
| `prompts/designer.md` | the designer's system prompt |
| `kits/zoom/` | Zoom's brand kit, from its public guidelines, and its assets |
| `src/provider.ts` | asks a model for the banner, renders it, measures it |
| `src/render.ts` | Chrome, with the kit's files served locally |
| `src/measure.ts` | what the deterministic checks read off the page |
| `src/assertions.ts` | the checks and the judge |
| `src/kit.ts` | loads a kit; the kit text the designer reads and the rules the judge holds it to |
| `src/models.ts` | runs a model through the Claude Code or Codex CLI |
