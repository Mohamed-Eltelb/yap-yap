/** Shared by recording and microphone checks in the main renderer. */
export class MicrophoneBusyError extends Error {
  constructor() {
    super('The microphone is already in use by Yap Yap. Finish the current session first.');
    this.name = 'MicrophoneBusyError';
  }
}

export function createMicrophoneLease() {
  let owner: object | undefined;
  const acquire = () => {
    if (owner) throw new MicrophoneBusyError();
    const lease = {};
    owner = lease;
    return () => {
      if (owner === lease) owner = undefined;
    };
  };
  return Object.assign(acquire, { isInUse: () => Boolean(owner) });
}

export const takeMicrophoneLease = createMicrophoneLease();
