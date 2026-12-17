# Social publishing policy

Owner decision, 2026-11-11.

## Spoken explainer videos (owner decision, 2026-12-17)

- On Instagram and TikTok the spoken explainer videos replace the carousels, the slide Reels and the spoken «risposta a voce», at the same rhythm as before (Monday border + article; other days article + job; two posts a day per platform). The single post is not approved by hand: the blocking checks (script structure, facts, meaning of every claim, kit checks) are the approval.
- The voice is the male Supertonic voice. Only free options are allowed (local models with a commercial licence, or free tiers that allow commercial use); the single paid exception is OpenAI. No fal.ai, ElevenLabs, MiniMax, Together or other per-use voice services.
- The video is labelled as AI-generated on each platform and the caption says «Voce sintetica».
- Switch: Remote Config `SOCIAL_EXPLAINER_MODE` (`off` | `dry` | `live`). In `live` the scheduled slide workflows stand down; `off` brings them back. The old path stays as a fast rollback for 30 days from activation, then a dedicated PR removes it.
- Every video goes out as a post AND as a story (owner decision, 2026-12-17). A story takes 60 seconds at most, so every script has at most 145 spoken words (about 52 s at the voice's pace, under 58 s with the pauses): the limit lives in ONE file, `scripts/lib/social-explainer-limits.json`, and a longer script is rejected by the validator. Where the story goes: **Instagram only, through Meta Business Suite** (`business.facebook.com/latest/story_composer/`, the Instagram account `frontaliereticino`); **TikTok has no story** on the web in any browser route, so TikTok gets the post only (no emulator, no workaround). Owner decision of 2026-12-17: the Business Suite path was chosen after a read-only survey of the profile the same day (instagram.com desktop has no story entry; its mobile layout takes only still images and ignores an MP4; no share sheet offers «add to your story»). It is switched on only by `SOCIAL_STORY_MODE` (`off` | `dry` | `live`, default `off`; no other flag): `dry` rehearses the composer up to «Share» and discards it, `live` presses «Share» once. Safeguards: (1) the story composer has no AI-label control, so the AI disclosure is written in the video itself and the queue entry must carry `aiDisclosureInVideo: true` (filled from the kit's trace); a `live` story of a video that does not declare it is refused before the browser opens (`ai-disclosure-missing`); (2) «Share to» starts with the Facebook Page and Instagram both ticked: the robot unticks the Page, reads the state back, and does not press unless only `frontaliereticino` is selected (it never posts a Facebook story); (3) a story is confirmed only by a visible proof (a toast, or a new story in `latest/posts/active_stories`); a press without proof is `unconfirmed` for the story channel only, never pressed twice, and never stops the posts; (4) the story is its own journal channel (`instagram-story`) and its own ledger (`data/instagram-story-posted.json`), capped at 2 a day by the robot inside the shared Instagram story cap of 6 (Firestore reservation, cap group `story`); (5) a story failure never changes the outcome of the post; a story that did not come out is retried in the next windows for 24 hours, then it expires. Limits of what was observed: the composer, the discard dialog and the empty list of active stories were seen on the real page (a dry run of 2026-12-17 never pressed «Share»); only the English interface; the confirmation after «Share» (toast, new row in `active_stories`) has not been observed, so the first `live` story may end `unconfirmed` until the proof is checked by hand once (see `scripts/social-robot/README.md`).
- A video that does not pass its checks is not published and is not replaced by slides: the recovery pass retries, then one issue opens.
- The only procedure to create, change, try or diagnose these videos is `.agents/skills/social-explainer/SKILL.md`.

## Selected publishers

- Instagram posts and Reels use the existing authenticated browser publisher and its web UI.
- TikTok uses the existing browser uploader in TikTok Studio.
- LinkedIn uses the existing member publisher with `w_member_social` on the personal profile Valerie Linc. Do not switch this route to the Company Page publisher.

## Authorization and delivery safeguards

- Instagram and TikTok browser publishing each require their own owner flag: `SOCIAL_ROBOT_INSTAGRAM_BROWSER_PUBLISHING_OWNER_APPROVED=true` or `SOCIAL_ROBOT_TIKTOK_BROWSER_PUBLISHING_OWNER_APPROVED=true`. Both also require `SOCIAL_ROBOT_PUBLISHING_MODE=live`.
- These settings authorize the selected browser publishers only. They do not approve Meta or TikTok publishing APIs, Instagram Community or Insights automation, or change the separate `SOCIAL_ROBOT_MODE`.
- The robot must verify that the authenticated browser profile matches the configured target account before publishing. Keep the per-channel posted ledger and daily cap enabled.
- A publish click without a visible confirmation is an uncertain result: hold the channel, check the profile and reconcile the journal before any retry. Do not claim a post succeeded without confirmation.
- LinkedIn publishes only through the member workflow and configured member URN. A rejected or expired access token requires fresh OAuth authorization; do not mark an unsuccessful request as published or bypass the member route.

The Instagram and TikTok workflows create browser queue items; the local social robot is their transport. LinkedIn posts through its existing API workflow. The concrete configuration and environment mapping live in `scripts/set-instagram-tiktok-rc.mjs` and `scripts/load-rc-env.mjs`.
