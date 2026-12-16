/**
 * AudioWorkletProcessor source bundled as a string so it can be loaded via Blob URL
 * even when the packaged app runs from file://.
 *
 * Accumulates mono input into ~100 ms Float32 frames before posting to the main thread.
 */
export const pcmTapWorkletSource = `
class YapYapPcmTapProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._targetSamples = Math.max(128, Math.round(sampleRate * 0.1));
    this._buffer = new Float32Array(this._targetSamples);
    this._offset = 0;
    this._paused = false;
    this.port.onmessage = (event) => {
      if (event.data === 'pause') {
        this._paused = true;
        this._flush(false);
        this.port.postMessage({ paused: true });
      } else if (event.data === 'resume') {
        this._paused = false;
        this.port.postMessage({ paused: false });
      } else if (event.data === 'flush') {
        this._paused = true;
        this._flush(true);
      }
    };
  }

  _flush(final) {
    const samples = this._buffer.slice(0, this._offset);
    this._offset = 0;
    this.port.postMessage({ samples, final }, [samples.buffer]);
  }

  process(inputs) {
    if (this._paused) return true;
    const channel = inputs[0] && inputs[0][0];
    if (channel && channel.length > 0) {
      let readOffset = 0;
      while (readOffset < channel.length) {
        const space = this._targetSamples - this._offset;
        const count = Math.min(space, channel.length - readOffset);
        this._buffer.set(channel.subarray(readOffset, readOffset + count), this._offset);
        this._offset += count;
        readOffset += count;
        if (this._offset >= this._targetSamples) {
          const samples = this._buffer;
          this._buffer = new Float32Array(this._targetSamples);
          this._offset = 0;
          this.port.postMessage({ samples, final: false }, [samples.buffer]);
        }
      }
    }
    return true;
  }
}

registerProcessor('yapyap-pcm-tap', YapYapPcmTapProcessor);
`;
