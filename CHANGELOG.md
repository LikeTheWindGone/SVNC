# Change Log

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
- TortoiseSVN-style commit dialog with per-file selection, filtering, per-file diff, commit-message history, automatic `svn add` for unversioned files, and handling of missing files.
- Log panel with filtering, paged loading, revision diff, update to revision, and reverse merge.
- Blame, repository browser, native diff, and remote file/log browsing.
- TLS/SSL compatibility: `auto`, `modern`, `legacy`, and `custom` modes; automatic fallback to legacy TLS.
- Certificate trust flow (view certificate, trust permanently or for one command).
- Credentials stored in VS Code SecretStorage and preferably passed to svn over stdin.
