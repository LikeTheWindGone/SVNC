# Change Log

## Unreleased

- Added `svnc.diff.useMeldStyle` to render before/after changes in a built-in Meld-style side-by-side view inside VS Code: two fixed panes that wrap long lines, line numbers, coloured additions/deletions, character-level highlights, central change connectors with arrows, and a clickable change overview. For local files, clicking a block's arrow reverts that block to `BASE`. It applies to Source Control, the commit dialog and incoming changes, does not launch the external Meld application, and falls back to the built-in diff for large or binary files.
- Clicking a changed file in Source Control now opens VS Code's native side-by-side `BASE` ↔ working-copy diff (like the Git extension) instead of the plain file; deleted and missing files diff against an empty document.
- The Meld-style diff now detects trailing-newline-only changes and displays `\ No newline at end of file`; reverting that block adds or removes the final newline.
- Added an **Incoming Changes** group that lists files changed on the server but not yet in the working copy (remote modifications, additions and deletions), sourced from `svn status -u`.
- Remote status checks are enabled by default; a failed check falls back to local-only status and retries after 60 seconds.
- Added **SVN: Show Remote Change** and **Update** actions for incoming resources; remote additions display their HEAD content or folder listing.
- The status bar now separates local changes (`*N`) from incoming changes (`↓N`).
- Fixed Source Control resources never appearing because `SourceControlResourceState` was instantiated as a class.

## 0.2.0

- Expanded working-copy commands: checkout, switch, merge, create branch/tag, relocate, export, lock/unlock, show properties, and add to ignore list.
- Added a status bar menu, plus commands to show the output log and open extension settings.
- TLS compatibility is now tunable beyond the four modes: minimum/maximum protocol, OpenSSL security level, and legacy provider.
- Repository browser can check out or export a folder, open a remote file, show a remote log, and copy a URL directly from the tree.
- Repository root and remote status handling hardened; offline VSIX builder now honors `.vscodeignore`.

## 0.1.1

- Replaced the Git-like activity-bar icon with an SVN/repository database icon.
- Added a generated 128x128 PNG extension icon for the Extensions page; `npm run make:icon` or the offline VSIX builder creates it.
- Repository browser now opens in a separate webview tab instead of browsing in the activity bar.
- Added outward navigation: Up, Back, Forward, Repository Root, and URL bar.
- Saved repository URLs persist and can be removed from the browser home or the tree context menu.
- Commit, log, blame, diff, update, revert and related working-copy commands now require a real SVN working copy (`.svn`); the SVN status bar item is hidden when none exists.
- Repository entry URLs are percent-encoded when building child URLs.

## 0.1.0

- Initial release: SCM integration, status decorations, update, add, delete, revert, resolve and cleanup.
- Commit dialog with per-file selection, filtering, per-file diff, commit-message history, automatic `svn add` for unversioned files, and handling of missing files.
- Log panel with filtering, paged loading, revision diff, update to revision, and reverse merge.
- Blame, repository browser, native diff, and remote file/log browsing.
- TLS/SSL compatibility: `auto`, `modern`, `legacy`, and `custom` modes; automatic fallback to legacy TLS.
- Certificate trust flow (view certificate, trust permanently or for one command).
- Credentials stored in VS Code SecretStorage and preferably passed to svn over stdin.
