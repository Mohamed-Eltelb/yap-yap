# Live transcription measurements

## Windows smoke test, 11 December 2026

Tested the development build in Electron 45.3.1 using synthetic speech. The English recording came through Chromium's test microphone. The mixed English and Arabic recording came through a Web Audio media stream. Timing starts at the stop action and includes recorder shutdown. The diagnostic runner sends the saved recording to the upload endpoint while waiting for the live result. It waits up to eight seconds for live results in the main comparison and fifteen seconds in the dedicated Gemini pause trace. The app itself waits four seconds before using the upload fallback.

| Scenario | Deepgram Nova-3 live / upload | ElevenLabs Scribe v3 Live / Scribe v3 upload | Gemini Transcribe Live 1 / Gemini 3.5 Flash-Lite upload |
| --- | ---: | ---: | ---: |
| 3.5 seconds of speech | 3,288 / 3,290 ms | 2,093 ms / upload request failed | 1,509 / 4,020 ms |
| 19 seconds of active speech with a 16-second pause | 3,756 / 17,161 ms | 3,509 / 20,042 ms | Live deadline exceeded / 27,301 ms |
| 19 seconds of active speech with a 16-second pause, Gemini-only retry | — | — | Live deadline exceeded at 8,009 ms / upload deadline exceeded at 30,010 ms |
| 32 seconds of English and Arabic | Live deadline exceeded / upload request failed | Live deadline exceeded / upload request failed | Live deadline exceeded / upload request failed |
| 123 seconds of continuous input | Live deadline exceeded / upload request failed | Live deadline exceeded / upload request failed | Live deadline exceeded / upload request failed |
| 7.5 seconds of active speech with a 16-second pause, Gemini-only diagnostic | — | — | 334 / 3,492 ms |

- The unpaused short Deepgram and Gemini results matched their upload text. The ElevenLabs live result preserved the complete first sentence and emitted a fragment from the sentence cut off at stop. The upload request failed.
- In the longer paused run, both Deepgram and ElevenLabs recognized the final phrase `silver lantern`. Deepgram repeated `Lantern` at the end. ElevenLabs emitted a partial word at the pause where its batch transcript emitted a different word.
- Gemini's shorter pause trace showed a final transcript and a `generationComplete` event for each turn. The upload transcript repeated a fragment at the pause. The first Gemini implementation waited only for `turnComplete` and missed the completion event the service sent.
- Both attempts with the longer Gemini pause case used the `generationComplete` fix. The retry also used the recorder's pause and resume callbacks and reached both request deadlines.
- A separate normal-app run used the dictation shortcut in a test profile and saved Deepgram's raw text to History after 2,047 ms. Auto-paste was off for that run.

The elapsed-time samples are smoke tests. OpenAI had no configured key. The ten-dictation matrix per model, stop-to-paste timing, and the Gemini Manual versus Hybrid VAD comparison remain open. The longer and bilingual requests returned transport failures or timed out on the test connection, so the runs do not establish accuracy or latency for those cases. Provider-wide medians and worst-case estimates require a larger successful sample.

## Gemini retest, 12 December 2026

A direct WebSocket probe authenticated with `x-goog-api-key` and accepted `NO_INTERRUPTION`. Only one of two back-to-back turns completed when the second activity started immediately after the first ended. The adapter now buffers the next turn's audio until the previous turn completes.

| Electron scenario | Gemini Transcribe Live 1 | Gemini 3.5 Flash-Lite upload |
| --- | ---: | ---: |
| 7.5 seconds of speech with a 50 ms pause | 433 ms | 2,731 ms |
| 19 seconds of speech with a 16-second pause | Live deadline exceeded at 8,016 ms | 5,788 ms |

The short run returned matching text from live and upload.

## Free-tier Gemini pause traces, 12 December 2026

These runs used the configured Gemini free-tier key and isolated Electron profiles launched from Codex on the same Windows machine. Antigravity processes were present, so this was not a controlled comparison of network conditions.

| 19 seconds of speech with a 16-second pause | Live result |
| --- | --- |
| Looping English fixture, live only | The first turn finalized in 1,187 ms. Gemini acknowledged the second activity end at an audio offset of 19.01 seconds. No final transcript or completion event arrived for the second turn within 45 seconds of stop. |
| Two distinct English passages, live only | Both turns finalized and both passages were transcribed. The full transcript returned in 460 ms from stop. |
| Same distinct passages, live and upload in parallel | Live returned the same full transcript in 375 ms. The upload request reached its 30-second diagnostic deadline. |

The trace places the failed run after the server acknowledged the final activity end. The successful run establishes that this pause duration can complete on the free tier. The tests do not establish a cause for the stalled run or measure a difference between account tiers.

## Published pricing

| Streaming model | USD per audio minute |
| --- | ---: |
| Deepgram Nova-3, pay as you go | $0.0048 monolingual / $0.0058 multilingual |
| ElevenLabs Scribe v3 Live | About $0.0037 at $0.22/hour, with add-ons charged separately |
| OpenAI `gpt-transcribe` | $0.0045 |
| OpenAI `gpt-live-transcribe` | $0.017 |
| Gemini Transcribe Live 1 | Free tier available / about $0.0064 paid |

Prices checked on 11 December 2026. [Deepgram pricing](https://deepgram.com/pricing) · [ElevenLabs API pricing](https://elevenlabs.io/pricing/api) · [GPT-Transcribe](https://developers.openai.com/api/docs/models/gpt-transcribe) · [GPT-Live-Transcribe](https://developers.openai.com/api/docs/models/gpt-live-transcribe) · [Gemini pricing](https://aistudio.google.com/docs/pricing#gemini-transcribe-live-1)

The ElevenLabs Realtime endpoint lists a 20% premium for keyterm prompting. [ElevenLabs Realtime endpoint](https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime)

Keep the four registrations and the opt-in default pending the full measurement matrix. Keep Deepgram and ElevenLabs on the strength of the successful short and paused runs. Keep Gemini with the completion fix and repeat the longer pause cases. Verify both OpenAI models on an authenticated account before drawing provider-specific conclusions.
