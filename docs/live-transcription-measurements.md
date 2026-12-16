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

The elapsed-time samples in this section are smoke tests. OpenAI had no configured key. The longer and bilingual requests returned transport failures or timed out in this initial pass. Later retests and instrumented Windows paste timings are below. Provider-wide medians and worst-case estimates require a larger successful sample.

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

The four-second deadline applies to the live path. A stalled batch request can still wait for the server or transport to error, and Cancel aborts it. On desktop, cancel and fallback terminate the live WebSocket without waiting for a closing handshake. A loopback regression test verified termination while audio was queued behind a stalled connection. The browser WebSocket API uses a graceful close, which can drain queued frames. [Browser WebSocket close behavior](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket/close)

On 14 December 2026, an isolated Electron run paused the ElevenLabs recorder for 20 seconds, then resumed it. Both synthetic check phrases appeared in the live result, which arrived 264 ms after stop was requested. A separate short Gemini replay with the configured free-tier key returned the expected phrase 271 ms after stop was requested. Both runs used live transcription only.

## Manual dictation check, 12 December 2026

The user reported that several dictations worked in normal use and felt a little faster than before. These first dictations were untimed.

The second-most-recent dictation at the time of verification had a recorded duration of 121.384 seconds. History contained the 152-word ElevenLabs transcript and the saved audio file. The history entry records the configured speech model and has no field identifying whether streaming or the full-file upload supplied the transcript.

### Manual stop-to-paste comparison, 14 December 2026

The user estimated that text appeared almost immediately with streaming enabled on the first ElevenLabs run and about seven seconds after stop with streaming disabled on the second. History contained both recordings (33.6 and 30.3 seconds). The user confirmed that they used different opening sentences and the same closing phrase. Both saved transcripts matched the words reported for their respective runs. These are approximate timings from one pair of runs. History has no per-run streaming or paste timestamp.

### Instrumented Windows paste comparison, 14 December 2026

The development build used a Chromium test microphone with a roughly three-second English fixture, the configured ElevenLabs provider, cleanup disabled, and native auto-paste. A separate temporary Electron editor timestamped the first actual input event. The harness explicitly guarded the native shortcut to that test window. An automatic foreground attempt could not focus the editor reliably, so timing used the runs where the editor successfully held focus. The closing phrase appeared exactly once in each run. Both results differed from the full synthetic sentence.

| Route used | Stop to raw text | Stop hotkey to editor input |
| --- | ---: | ---: |
| ElevenLabs Scribe v3 Live | 2,285 ms | 2,932 ms |
| ElevenLabs Scribe v3 upload | 1,942 ms | 2,088 ms |

The uploads and live sessions ran in separate dictations. The app's own paste completion logs were 2,941 ms and 2,100 ms respectively. These two samples include OS delivery and show that the latency advantage can vary per run. The manual timings above used a different, longer recording.

## Isolated long recording retests, 12 December 2026

The development build captured the 137-second English fixture through Chromium's test microphone. Each provider ran on its own with no parallel full-file upload. The diagnostic allowed up to 12 seconds after stop. The app's normal live deadline is four seconds.

Deepgram Nova-3 returned the closing sentence and a 362-word live transcript 264 ms after stop. The same clip previously passed on ElevenLabs Scribe v3 Live in 254 ms after stop. These runs each cover one recording and measure time to final text, separately from cleanup and paste.

Gemini Transcribe Live 1 closed with code `1011` before finish on the isolated 137-second retry. The diagnostic received no final result for the recording, and it did not run a batch request. The provider closure would send the normal app flow to the full-file fallback.

### Gemini isolated retest, 14 December 2026

The development build streamed a new synthetic English passage through the normal Electron recording and Gemini adapter. A single live connection used the configured free-tier key with no paired full-file upload. All three turns completed and the live result included the opening, middle, and final check phrases. The 129.2-second recording returned a 300-word transcript 220 ms after stop, including 92 ms to stop the recorder. The server completed the first two turns at the 60- and 120-second audio offsets, and the final turn after stop. This verifies a complete live result beyond two minutes. It does not explain the earlier `1011` closure.

## Gemini Manual and Hybrid endpointing, 12 December 2026

A direct WebSocket diagnostic used the configured free-tier key, 100 ms PCM frames paced in real time, and VERBATIM mode. It sent `activityEnd` for Manual or `audioStreamEnd` for Hybrid after the last audio frame. The 16-second pause was part of the audio, so this comparison did not use the app's Pause button or its turn-rotation logic. Each case used a fresh connection. [Google's Manual and Hybrid VAD documentation](https://ai.google.dev/gemini-api/docs/live-api/live-transcribe)

| Synthetic audio | Manual final text relative to stop | Hybrid final text relative to stop |
| --- | ---: | ---: |
| Continuous English, 26 seconds | 519 ms | 141 ms |
| English with 16 seconds of silence, 35.5 seconds total | 394 ms on retry. Initial request closed with `1011` and a high-demand message | 1,807 ms before stop |
| English and Arabic, 33.52 seconds | 492 ms | 84 ms |

The successful Manual and Hybrid samples returned the same word counts and closing phrases on all three fixtures. Hybrid completed several turns while audio was still streaming. In the paused Hybrid run, it had already delivered the closing phrase and sent no additional completion after `audioStreamEnd` during the observation window. Integrating Hybrid would require collecting completed turns before stop and accounting for a stop that produces no new completion. These protocol-level samples do not measure paste latency or establish which mode is more reliable over longer recordings.

### Bilingual finalization failure, 14 December 2026

On a new 28-second English and Egyptian Arabic fixture, the app's Gemini live path returned only the Arabic half in 439 ms. The batch path returned both languages. The app's WebSocket trace contained one final transcript event carrying the Arabic. A direct-WebSocket replay of the same audio reproduced this with explicit `en-US` and `ar-EG` language hints and with automatic language detection. In both cases the interim output contained both languages and the server sent only Arabic as final. Hybrid with the same explicit hints returned both languages in three final events and completed its last turn 276 ms after stop. This identifies a provider endpointing difference on this fixture. Interim text is speculative and the app uses finalized results. [Google's transcript event contract](https://ai.google.dev/gemini-api/docs/live-api/live-transcribe)

Gemini now starts a live session only when one supported spoken language is selected. Auto-detect and multiple selected languages send the full recording to the existing batch path after stop. This avoids the reproduced Manual endpointing failure for those settings. The matrix below records the behavior before this routing change.

Replaying the bilingual fixture through Electron after the change used batch in both language settings and returned both languages, in 8,176 ms with English and Arabic selected and 8,866 ms with Auto-detect. Neither run opened a live connection. The English-only control still returned its check phrase over the live connection, 183 ms after stop.

## Upload budget and desktop app comparison, 12 December 2026

The installed Typeless 2.13.0 bundle contains an Opus worker and a chunk-session encoding worker. Wispr Flow 1.6.1710 contains an incremental Opus worker, gRPC dependencies, and a streaming transcription method. This inspection covers packaged client code. Both apps document cloud transcription, and Wispr Flow also documents desktop recovery of the remaining audio when a long live connection drops near the end. [Typeless Data Controls](https://www.typeless.com/data-controls) · [Wispr Flow security and privacy](https://docs.wisprflow.ai/articles/3467817258-security-and-compliance-faq) · [Wispr Flow connection recovery](https://docs.wisprflow.ai/articles/3155947051-troubleshooting-guide-for-no-model-available-error)

On the same 33.56-second English and Arabic fixture, two concurrent Chromium WebM/Opus recorders produced 497,377 bytes (118.6 kbps) at Chromium's default and 92,074 bytes (21.9 kbps) with a 24 kbps target. With a modeled 32 kbps upload budget, the last bytes would drain about 91 seconds after stop for the default and 61 ms after stop for the 24 kbps target. The model replays recorder callback times and includes WebSocket frame headers. It excludes TCP, TLS, retransmissions, and server processing.

One sequential Deepgram Nova-3 upload per encoding took 10,910 ms at the default and 1,622 ms at the lower target. Both returned English and Arabic, with different recognition errors. Each misrecognized one of the two occurrences of “silver lantern,” and the lower-bitrate result preserved the Arabic closing phrase more closely. These two requests establish format compatibility on this fixture. A larger and more varied sample is needed to evaluate accuracy, and a controlled link is needed to attribute the elapsed-time difference to encoding size.

A lower Opus target is compatible with Deepgram's container input and worth evaluating for the compressed fallback. The direct Gemini, ElevenLabs, and OpenAI streams use provider-specific input formats and cannot be switched to Opus through a shared setting. [Deepgram encoding](https://developers.deepgram.com/docs/encoding/) · [Gemini Live transcription](https://ai.google.dev/gemini-api/docs/live-api/live-transcribe) · [ElevenLabs realtime audio formats](https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime) · [OpenAI Realtime session formats](https://developers.openai.com/api/reference/resources/realtime/subresources/sessions/methods/create)

## Dictation timing matrix, 14 December 2026

The development build captured synthetic speech in real time through Chromium's test microphone and ran the app's actual live adapters and batch providers. The set contains three short clips (2.6–3.4 seconds), four medium clips (20.8–28.4 seconds, including English and Egyptian Arabic), two continuous English clips over two minutes, and one 27.5-second clip with 16 seconds of silence. The pause was part of the fixture. Each comparison started one upload of the same recorded Blob while the live path finalized. Provider sessions ran sequentially. Timings start at the stop action and include recorder shutdown. The diagnostic allowed 12 seconds after shutdown for live and 30 seconds for the batch request. To estimate what the app would accept live, the four-second window is measured from recorder shutdown as in the app.

| Live model | Live results within app window | Live median / slowest result | Upload results received | Upload median / slowest result |
| --- | ---: | ---: | ---: | ---: |
| ElevenLabs Scribe v3 Live | 9/10 | 331 / 6,899 ms | 9/10 | 5,681 / 25,859 ms |
| Deepgram Nova-3 | 8/10 | 312 / 7,708 ms | 9/10 | 4,393 / 29,835 ms |
| Gemini Transcribe Live 1 | 9/10 | 479 / 5,928 ms | 8/10 | 6,740 / 13,070 ms |

Medians and slowest results use responses received by the diagnostic deadlines. Deepgram returned nine live results, and ElevenLabs and Gemini returned ten each. The four upload timeouts were on the long clips. The four-second columns measure whether the live result arrived in time to use. They include Gemini's timely but incomplete bilingual result.

| Model | 129-second live / upload | 127-second live / upload |
| --- | ---: | ---: |
| ElevenLabs | 1,901 / 25,859 ms | 6,899 ms / upload deadline |
| Deepgram | 7,708 ms / upload deadline | Connection closed with `1006` before opening / 29,835 ms |
| Gemini | 270 ms / upload deadline | 5,928 ms / upload deadline |

Every long transcript returned by either path included all three check phrases. The normal app would fall back on the three late live results and the Deepgram connection failure. During the matrix, uploads ran in parallel with live finalization and used a diagnostic deadline. In normal use the upload starts after the live attempt fails.

On the paired results, matching text after case and punctuation normalization occurred in 5 of 9 ElevenLabs pairs, 6 of 8 Deepgram pairs, and 3 of 8 Gemini pairs. The pairs differed by 11, 6, and 48 word edits respectively. The incomplete Gemini bilingual result accounts for 39 of its 48 edits. ElevenLabs and Deepgram included both languages, with recognition differences in the Arabic ending. The word edits compare the live text with the upload text, independent of the spoken reference.

No OpenAI key was configured, so the two OpenAI models remain covered by the documented request contract and simulated tests. The separate Windows paste comparison instrumented one ElevenLabs live run and one upload run.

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

Keep the four registrations and the opt-in default. Deepgram, ElevenLabs, and Gemini have successful short, paused, and isolated long live runs. The measured outages and late results support retaining full-file fallback. Gemini uses batch for Auto-detect and multiple selected languages while Hybrid's end-of-stream behavior is evaluated. Both OpenAI models still need authenticated runs. The reduced Opus bitrate merits a wider accuracy comparison.
