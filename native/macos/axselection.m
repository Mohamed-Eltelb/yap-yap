// Reads the frontmost app's selected text through accessibility text markers.
// Safari page selections often have no AXSelectedText, which System Events can see.
#include <ApplicationServices/ApplicationServices.h>
#include <AppKit/AppKit.h>
#include <CoreFoundation/CoreFoundation.h>
#include <string.h>

static int copyString(AXUIElementRef element, CFStringRef attribute, char *out, int outLen) {
  CFTypeRef value = NULL;
  if (AXUIElementCopyAttributeValue(element, attribute, &value) != kAXErrorSuccess || !value) return 0;
  int written = 0;
  if (CFGetTypeID(value) == CFStringGetTypeID()
      && CFStringGetCString((CFStringRef)value, out, outLen, kCFStringEncodingUTF8)) {
    written = (int)strlen(out);
  }
  CFRelease(value);
  return written;
}

static int isPassword(AXUIElementRef element) {
  char role[64] = {0};
  char subrole[64] = {0};
  copyString(element, kAXRoleAttribute, role, sizeof role);
  copyString(element, kAXSubroleAttribute, subrole, sizeof subrole);
  return strcmp(role, "AXSecureTextField") == 0 || strcmp(subrole, "AXSecureTextField") == 0;
}

/** Writes the focused selection into out. Returns its length, 0 if there is none, or -1 for a password field. */
int yy_marker_selection(char *out, int outLen) {
  if (!out || outLen <= 1) return 0;
  out[0] = 0;
  @autoreleasepool {
    NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
    if (!front) return 0;
    AXUIElementRef app = AXUIElementCreateApplication(front.processIdentifier);
    if (!app) return 0;
    CFTypeRef focusedValue = NULL;
    AXError focusErr = AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute, &focusedValue);
    CFRelease(app);
    if (focusErr != kAXErrorSuccess || !focusedValue) return 0;
    AXUIElementRef focused = (AXUIElementRef)focusedValue;
    if (isPassword(focused)) {
      CFRelease(focused);
      return -1;
    }
    int written = copyString(focused, kAXSelectedTextAttribute, out, outLen);
    if (!written) {
      CFTypeRef marker = NULL;
      if (AXUIElementCopyAttributeValue(focused, CFSTR("AXSelectedTextMarkerRange"), &marker) == kAXErrorSuccess && marker) {
        CFTypeRef text = NULL;
        if (AXUIElementCopyParameterizedAttributeValue(focused, CFSTR("AXStringForTextMarkerRange"), marker, &text) == kAXErrorSuccess && text) {
          if (CFGetTypeID(text) == CFStringGetTypeID()
              && CFStringGetCString((CFStringRef)text, out, outLen, kCFStringEncodingUTF8)) {
            written = (int)strlen(out);
          }
          CFRelease(text);
        }
        CFRelease(marker);
      }
    }
    CFRelease(focused);
    return written;
  }
}
