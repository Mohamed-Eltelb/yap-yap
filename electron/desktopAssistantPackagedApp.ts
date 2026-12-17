import { isRegisteredDesktopAssistantStoreFamily, type RegisteredDesktopAssistantApp } from './desktopAssistantWindowsInventory';

// Packaged apps need a registered app identity, not an executable path or shell shortcut.
const CLSID_APPLICATION_ACTIVATION_MANAGER = Buffer.from('7d12ba45a810ea468ab756ea9078943c', 'hex');
const IID_IAPPLICATION_ACTIVATION_MANAGER = Buffer.from('4111942e977f5647ba1d9decde894a3d', 'hex');
const RPC_E_CHANGED_MODE = -2147417850;

type Koffi = typeof import('koffi', { with: { 'resolution-mode': 'import' } });

/** Windows desktop launch contract; no shell, URI, executable path, or launch arguments. */
function activateApplication(aumid: string, canLaunch: () => boolean): boolean {
  if (process.platform !== 'win32') return false;
  const ffi = require('koffi') as Koffi;
  const ole = ffi.load('ole32.dll');
  const initialize = ole.func('__stdcall', 'CoInitializeEx', 'int32', ['void *', 'uint32']);
  const uninitialize = ole.func('__stdcall', 'CoUninitialize', 'void', []);
  const create = ole.func('__stdcall', 'CoCreateInstance', 'int32',
    ['void *', 'void *', 'uint32', 'void *', 'void *']);
  const releaseProto = ffi.proto('__stdcall', null, 'uint32', ['void *']);
  const activateProto = ffi.proto('__stdcall', null, 'int32',
    ['void *', 'str16', 'str16', 'uint32', 'void *']);
  // CoInitializeEx can return S_FALSE (already STA) or RPC_E_CHANGED_MODE if Electron initialized MTA.
  const initialized: number = initialize(null, 2);
  if (initialized < 0 && initialized !== RPC_E_CHANGED_MODE) throw new Error('Could not initialize Windows activation.');
  try {
    const size = ffi.sizeof('void *');
    const handle = Buffer.alloc(size);
    const created: number = create(CLSID_APPLICATION_ACTIVATION_MANAGER, null, 1,
      IID_IAPPLICATION_ACTIVATION_MANAGER, handle);
    if (created < 0) throw new Error('Windows activation was unavailable.');
    const instance = ffi.decode(handle, 'void *');
    const vtable = ffi.decode(instance, 'void *');
    const release = ffi.decode(vtable, size * 2, 'void *');
    try {
      if (!canLaunch()) return false;
      // IUnknown slots 0–2, IApplicationActivationManager::ActivateApplication slot 3.
      const activate = ffi.decode(vtable, size * 3, 'void *');
      const result: number = ffi.call(activate, activateProto, instance, aumid, null, 0, Buffer.alloc(4));
      if (result < 0) throw new Error('Windows could not activate that app.');
      return true;
    } finally {
      ffi.call(release, releaseProto, instance);
    }
  } finally {
    if (initialized >= 0) uninitialize();
  }
}

interface PackagedActivationDeps {
  platform?: string;
  registered?: (family: string) => boolean;
  activate?: (aumid: string, canLaunch: () => boolean) => boolean;
}

/** Only call with a structured result from a fresh, validated Windows inventory lookup. */
export function activateRegisteredDesktopAssistantApp(
  candidate: RegisteredDesktopAssistantApp,
  canLaunch: () => boolean,
  deps: PackagedActivationDeps = {},
) {
  const family = /^([a-z0-9][a-z0-9.-]{1,48}_[a-z0-9]{13})![a-z0-9][a-z0-9.-]{0,63}$/i.exec(candidate.aumid)?.[1];
  if (!family || (deps.platform ?? process.platform) !== 'win32') return { status: 'not-found' as const };
  if (!canLaunch()) return { status: 'cancelled' as const };
  try {
    if (!(deps.registered ?? isRegisteredDesktopAssistantStoreFamily)(family)) return { status: 'not-found' as const };
    if (!canLaunch()) return { status: 'cancelled' as const };
    return (deps.activate ?? activateApplication)(candidate.aumid, canLaunch)
      ? { status: 'opened' as const, label: candidate.label } : { status: 'cancelled' as const };
  } catch {
    return { status: 'launch-failed' as const };
  }
}
