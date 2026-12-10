# Updating and removing the portable folder (P9)

The desktop shell is a folder, not an installed program (`ADR-P9-01`). This page is the procedure that follows from that, and it
says which parts are measured and which are the browser's own behaviour rather than ours.

## Updating

1. Keep the old folder until the new one has opened once.
2. Unzip the new build anywhere. It does not have to be the same path.
3. Double-click `index.html` in the new folder.
4. If it opens, the old folder can be deleted.

**The work is not in the folder**, so replacing the folder does not touch it. Measured 2026-12-10
(`tests/browser/portable-move.playwright.mjs`): a project file written through the app's own storage in one copy of the folder
reads back unchanged when the same folder content is opened from a different path with the same browser profile; opened with a
fresh profile, it reads back empty. The work lives in the browser profile for the `file://` origin, keyed to the browser, not to
the folder's location.

What can still go wrong on an update, and what happens:

- **The new build changes the store's schema.** The app migrates on open and keeps a copy from before the migration; the backup
  panel lists it and can put it back. If the store is newer than the build knows, the app refuses to touch it and says so rather
  than downgrading (`schema-newer-than-build`).
- **The browser was set to clear site data on exit.** Then the work is gone between sessions whatever the folder does. That is a
  browser setting, and the app cannot override it.
- **A different browser or profile.** The work does not follow the user to another browser or to a private window. Same rule as
  above: it belongs to the profile.

## Removing

1. Delete the folder. There is nothing else to uninstall: no installer ran, no registry key was written, no service or scheduled
   task exists, and no file was placed outside the folder.
2. To remove the work as well, clear the site data for the local page in the browser's settings. Measured the same run: a fresh
   profile sees none of the previous work, which is the same thing a clear does.

## What the folder never does

- It does not write outside itself and the browser profile.
- It does not run a background process, a service or a scheduled task.
- It does not ask for administrator rights, and it does not need them.
- It does not contact anything except the provider the user chose in Settings.

## Not covered here

- **Windows itself.** Every measurement on this page is Linux Chrome on the test box. Windows browsers are expected to behave
  the same; that is an expectation, and the first run on the user's PC is what turns it into a fact.
- **A managed PC's policy.** If the domain blocks opening a local `html` file, none of this applies until that is lifted. The
  README in the folder says the same thing in the user's own terms.
