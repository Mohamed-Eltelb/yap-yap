import { expect, it } from 'vitest';
import { createPcmResampler, pcm16ToBase64 } from '../../services/live/pcm';

it('resamples 48000 to 16000', () => {
  const resampler = createPcmResampler(48000, 16000);
  const input = new Float32Array(480);
  for (let i = 0; i < input.length; i++) {
    input[i] = Math.sin((i / 480) * Math.PI * 2) * 0.5;
  }
  const out = resampler.push(input);
  expect(out).toBeInstanceOf(Int16Array);
  expect(out.length).toBe(160);
});

it('clamps and scales Float32 to Int16', () => {
  const resampler = createPcmResampler(16000, 16000);
  const out = resampler.push(Float32Array.of(1.0, -1.0, 0, 1.5, -1.5));
  expect(out).toEqual(Int16Array.of(32767, -32768, 0, 32767, -32768));
});

it('resamples 44100 to 16000 across chunks without sample drift', () => {
  const resampler = createPcmResampler(44100, 16000);
  let total = 0;
  for (let chunk = 0; chunk < 10; chunk++) {
    const input = new Float32Array(4410);
    for (let i = 0; i < input.length; i++) {
      input[i] = Math.sin(((chunk * 4410 + i) / 44100) * 440 * Math.PI * 2) * 0.25;
    }
    total += resampler.push(input).length;
  }
  expect(Math.abs(total - 16000)).toBeLessThanOrEqual(1);
});

it('pcm16ToBase64 encodes little-endian bytes', () => {
  expect(pcm16ToBase64(Int16Array.of(1, -1))).toBe('AQD//w==');
});
