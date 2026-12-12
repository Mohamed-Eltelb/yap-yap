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

## Configured provider checks, 12 December 2026

The isolated Electron harness used synthetic speech and the configured credentials for Deepgram, ElevenLabs, Gemini, Groq, and OpenRouter. The diagnostic deadline for live requests was 8 seconds for the short clip and 12 seconds for the bilingual and continuous clips. The app's normal live wait is four seconds.

| Provider and model | 5.5 seconds of English, live / upload | 32.75 seconds of English and Arabic, live retry |
| --- | ---: | --- |
| Deepgram Nova-3 | 3,026 / 14,391 ms | 3,192 ms. Both languages present, with some Arabic recognition errors. |
| ElevenLabs Scribe v3 Live / Scribe v3 | 5,377 / 10,784 ms | 3,112 ms. Both languages matched the fixture. |
| Gemini Transcribe Live 1 / Gemini 3.5 Flash-Lite | 7,404 / 15,352 ms | 10,570 ms. Both languages matched the fixture. |
| Groq Whisper Large V3 | Upload at 12,358 ms | — |
| Custom OpenRouter Whisper Large V3 Turbo | Upload rejected because the account needed at least $0.50 for audio | — |

The three streaming providers produced matching live and upload transcripts on the short clip. The first bilingual run returned WebSocket 1006 before any stream opened. The retries in the table were successful. The configured Deepgram `conversationalai` model also returned a short upload transcript, with its live attempt reaching the diagnostic deadline.

A separate test used the desktop dictation shortcut with ElevenLabs and live transcription enabled. The app used the batch fallback and saved the complete raw transcript to History in 13,565 ms.

The initial 137-second English run closed before stop with code 1011 on Deepgram. ElevenLabs and Gemini reached the 12-second live deadline. A batch-only check with the same source returned HTTP 408 `SLOW_UPLOAD` on Deepgram, a transport error on ElevenLabs, and 30-second diagnostic timeouts on Gemini and Groq.

A live-only retry traced the provider events. Deepgram closed with `NET-0001`, reporting that it had stopped receiving frames despite the recorder continuing to produce them. ElevenLabs emitted one committed transcript and closed before stop with code 1000. Gemini finalized the first two 60-second turns after approximately 8.3 and 18 seconds, then acknowledged the start of the final turn. No final transcript arrived for that turn before the live deadline.

After the user paused an active download, an isolated ElevenLabs Scribe v3 Live run replayed the same 137-second English fixture over a single WebSocket. All six manual commits returned transcripts, including the closing sentence. Stop-to-final-text was 254 ms, within the app's four-second live deadline. The run used a single live stream with no parallel batch request. Both the download activity and the number of simultaneous provider requests changed between runs, so the trace does not isolate the effect of either change.

The OpenAI Realtime request for both `gpt-transcribe` and `gpt-live-transcribe` and the Claude Messages request were checked against the API documentation and covered by tests with simulated responses. No OpenAI or Claude key was available for an authenticated request. Claude is a text-processing provider in the app. [OpenAI Realtime transcription](https://developers.openai.com/api/docs/guides/realtime-transcription) · [Claude Messages API](https://platform.claude.com/docs/en/api/messages/create)

## Slow and congested connection checks, 12 December 2026

An automated loopback relay limits the upload rate across connections and delays responses by 200 ms. It drives the Deepgram live adapter, the desktop WebSocket manager, and the normal transcription fallback against a simulated provider. The relay sends only to localhost. These tests exercise transport and fallback behavior with synthetic bytes.

| Condition | Observed result |
| --- | --- |
| 128 kbps upload cap | Live completed within the four-second deadline. The server received all audio frames in sequence and no batch upload started. |
| 32 kbps shared by live audio and a background upload | The client reached the live deadline, uploaded the complete original recording once, and returned the batch transcript. |
| WebSocket dropped and the batch endpoint returned HTTP 503 | The client tried one complete upload and surfaced the provider error. |
| WebSocket dropped and the batch endpoint stopped responding | Cancel closed the pending upload and returned without a transcript. The regression test reproduced the open upload before the fix. |

In a separate Electron check, the actual preload and main process held a raw Deepgram upload and a multipart ElevenLabs upload open against a local server. Cancel closed the corresponding HTTP connection in 5 ms and 3 ms respectively. The ElevenLabs request stayed open until it was cancelled separately.

The four-second deadline applies to the live path. A stalled batch request can still wait for the server or transport to error, and Cancel now aborts it. WebSocket frames already accepted by the transport can continue draining through the closing handshake. [WebSocket close behavior](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket/close)

## Manual dictation check, 12 December 2026

The user reported that several dictations worked in normal use and felt a little faster than before. Stop-to-paste latency still needs a timed run.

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
