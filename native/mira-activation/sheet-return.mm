// Make Return press the refusing button of a sheet that has no Return button.
//
// The problem: a dialog raised by a page must refuse on Return AND on Escape. An
// NSButton holds a single key equivalent, and Electron (message_box_mac.mm,
// CreateNSAlert) sets the default button's to Return, then overwrites it with
// Escape when cancelId is the same button. Measured: Escape presses it, Return
// does nothing at all.
//
// The fix: a local key monitor that, for a plain Return typed in such a sheet (an
// Escape button, no default button), presses the Escape button. Every other dialog
// has a default button and is left alone, and so is every ordinary window.
//
// "No default button" is read from defaultButtonCell, NOT from the key equivalents:
// once the sheet is on screen AppKit blanks the default button's "\r" and keeps only
// defaultButtonCell (measured), so looking for a "\r" button finds none in ANY
// message box, and Return would cancel the quit dialog instead of quitting.

#import "sheet-return.h"

static const unsigned short kReturnKey = 36;
static const unsigned short kKeypadEnterKey = 76;

static NSButton *ButtonWithKey(NSView *view, NSString *key) {
  if ([view isKindOfClass:[NSButton class]] &&
      [[(NSButton *)view keyEquivalent] isEqualToString:key]) {
    return (NSButton *)view;
  }
  for (NSView *child in view.subviews) {
    NSButton *found = ButtonWithKey(child, key);
    if (found) return found;
  }
  return nil;
}

void MiraInstallSheetReturnFix(void) {
  static id monitor = nil;
  if (monitor) return;
  monitor = [[NSEvent
      addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown
                                   handler:^NSEvent *(NSEvent *event) {
        if (event.keyCode != kReturnKey && event.keyCode != kKeypadEnterKey) return event;
        // A key held down since before the sheet appeared is not an answer to it.
        if (event.isARepeat) return event;
        const NSEventModifierFlags chord = NSEventModifierFlagCommand |
                                           NSEventModifierFlagControl | NSEventModifierFlagOption;
        if (event.modifierFlags & chord) return event;
        NSWindow *sheet = event.window;
        if (!sheet.isSheet || sheet.defaultButtonCell) return event;
        NSButton *refuse = ButtonWithKey(sheet.contentView, @"\e");
        if (!refuse) return event;
        [refuse performClick:nil];
        return nil;
      }] retain];
}
