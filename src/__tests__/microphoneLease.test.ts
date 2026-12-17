import { expect, it } from 'vitest';
import { createMicrophoneLease, MicrophoneBusyError } from '../utils/microphoneLease';

it('allows one capture only and a delayed release cannot drop the newer lease', () => {
  const acquire = createMicrophoneLease();
  const dictation = acquire();
  expect(acquire).toThrow(MicrophoneBusyError);
  dictation();
  const assistant = acquire();
  dictation();
  expect(acquire).toThrow(MicrophoneBusyError);
  assistant();
  expect(acquire).not.toThrow();
});
