// Return key for message boxes whose default button is also the cancel button.
#import <AppKit/AppKit.h>

// Install the key monitor, once. Main thread only.
void MiraInstallSheetReturnFix(void);
