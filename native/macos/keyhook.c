// Yap Yap's macOS keyboard hook, the counterpart of native/windows/keyhook.cpp. It reports
// every key as a uiohook key code, Fn (the Globe key) included, which uiohook cannot see, and
// swallows the keys Yap Yap owns (Fn and the keys that complete a shortcut with it) so other
// apps never see them. Fn + Space must not type a space.
//
// The tap thread decides on its own and never waits for JavaScript: a slow tap delays all
// typing, and macOS turns off taps that take too long.
//
// An active event tap needs the Accessibility permission. Without it yk_start returns 0 and
// Yap Yap falls back to uiohook.
#include <ApplicationServices/ApplicationServices.h>
#include <CoreFoundation/CoreFoundation.h>
#include <dlfcn.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef void (*KeyCallback)(int down, int code, unsigned time);

// Matches FN_KEY in electron/nativeKeyHook.ts. Outside uiohook's range.
#define FN_CODE 0x10000
#define RESET_CODE (-1)
#define KEYCODE_FN 63
#define KEYCODE_CAPS_LOCK 57
#define MAX_KEYS 64

// uiohook key code for each macOS virtual key code, from libuiohook's darwin input_helper.c.
static const int kCodes[128] = {
  0x001E, 0x001F, 0x0020, 0x0021, 0x0023, 0x0022, 0x002C, 0x002D,
  0x002E, 0x002F, 0x0000, 0x0030, 0x0010, 0x0011, 0x0012, 0x0013,
  0x0015, 0x0014, 0x0002, 0x0003, 0x0004, 0x0005, 0x0007, 0x0006,
  0x000D, 0x000A, 0x0008, 0x000C, 0x0009, 0x000B, 0x001B, 0x0018,
  0x0016, 0x001A, 0x0017, 0x0019, 0x001C, 0x0026, 0x0024, 0x0028,
  0x0025, 0x0027, 0x002B, 0x0033, 0x0035, 0x0031, 0x0032, 0x0034,
  0x000F, 0x0039, 0x0029, 0x000E, 0x0000, 0x0001, 0x0E5C, 0x0E5B,
  0x002A, 0x003A, 0x0038, 0x001D, 0x0036, 0x0E38, 0x0E1D, 0x0000,
  0x0064, 0x0053, 0x0000, 0x0037, 0x0000, 0x004E, 0x0000, 0x0045,
  0xE030, 0xE02E, 0xE020, 0x0E35, 0x0E1C, 0x0000, 0x004A, 0x0065,
  0x0066, 0x0E0D, 0x0052, 0x004F, 0x0050, 0x0051, 0x004B, 0x004C,
  0x004D, 0x0047, 0x0067, 0x0048, 0x0049, 0x007D, 0x0073, 0x007E,
  0x003F, 0x0040, 0x0041, 0x003D, 0x0042, 0x0043, 0x0000, 0x0057,
  0x0070, 0x005B, 0x0063, 0x005C, 0x0000, 0x0044, 0x0000, 0x0058,
  0x0000, 0x005D, 0x0E52, 0x0E47, 0x0E49, 0x0E53, 0x003E, 0x0E4F,
  0x003C, 0x0E51, 0x003B, 0xE04B, 0xE04D, 0xE050, 0xE048, 0x0000,
};

typedef struct { int items[MAX_KEYS]; int count; } KeySet;

static bool has(const KeySet* set, int key) {
  for (int i = 0; i < set->count; i++) if (set->items[i] == key) return true;
  return false;
}

static void add(KeySet* set, int key) {
  if (!has(set, key) && set->count < MAX_KEYS) set->items[set->count++] = key;
}

static bool erase(KeySet* set, int key) {
  for (int i = 0; i < set->count; i++) {
    if (set->items[i] == key) {
      set->items[i] = set->items[--set->count];
      return true;
    }
  }
  return false;
}

static pthread_mutex_t keysLock = PTHREAD_MUTEX_INITIALIZER;
static KeySet leads, chords;
// Keys whose key-down was swallowed. Their repeats and key-up are swallowed too, and nothing
// else is, so no app sees a key go down without coming back up.
static KeySet swallowedDowns;
// Modifier keys held down, by uiohook code. macOS reports modifiers only as flag changes.
static KeySet heldModifiers;

// One per start, as on Windows: a notifier from an earlier start may still be waiting for
// JavaScript, so it keeps its own queue and can never take this start's events.
typedef struct Event { int down; int code; unsigned time; struct Event* next; } Event;
typedef struct Channel {
  pthread_mutex_t lock;
  pthread_cond_t ready;
  Event* head;
  Event* tail;
  bool stopping;
} Channel;

static pthread_mutex_t channelLock = PTHREAD_MUTEX_INITIALIZER;
static Channel* channel = NULL;
static KeyCallback callback = NULL;

static CFMachPortRef tap = NULL;
static CFRunLoopRef tapLoop = NULL;
static pthread_t tapThread;
static bool tapRunning = false;
static volatile bool stopRequested = false;

static unsigned nowMs(void) {
  return (unsigned)(CFAbsoluteTimeGetCurrent() * 1000.0);
}

static void post(int down, int code, unsigned time) {
  pthread_mutex_lock(&channelLock);
  Channel* target = channel;
  if (target) {
    Event* event = malloc(sizeof(Event));
    if (event) {
      event->down = down;
      event->code = code;
      event->time = time;
      event->next = NULL;
      pthread_mutex_lock(&target->lock);
      if (target->tail) target->tail->next = event;
      else target->head = event;
      target->tail = event;
      pthread_cond_signal(&target->ready);
      pthread_mutex_unlock(&target->lock);
    }
  }
  pthread_mutex_unlock(&channelLock);
}

static void* notify(void* arg) {
  Channel* own = arg;
  for (;;) {
    pthread_mutex_lock(&own->lock);
    while (!own->stopping && !own->head) pthread_cond_wait(&own->ready, &own->lock);
    if (own->stopping) {
      Event* event = own->head;
      while (event) {
        Event* next = event->next;
        free(event);
        event = next;
      }
      pthread_mutex_unlock(&own->lock);
      // Nobody else holds this channel once it is stopping and empty.
      pthread_cond_destroy(&own->ready);
      pthread_mutex_destroy(&own->lock);
      free(own);
      return NULL;
    }
    Event* event = own->head;
    own->head = event->next;
    if (!own->head) own->tail = NULL;
    pthread_mutex_unlock(&own->lock);
    if (callback) callback(event->down, event->code, event->time);
    free(event);
  }
}

static void stopChannel(void) {
  pthread_mutex_lock(&channelLock);
  Channel* own = channel;
  channel = NULL;
  pthread_mutex_unlock(&channelLock);
  if (!own) return;
  pthread_mutex_lock(&own->lock);
  own->stopping = true;
  pthread_cond_signal(&own->ready);
  pthread_mutex_unlock(&own->lock);
}

static bool swallow(bool down, int code) {
  pthread_mutex_lock(&keysLock);
  bool result;
  if (!down) {
    result = erase(&swallowedDowns, code);
  } else if (has(&swallowedDowns, code)) {
    result = true;  // a repeat
  } else {
    bool leadHeld = false;
    for (int i = 0; i < leads.count; i++) leadHeld = leadHeld || has(&swallowedDowns, leads.items[i]);
    result = has(&leads, code) || (leadHeld && has(&chords, code));
    if (result) add(&swallowedDowns, code);
  }
  pthread_mutex_unlock(&keysLock);
  return result;
}

static void forgetHeldKeys(void) {
  pthread_mutex_lock(&keysLock);
  swallowedDowns.count = 0;
  heldModifiers.count = 0;
  pthread_mutex_unlock(&keysLock);
  post(0, RESET_CODE, nowMs());
}

// A modifier's flag change is a press when the key was up, and a release when it was down.
static int modifierDown(int code, CGEventFlags flags, CGEventFlags mask) {
  pthread_mutex_lock(&keysLock);
  int down;
  if (has(&heldModifiers, code)) {
    erase(&heldModifiers, code);
    down = 0;
  } else if (flags & mask) {
    add(&heldModifiers, code);
    down = 1;
  } else {
    down = -1;  // a release Yap Yap never saw pressed
  }
  pthread_mutex_unlock(&keysLock);
  return down;
}

static CGEventFlags maskFor(int64_t keycode) {
  switch (keycode) {
    case 56: case 60: return kCGEventFlagMaskShift;
    case 59: case 62: return kCGEventFlagMaskControl;
    case 58: case 61: return kCGEventFlagMaskAlternate;
    case 55: case 54: return kCGEventFlagMaskCommand;
    case KEYCODE_FN: return kCGEventFlagMaskSecondaryFn;
    default: return 0;
  }
}

static CGEventRef tapProc(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void* info) {
  (void)proxy;
  (void)info;
  if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
    // Key-ups may have been missed while the tap was off.
    if (tap) CGEventTapEnable(tap, true);
    forgetHeldKeys();
    return event;
  }
  // Simulated keys (Yap Yap's own paste) are neither swallowed nor reported.
  if (CGEventGetIntegerValueField(event, kCGEventSourceStateID) != kCGEventSourceStateHIDSystemState) return event;

  const int64_t keycode = CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode);
  int code;
  int down;
  if (type == kCGEventFlagsChanged) {
    if (keycode == KEYCODE_CAPS_LOCK) return event;
    const CGEventFlags mask = maskFor(keycode);
    if (!mask) return event;
    code = keycode == KEYCODE_FN ? FN_CODE : kCodes[keycode];
    down = modifierDown(code, CGEventGetFlags(event), mask);
    if (down < 0) return event;
  } else if (type == kCGEventKeyDown || type == kCGEventKeyUp) {
    if (keycode < 0 || keycode >= 128 || kCodes[keycode] == 0) return event;
    code = kCodes[keycode];
    down = type == kCGEventKeyDown ? 1 : 0;
  } else {
    return event;
  }

  const bool swallowed = swallow(down == 1, code);
  const bool repeat = type == kCGEventKeyDown && CGEventGetIntegerValueField(event, kCGKeyboardEventAutorepeat) != 0;
  if (!repeat) post(down, code, (unsigned)(CGEventGetTimestamp(event) / 1000000));
  return swallowed ? NULL : event;
}

typedef struct { pthread_mutex_t lock; pthread_cond_t done; int state; } StartSignal;

static void* runTap(void* arg) {
  StartSignal* signal = arg;
  const CGEventMask mask = CGEventMaskBit(kCGEventKeyDown) | CGEventMaskBit(kCGEventKeyUp) |
                           CGEventMaskBit(kCGEventFlagsChanged);
  tap = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, kCGEventTapOptionDefault, mask, tapProc, NULL);
  CFRunLoopSourceRef source = NULL;
  if (tap) {
    source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0);
    tapLoop = CFRunLoopGetCurrent();
    CFRunLoopAddSource(tapLoop, source, kCFRunLoopCommonModes);
    CGEventTapEnable(tap, true);
  }
  pthread_mutex_lock(&signal->lock);
  signal->state = tap ? 1 : 2;
  pthread_cond_signal(&signal->done);
  pthread_mutex_unlock(&signal->lock);
  if (!tap) return NULL;
  // Runs in slices so a stop that arrives before the loop starts is still seen.
  while (!stopRequested) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.25, false);
  CGEventTapEnable(tap, false);
  CFRunLoopRemoveSource(tapLoop, source, kCFRunLoopCommonModes);
  CFRelease(source);
  CFMachPortInvalidate(tap);
  CFRelease(tap);
  tap = NULL;
  tapLoop = NULL;
  return NULL;
}

__attribute__((visibility("default"))) void yk_set_keys(const int* leadCodes, int leadCount, const int* chordCodes, int chordCount) {
  pthread_mutex_lock(&keysLock);
  leads.count = 0;
  chords.count = 0;
  for (int i = 0; i < leadCount; i++) add(&leads, leadCodes[i]);
  for (int i = 0; i < chordCount; i++) add(&chords, chordCodes[i]);
  // Keys already swallowed stay tracked so their key-ups are swallowed as well.
  pthread_mutex_unlock(&keysLock);
}

// Alt and Command do not open menus on their own on macOS, so there is nothing to mask.
__attribute__((visibility("default"))) void yk_set_mask_keys(const int* codes, int count) {
  (void)codes;
  (void)count;
}

/** True when macOS lets Yap Yap watch and swallow keys (the Accessibility permission). */
__attribute__((visibility("default"))) int yk_trusted(void) {
  return AXIsProcessTrusted() ? 1 : 0;
}

// The callback must stay valid for the life of the process: a notifier from an earlier start
// may still call it after yk_stop.
__attribute__((visibility("default"))) int yk_start(KeyCallback cb) {
  if (tapRunning) return 1;
  callback = cb;
  Channel* own = calloc(1, sizeof(Channel));
  if (!own) return 0;
  pthread_mutex_init(&own->lock, NULL);
  pthread_cond_init(&own->ready, NULL);
  pthread_mutex_lock(&channelLock);
  channel = own;
  pthread_mutex_unlock(&channelLock);
  pthread_t notifier;
  if (pthread_create(&notifier, NULL, notify, own) != 0) {
    pthread_mutex_lock(&channelLock);
    channel = NULL;
    pthread_mutex_unlock(&channelLock);
    pthread_cond_destroy(&own->ready);
    pthread_mutex_destroy(&own->lock);
    free(own);
    return 0;
  }
  pthread_detach(notifier);

  stopRequested = false;
  StartSignal signal = {PTHREAD_MUTEX_INITIALIZER, PTHREAD_COND_INITIALIZER, 0};
  if (pthread_create(&tapThread, NULL, runTap, &signal) != 0) {
    stopChannel();
    return 0;
  }
  pthread_mutex_lock(&signal.lock);
  while (signal.state == 0) pthread_cond_wait(&signal.done, &signal.lock);
  const bool ok = signal.state == 1;
  pthread_mutex_unlock(&signal.lock);
  if (!ok) {
    pthread_join(tapThread, NULL);
    stopChannel();
    return 0;
  }
  tapRunning = true;
  return 1;
}

__attribute__((visibility("default"))) void yk_stop(void) {
  if (tapRunning) {
    stopRequested = true;
    CFRunLoopStop(tapLoop);
    pthread_join(tapThread, NULL);
    tapRunning = false;
  }
  pthread_mutex_lock(&keysLock);
  swallowedDowns.count = 0;
  heldModifiers.count = 0;
  pthread_mutex_unlock(&keysLock);
  // The notifier may be waiting for JavaScript on this very thread, so it is not joined.
  stopChannel();
}

// For tests: whether a key press or release would be swallowed, without the event tap.
__attribute__((visibility("default"))) int yk_test_event(int down, int code) {
  return swallow(down != 0, code) ? 1 : 0;
}

// Presses Command + V in the app in front. Faster than asking System Events through osascript,
// and needs no Automation permission, only Accessibility. Its private event source keeps the
// tap above from reporting or swallowing these keys. Returns 0 without Accessibility.
__attribute__((visibility("default"))) int yk_paste(void) {
  if (!AXIsProcessTrusted()) return 0;
  CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStatePrivate);
  if (!source) return 0;
  const CGKeyCode keyV = 9;  // kVK_ANSI_V
  CGEventRef down = CGEventCreateKeyboardEvent(source, keyV, true);
  CGEventRef up = CGEventCreateKeyboardEvent(source, keyV, false);
  int ok = down && up;
  if (ok) {
    // Only Command, whatever modifiers are still held.
    CGEventSetFlags(down, kCGEventFlagMaskCommand);
    CGEventSetFlags(up, kCGEventFlagMaskCommand);
    CGEventPost(kCGHIDEventTap, down);
    CGEventPost(kCGHIDEventTap, up);
  }
  if (down) CFRelease(down);
  if (up) CFRelease(up);
  CFRelease(source);
  return ok;
}

// What the Globe (Fn) key does on its own: System Settings -> Keyboard -> "Press Globe key to".
// 0 Do Nothing, 1 Change Input Source, 2 Show Emoji & Symbols, 3 Start Dictation. -1 when the
// user never changed it, which macOS treats as 2. Swallowing Fn in the tap does not stop this
// action, so while Fn is a Yap Yap shortcut the setting is switched to Do Nothing.
static const CFStringRef kFnUsageKey = CFSTR("AppleFnUsageType");
static const CFStringRef kHIToolbox = CFSTR("com.apple.HIToolbox");

__attribute__((visibility("default"))) int yk_get_fn_usage(void) {
  CFPropertyListRef value = CFPreferencesCopyAppValue(kFnUsageKey, kHIToolbox);
  int result = -1;
  if (value && CFGetTypeID(value) == CFNumberGetTypeID()) CFNumberGetValue((CFNumberRef)value, kCFNumberIntType, &result);
  if (value) CFRelease(value);
  return result;
}

// Writes the setting (a negative usage removes it) and tells HIToolbox, which caches it, so the
// Globe key changes at once. Returns 1 when the setting was written.
__attribute__((visibility("default"))) int yk_set_fn_usage(int usage) {
  CFNumberRef number = usage >= 0 ? CFNumberCreate(NULL, kCFNumberIntType, &usage) : NULL;
  CFPreferencesSetAppValue(kFnUsageKey, number, kHIToolbox);
  if (number) CFRelease(number);
  const int ok = CFPreferencesAppSynchronize(kHIToolbox) ? 1 : 0;
  // A private HIToolbox function, looked up at run time so a macOS without it still loads us.
  void (*update)(int32_t) = (void (*)(int32_t))dlsym(RTLD_DEFAULT, "TISUpdateFnUsageType");
  if (update) update(usage >= 0 ? usage : 2);
  return ok;
}
