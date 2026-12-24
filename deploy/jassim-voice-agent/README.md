# Jassim Live voice service

A live call with Jassim: the caller talks, Jassim answers aloud, and the caller can interrupt.
It is a separate Railway service and is **not** deployed with the app.

    browser ⇄ LiveKit ⇄ this service (Deepgram hears, ElevenLabs speaks)
    browser → Jassim's normal chat (same brain, cards, confirmations and plan limits)

What the caller says goes back to their own open chat, which sends it as an ordinary message. This
service therefore has no database, no Jassim account access and no model of its own. Calls are not
recorded, and what people say is not written to the logs.

## Turning it on (owner)

1. LiveKit: create a project on LiveKit Cloud, or use your own LiveKit server. Copy its URL (`wss://…`),
   API key and API secret.
2. ElevenLabs: choose an Arabic voice and copy its voice ID.
3. Railway: use the `jassimai-voice-agent` service (acceptance only) with this repository as its source.
   - Root directory: `/deploy/jassim-voice-agent` (Railway finds the Dockerfile there)
   - One replica, no public domain, no volume. Health check path `/` with `PORT=8081`.
   - Turn off "serverless" sleeping: a sleeping service cannot answer a call.
4. Variables of **this service**: `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`,
   `DEEPGRAM_API_KEY`, `ELEVEN_API_KEY` (optional: `DINAR_ELEVEN_MODEL`).
   The voice comes from the app with each call, so it is set in one place only.
   ElevenLabs may keep the text it reads, so calls start only for accounts that agreed to voice
   processing (`/api/ai/voice-consent`). `DINAR_ELEVEN_ZERO_RETENTION=true`, here and on the app, asks
   ElevenLabs to keep nothing: set it only after they grant it (Enterprise), or they refuse every request.
   After changing a variable in Railway, press **Deploy**: a value that is only staged never reaches
   the service. The log tells «not set» from «set but empty».
5. Variables of the **app service**: the same three `LIVEKIT_*` values, then `DINAR_JASSIM_LIVE=true`.
   `BDINAR_BLOCK_MODEL_CALLS=1` keeps calls off.

Removing `DINAR_JASSIM_LIVE` turns calls off at once; the button disappears.

## Cost

- Railway: about 560 MB of memory while waiting (measured locally, most of it the Arabic end-of-sentence
  model); a call starts its own process, so allow 1.5 GB. No call is taken above 70% CPU.
- Per call: Deepgram by the minute heard, ElevenLabs by the character spoken, LiveKit Cloud by the
  participant minute (a call has two participants). Check the current prices and free amounts.

## Taking turns

- A local model tells a finished sentence from a pause. On LiveKit Cloud a second model tells «ممم» from
  a real interruption. The free plan stops at its monthly allowance without charge and the voice detector
  takes over; a paid plan bills past it, so set `DINAR_LIVE_SMART_INTERRUPTION=false` there to avoid that.
- Speaking over Jassim silences the voice only. The request under way finishes, and a correction such as
  «خليها 250» follows it. «وقف» or the stop button also stops the request.
- A provider that refuses a request is logged with `refused_for` (key, permission, credit, plan, voice…), and the
  caller reads that Jassim's voice is off.
- Each call writes one `call summary` line to the log: units used and p50/p95 times, never words.

## Limits (app service, all optional)

| Variable | Default | Meaning |
|---|---|---|
| `DINAR_LIVE_CALL_MINUTES` | 5 | longest call |
| `DINAR_LIVE_DAILY_MINUTES` | 30 | minutes a day for the whole site |
| `DINAR_LIVE_ACCOUNT_DAILY_CALLS` | 3 | calls a day for one account (counted in memory; a restart resets it) |

`DINAR_VOICE_SAVINGS=true` (off by default) counts per account in the database instead of
`DINAR_LIVE_ACCOUNT_DAILY_CALLS`: call minutes for the day and month by plan, voice messages, paid
read-aloud and web searches. `DINAR_MEDIA_QUOTAS` (JSON) changes any quota; the owner approved the
defaults in `artifacts/api-server/src/lib/media-usage.ts` on 2026-12-24. A call is then no longer than the minutes
left, is charged by its real seconds (15 at least), speaks about two sentences an answer, asks after
20 seconds of silence and ends 10 later. `GET /api/admin/media-usage` shows this month's use and
estimated cost. `DINAR_LEAN_TOOLS=on` sends the model only the tools a message could need.

`DINAR_FAST_CALLS=true` (app, off by default) makes the answers quicker: the model's reply streams, so its
first sentence is spoken while the rest is written; a request silent for 8 seconds is asked once more
and a call's turn ends at 18; instructions and tools a call cannot use are not sent; and a sentence that
adds to an unanswered one is asked together with it. `firstTokenMs` in the app's «JassimAI model call» log
is the time to the first words.

A call takes its full length from the day's minutes before it starts and returns what it did not use.
It also uses one of the account's voice messages, and each sentence counts as a normal chat message.
Speech is bounded too: at most 8 characters for each second of the call (2,400 for five minutes).

## Gemini Live (optional, off)

With `DINAR_GEMINI_LIVE_ENABLED=true` and `GOOGLE_API_KEY`, Gemini Live hears and speaks, so ordinary talk is
answered at once. Anything about the market, prices, orders, the account or an action still goes to the caller's
chat, in the caller's own words; Gemini cannot write or confirm a request. If it is unreachable, silent for six
seconds at the start, or lost in mid-call, the usual path takes the call over by itself.

| Variable | Value |
|---|---|
| `DINAR_GEMINI_LIVE_ENABLED` | `true` to use it; anything else keeps the usual path |
| `GOOGLE_API_KEY` | a Google AI Studio key, entered by the owner in Railway |
| `DINAR_GEMINI_LIVE_MODEL` | `gemini-3.8-live` (the default and the only one accepted) |
| `DINAR_GEMINI_LIVE_PROVIDER` | `google` or unset |
| `DINAR_GEMINI_LIVE_VOICE` | a Gemini voice, `Charon` by default |

- It speaks in a Gemini voice. The model answers in sound only, so ElevenLabs voices are not used with it.
- Ordinary talk stays in the call and is not written to the chat.
- Use it only with test calls until the privacy policy and the voice consent name Google, and the key belongs to a
  project with billing: Google may use what is sent on its free tier to improve its products.
- The call summary in the log counts tokens (`input_audio_tokens`, `output_audio_tokens`…), never words.

## Checks

    pip install --require-hashes -r requirements.txt
    python -m unittest test_agent

To update packages, edit `requirements.in` and run
`uv pip compile requirements.in --python-version 3.13 --python-platform linux --generate-hashes -o requirements.txt`.

## How an answer is spoken

- The first sentence is spoken while the rest is written (`jassim.first`), only when it states no number, price, find or
  finished act. The rest is spoken after the server has checked the answer; if the checked answer differs, it is spoken whole.
- After 1.2 seconds without words Jassim says a short waiting phrase, and another after 7 more seconds. Each is flushed:
  without `FlushSentinel` the voice library holds a single sentence until the next one arrives.

## Voices (`DINAR_VOICE_PROFILES` in the app)

The app sends the call's voices, by name, when the call starts, and names one with each answer. The list is
in `artifacts/api-server/src/lib/voices.ts`. Every sentence opens its own ElevenLabs stream, so
`TTS.update_options(voice_id=…)` changes the voice from the next sentence, in the same call; a sentence being
spoken ends in the voice it began with. A voice that ElevenLabs refuses gives way to the main one for the rest
of the call. Publish this service before turning the flag on: an older one keeps a single voice.
