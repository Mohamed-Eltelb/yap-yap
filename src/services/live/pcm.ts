export interface PcmResampler {
  push(input: Float32Array): Int16Array;
  reset(): void;
}

function floatToInt16(sample: number): number {
  const clamped = Math.max(-1, Math.min(1, sample));
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
}

/**
 * Stateful linear-interpolating resampler that converts mono Float32 PCM chunks
 * from `fromRate` to `toRate` Int16 samples without losing fractional phase at chunk boundaries.
 */
export function createPcmResampler(fromRate: number, toRate: number): PcmResampler {
  if (!Number.isFinite(fromRate) || !Number.isFinite(toRate) || fromRate <= 0 || toRate <= 0) {
    throw new RangeError(`Invalid sample rates: fromRate=${fromRate}, toRate=${toRate}`);
  }
  const step = fromRate / toRate;
  let pos = 0;
  let prevSample = 0;

  return {
    push(input: Float32Array): Int16Array {
      if (input.length === 0) return new Int16Array(0);
      if (fromRate === toRate) {
        const out = new Int16Array(input.length);
        for (let i = 0; i < input.length; i++) {
          out[i] = floatToInt16(input[i]);
        }
        prevSample = input[input.length - 1];
        return out;
      }

      const maxOut = Math.max(0, Math.ceil((input.length - pos) / step) + 1);
      const out = new Int16Array(maxOut);
      let count = 0;

      while (pos < input.length - 1) {
        let sample: number;
        if (pos < 0) {
          sample = prevSample + (input[0] - prevSample) * (pos + 1);
        } else {
          const i = Math.floor(pos);
          const frac = pos - i;
          sample = input[i] + (input[i + 1] - input[i]) * frac;
        }
        out[count++] = floatToInt16(sample);
        pos += step;
      }

      prevSample = input[input.length - 1];
      pos -= input.length;
      return out.slice(0, count);
    },
    reset() {
      pos = 0;
      prevSample = 0;
    },
  };
}

/** Encodes Int16 PCM samples as a little-endian base64 string. */
export function pcm16ToBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = '';
  const sliceSize = 0x8000;
  for (let i = 0; i < bytes.length; i += sliceSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + sliceSize));
  }
  return btoa(binary);
}
