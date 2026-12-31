---
name: social-explainer
description: >-
  The single procedure for every Instagram and TikTok video of Frontaliere
  Ticino: create, change, try and diagnose the spoken explainer videos
  (article, job ranking, border waits) that replace the slide carousels and
  Reels. Use whenever a task touches an Instagram or TikTok video, its script,
  hook, voice, scenes, checks, queue entry or the SOCIAL_EXPLAINER_MODE switch.
---

# social-explainer

Since the owner's decision of 2026-12-17 every video on Instagram and TikTok is
a spoken explainer, at the rhythm the slides had (Monday: border + article;
other days: article + job; two posts a day per platform), with no approval of
the single post. **Every video goes out as a post and as a story** on Instagram
(Business Suite); TikTok has no story on the web, so it gets the post only (see
«Stories» below). This skill is the only procedure for them. There is no other
path: no other script synthesises a voice or composes a video with a voice.

## Stories and the length of a video

A story takes 60 seconds at most, so a script has at most **145 spoken words**
(about 52 s at 165-170 words a minute, under 58 s with the pauses). The limit is
in ONE file, `scripts/lib/social-explainer-limits.json` (`spokenWords`,
`storyMaxSeconds`); the validator, the article prompt and the duration check
after the build all read it. Never repeat the number in a script or a prompt.
To stay under it, the voice says only what the card cannot: place and
qualifications go on the screen (the border countdown says crossing, hour and
minutes; where the crossing sits is on the card).

The Remote Config switch `SOCIAL_STORY_MODE` (`off` | `dry` | `live`, default
`off`; the only switch) marks the video as a story: with `dry` the slot record
carries `story: true` and a video longer than 58 s fails; with `live` the queue
entry carries `story: true` too, and the robot posts the story after the Reel of
the same content, in the same window:

- **Where**: Instagram only, through Meta Business Suite
  (`scripts/social-robot/lib/instagram-story.mjs`). instagram.com has no story
  for a video, TikTok has none at all: no emulator and no workaround.
- **AI disclosure**: the Business Suite composer has no AI label, so the
  disclosure is a visible line INSIDE the video, added by the kit, and the video
  record carries `aiDisclosureInVideo: true` (manifest, queue entry). A `live`
  story of a video whose record does not say it is refused (`ai-disclosure-missing`).
  When you change the kit, the line and the flag change together.
- **Never a Facebook story**: the flow unticks the Facebook Page in «Share to»
  and presses «Share» only when it reads back that Instagram is the only target.
- **Failures**: its own journal channel `instagram-story`, its own ledger
  `data/instagram-story-posted.json`, 2 a day; a story error never changes the
  post; a press without proof is `unconfirmed` for stories only; a missed story
  is retried for 24 hours, then it expires (one deduplicated issue).
- **State**: written 2026-12-17 from a survey of the real composer and a dry run on
  the agents' Mac (up to «Share», discarded, nothing posted). The confirmation shown
  after «Share» and the Italian interface were not yet observed; the first `live`
  story may be `unconfirmed` until it is checked by hand. Business Suite counts
  0:55 for a 53.3 s file, so keep the video under the kit's 58 s limit.

## When to use it

- Creating, changing, trying or diagnosing an Instagram or TikTok video.
- Changing a hook, a script template, the voice, the scenes, a check threshold.
- A run of `social-explainer-video.yml` failed, or a video did not come out.
- Adding a new rubric (a new kind of video).

Not for: drafting a one-off caption or comment (`social-content`, `ig-*`), the
robot's browser flows (`scripts/social-robot/README.md`), Facebook, LinkedIn,
Telegram.

## From the data to the post

```
GA4 ranking / job index / border-wait history
  → script            scripts/lib/social-explainer-script-{article,job,border}.mjs
  → structure + facts scripts/lib/social-explainer-script.mjs, social-explainer-facts.mjs  (blocking)
  → meaning check     scripts/lib/social-explainer-meaning-check.mjs                        (articles, blocking)
  → buildExplainer    scripts/social-video (the kit): speech text → voice with direction per
                      sentence and automatic take choice → composition → blocking checks
  → R2 + queue        scripts/lib/social-explainer-{run,publish}.mjs → data/*-queue.json
  → robot             scripts/social-robot publishes, with the AI-content label
```

- Article: the project's text router writes the script (Codex first) from the
  published article body ONLY: three hooks first, the best supported one opens
  the video; a second, separate call checks the meaning of every claim.
- Job and border: deterministic scripts from the day's data (no model call).
- One video per content, built once, queued on Instagram AND TikTok in a single
  commit; `creativeVariant` is `explainer-v1`.
- Entry point: `scripts/post-social-explainer.mjs`, run by
  `.github/workflows/social-explainer-video.yml` and its recovery pass.

## Where to change what

| I want to change… | …I edit |
|---|---|
| Tone, hooks, rules of the article videos | `scripts/lib/social-explainer-article-prompt.md` (writer) and `social-explainer-meaning-prompt.md` (reviewer), `social-explainer-freshness-rules.md` (what is still current) |
| Texts of the border and job videos (hooks, intros, outros, role wording) | `social-explainer-script-border.mjs`, `social-explainer-script-job.mjs`, `social-explainer-speech.mjs`, `social-explainer-border-hours.mjs` |
| Scenes, themes, voice, expressiveness, durations, check thresholds | the kit: `scripts/social-video/**` and its single configuration `scripts/social-video/config/explainer.json` |
| Which videos go out, when, with which caption and ledger fields | `social-explainer-run.mjs`, `social-explainer-publish.mjs`, the workflow |
| The length of a video (spoken words, story seconds) | `scripts/lib/social-explainer-limits.json`, nothing else |
| The switches | Remote Config only: `SOCIAL_EXPLAINER_MODE` (`off`/`dry`/`live`), `SOCIAL_EXPLAINER_VOICE_PROVIDER`, `SOCIAL_STORY_MODE` (`off`/`dry`/`live`) |

Never put a threshold, a voice or a theme in a script of the pipeline: they
live in the kit's configuration. The kit's own code is not changed from a task
about a single video; read `scripts/social-video/README.md` first.

## The voice

The production voice is **Supertonic 3, voice M4, level «molto espressiva»**
(provider `supertonic`, local ONNX model, free, no Python). It is the kit's
`voice` block in `scripts/social-video/config/explainer.json`; Remote Config only
switches the provider (`SOCIAL_EXPLAINER_VOICE_PROVIDER=supertonic`), it never
holds the voice settings. What matters when you touch a script:

- The voice says a different text from the one on screen: numbers, dates,
  percentages, francs and acronyms are spoken in words («64 mila» → «sessantaquattro
  mila»), the subtitles keep the digits. The map is `lib/speech-it.mjs`; a name or
  acronym said wrong is fixed in its `DEFAULT_LEXICON`, never by rewording the script.
- No fallback voice: a missing or corrupt model, a missing Praat binary, or a failed
  transcription, stops the build (the recovery pass retries). `fixture` is a test signal
  and is refused. Praat 7.0.03 (GPL-3, external executable, never committed) is downloaded
  by the CI run into the cache with a SHA-256 check; locally the agents must not fetch from
  github.com: use `gh release download v7.0.03 --repo praat/praat.github.io --pattern <file>`
  and `PRAAT_BIN` (the error message spells it out).
- The pace is not fixed: the voice takes the slowest rhythm between 163 and 172 words/min (the sample the owner chose by ear is 170.8)
  that keeps the finished video under 58 s. A script that is too long for 172 fails the
  duration check instead of being rushed further: shorten the script, never the voice.
- The transcription check accepts, for each word, the shown form or the spoken one (even
  fused or split: «SSN» = «esse esse enne», «LAMal» = «la mal»); the 90% threshold is
  unchanged and a really mispronounced word, acronyms included, still lowers it.
- Spoken numbers have their own blocking check, separate from the 90%: every number in the
  script must be heard with the same value in any spelling (`64 mila` = `64.000`), or the
  video stops with the expected and heard value; the sentence is re-transcribed alone once
  before failing. `tools/check-numbers.mjs` re-runs it on a finished video.
- Transcription for every check is **Parakeet** (NVIDIA Parakeet TDT 0.6B v3 int8 via sherpa-onnx, CC-BY-4.0
  with attribution kept in the README; weights never committed or redistributed). Whisper small skips whole
  sentences, so it is only a second opinion, run when Parakeet alone is under 90% or misses a number: a word
  or number counts if at least one engine heard it near where the script says it. Parakeet starts only
  WITHOUT `--language`; the engine used is read from the answer and a mismatch stops the build. The engine
  and timings are in the QA (`qa.asr`). CI installs it with `hyperframes models install parakeet` and the
  cache key includes `lib/asr-manifest.json`.
- Abbreviations with a dot (`St.`, `Dr.`, `Sig.`, `art.`, `ca.`, `ecc.`, `n.`) never end a sentence in the
  voice or the captions; the voice says the spelled-out word («San Moritz»), the caption keeps «St. Moritz»
  (`lib/abbreviations.mjs`).
- The model weights are BigScience OpenRAIL-M: the machine-generated disclosure
  («Voce generata con IA», in the picture) is a licence obligation, not a style
  choice. Praat (GPL-3, where the direction uses it) is an external executable,
  downloaded into the cache and never committed or distributed.
- The workflow caches the model by the hash of its manifest and saves the cache
  after the build even when a video failed, but only if the model is complete.

## Trying a change

1. Locally, no publication: `SOCIAL_EXPLAINER_VOICE_PROVIDER=supertonic npx tsx scripts/post-social-explainer.mjs --only=job --dry-run`
   (without a real provider the run stops before building; for a look at the layout only, add
   `--allow-fixture-voice`: a synthetic signal, refused when `SOCIAL_EXPLAINER_LIVE=true`)
   (needs the sparse checkout of `scripts/social-video`, `npm ci --prefix scripts/social-video`
   — never without its install scripts, `onnxruntime-node` needs them — Chrome and ffmpeg) or
   the example scripts of the kit with `SOCIAL_EXPLAINER_VOICE_PROVIDER=supertonic node scripts/social-video/build-explainer.mjs
   --script=<file.json> --out=<dir>`. The article writer and the reviewer need the
   project's text router (Codex broker); without it use a throwaway local model
   only to look at the output, never to ship.
   The first run downloads the voice model (~400 MB, SHA-256 checked, into the git-ignored
   `scripts/social-video/.cache`); `SUPERTONIC_OFFLINE=1` forbids the network. To hear only the
   voice, without composing a video: `node scripts/social-video/tools/tts-supertonic.mjs --script <script.json> --out <dir>`.
2. Tests: `npx vitest run tests/social-explainer-*.test.ts` (scripts, facts,
   run, workflows, single path) and the contract tests that name the files you
   touched.
3. Proof run in CI: `gh workflow run social-explainer-video.yml --ref main -f only=job -f dry_run=true`
   (a manual run is a proof unless it asks for `dry_run=false` with the mode `live`): it builds the video and keeps it as an artifact, queues
   nothing. Watch it with an event subscription, never by polling. Open the
   artifact: `script.json`, `attempts.json`, `meaning.json`, the MP4 and the cover.
4. Going live is a Remote Config change (`SOCIAL_EXPLAINER_MODE=live`), not a
   deploy. In `live` the scheduled runs of the three slide workflows stand down;
   `off` is the way back.

## The blocking checks and what to do when one fails

A video that does not pass is NOT published and is NOT replaced by slides: the
recovery pass retries, then one deduplicated issue opens
(«Robot social: video explainer non generato»).

| Check | Fails when | What to do |
|---|---|---|
| Structure (`validateScriptStructure`) | scene count, words (110-145), sentence length, card field lengths, hook rules | fix the script or the prompt that produced it: cut what the card already shows; never raise the limit |
| Voice (before building, in `live` and in `dry`) | `SOCIAL_EXPLAINER_VOICE_PROVIDER` missing or `fixture`: the kit would produce a synthetic signal instead of speech | set the provider in Remote Config; never allow the fixture voice in a real run |
| Voice (before the upload and the queue) | the result has a fixture voice or provider, no PASSED re-transcription, or no proof of the expected `aiDisclosureInVideo` state | fix the cause in the kit or the provider; the video is not queued |
| Story duration (story switch not `off`) | the built video lasts more than 58 s | shorten the script (fewer words), never the pauses or the speed |
| Facts (`validateScriptFacts`) | a number, date, amount, article of law, acronym or name not in the source; screen and voice disagree (a «0» against «meno di un minuto») | fix the cause: the sentence, the source reading, the card. Never edit the source text, never add the number to an allow-list |
| Meaning (articles) | the reviewer says `non sostenuta` or `condizione mancante`, or its quotation is not in the source | the exact error goes back to the writer for two corrections; if it keeps failing the next article is tried. Fix the prompt if one kind of error repeats |
| Kit checks (`buildExplainer`) | duration, loudness, black frames, static card, transcription, chart proportions… | read `<id>-qa.json` in the artifact; fix the cause in the script or the kit |

Rule for all of them: correct the cause. Never lower a threshold, never turn a
blocking check into advisory, never publish slides instead. If a check is
wrong, fix the measure (see AGENTS.md, non-negotiable 1), in its own PR.

## Adding a new rubric

1. A script module `social-explainer-script-<name>.mjs` returning
   `{ script, factsSheet, allowedNumbers, ledgerItems, lines }`, deterministic
   when the data allows it; a number on a card must be spoken in the same scene.
2. Register it in `SCRIPT_BUILDERS` and in the weekly rhythm (`plannedKinds`) of
   `social-explainer-run.mjs`; add the queue `kind` and its TTL in
   `social-publish-queue.mjs` and the UTM campaign in the link helpers.
3. Tests in `tests/social-explainer-*.test.ts`: script, facts, rhythm, recovery.
4. Document it here and in `docs/social-ai-automation.md`.

## Traceability

Queue, ledger and the slot record (`data/social-explainer/<kind>-<day>.json`)
carry `creativeVariant`, `kitVersion`, `voiceId`, `voiceDirection`,
`hookMotif`, `hookType` and a short outcome of the checks (`qaOutcome`), read
from what `buildExplainer` returns (null when it says nothing). They exist to
compare videos once the native metrics are readable: do not invent a metric,
do not declare a winner on one post (see `social-content`, Measurement).

## Forbidden

- Numbers, dates, amounts or claims that are not in the source.
- The voice or the likeness of a real person; third-party brands, logos or
  music. The caption and picture state the use of synthetic speech when `SOCIAL_AI_LABEL_MODE` is `on` (the default), or whenever the rendered voice uses Supertonic. Under `off`, Cedar omits both disclosures. Activate `off` after verifying robot support.
- Paid voice services. Free options only (local models with a commercial
  licence, free tiers that allow commercial use); the only paid exception is
  OpenAI. No fal.ai, ElevenLabs, MiniMax, Together, Mistral keys.
- Inventing metrics, results, views or performance claims.
- A second path: no other script may import a speech synthesiser or compose a
  voiced video. `tests/social-explainer-single-path.test.ts` enforces it; the
  old slide / `answer-voice-v1` files are its closed list of three exceptions
  (none can be added); their removal is a dedicated PR, 30 days after the
  activation.
- Experiments assigned outside Firebase (Remote Config + Firebase Analytics).
  The TikTok slide arms and `answer-voice-v1` are suspended while the mode is
  `live`.
