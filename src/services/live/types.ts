import type { ProviderId } from '../../types/app';

export type LiveInput = { kind: 'container' } | { kind: 'pcm16'; sampleRate: number };

/** Streaming speech-to-text session feeding audio chunks during recording. */
export interface LiveTranscription {
  readonly providerId: ProviderId;
  readonly input: LiveInput;
  push(audio: Blob | Int16Array): void; // ignored after finish/abort
  pause(): void;
  resume(): void;
  finish(): Promise<string>; // resolves trimmed final transcript
  /** Audio the provider has not finalized yet, in milliseconds. Read before finish(). */
  pendingAudioMs?(): number;
  /** What it has understood until now, while the user is still speaking. Not every provider says so. */
  soFar?(): string;
  abort(): void; // idempotent, closes the socket
}
