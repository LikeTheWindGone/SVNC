# SVNC — SVN client for VS Code

SVNC brings the everyday SVN workflow to VS Code and is designed for the case where a modern Linux SVN client cannot talk to an old SVN server:

- the server only supports TLS 1.0 or weak SSL algorithms;
- the server uses a self-signed, expired, or SHA-1 certificate;
- Subversion 1.14 has no `ssl-min-protocol-version` or cipher-list setting;
- certificate problems should produce a confirmation dialog, not an immediate failure.

The extension does not reimplement the SVN protocol.

All user-facing text is in English.

## Features

| Area | Features |
|---|---|
| Source Control | SCM view, Changes/Incoming Changes/Conflicts/Unversioned/Ignored groups, click-to-diff against BASE, optional built-in Meld-style diff view, resource colors and badges, quick diff in the gutter |
| Everyday operations | Update, update to revision, commit, add, delete, revert, resolve conflicts, clean up |
| Commit dialog | File list with checkboxes, filter, per-file diff, commit-message history, automatic `svn add` for unversioned files, deletion of missing files, conflict blocking |
| History | Log panel with revision, author, date, message, changed paths, filter, "Load More", per-revision diff, update to revision, reverse merge |
| Remote | Separate repository browser window with saved URLs, Up/Back/Forward/Repository Root navigation, open remote file, remote log, checkout, export, copy URL, and removing saved URLs |
| Annotation | Blame (revision/author/date per line) |
| Branching | Switch URL, merge, create branch/tag, relocate |
| Other | Show/ignore properties, lock/unlock, status bar, TLS mode switch, certificate viewer |
| TLS/SSL | `auto` / `modern` / `legacy` / `custom` modes, automatic fallback after a handshake failure, certificate-trust dialog, SecretStorage credentials |


## Quick start

The extension has **zero dependencies and no build step** (plain CommonJS). `npm install` is not required.

1. Open this `vscode-svn/` folder in VS Code.
2. Press `F5` and choose `Run SVNC Extension`.
3. In the new window, open an SVN working copy (a folder containing `.svn`).
4. The **SVN** icon appears in the activity bar, and an **SVN** provider appears in Source Control.

If `F5` reports that no debug configuration exists, copy the template:

```bash
mkdir -p .vscode
cp launch.json.example .vscode/launch.json
```

Or create `.vscode/launch.json` manually:

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Run SVNC Extension",
      "type": "extensionHost",
      "request": "launch",
      "args": ["--extensionDevelopmentPath=${workspaceFolder}"],
      "outFiles": []
    }
  ]
}
```

## Local and incoming changes

Opening a folder that is an SVN working copy (or lives inside one) creates an SVN Source Control provider. Two separate groups tell you where each change lives:

- **Changes** — files modified, added, deleted or replaced in the working copy. These are what you commit.
- **Incoming Changes** — files changed on the server that the working copy has not picked up yet (remote modifications, additions and deletions). This group is produced by `svn status -u` and is empty when the working copy is up to date.

Clicking a changed file opens VS Code's native side-by-side diff between `BASE` and the working copy, the same behaviour as the Git extension (a deleted file is diffed against an empty document). The gutter quick diff stays available while the file is edited. The diff layout follows the `diffEditor.renderSideBySide` setting; use the diff editor's toggle for the inline view.

Enable `svnc.diff.useMeldStyle` to render the comparison in a built-in **Meld-style** view instead: two aligned panes using the editor font (long lines wrap instead of widening the panes), line numbers, coloured removed/added lines, character-level highlights inside changed lines, a central connector with direction arrows, and a change overview strip on the right. It applies to Source Control, the commit dialog and incoming remote changes. This view is rendered by the extension and does **not** launch the external Meld application.

For local files, clicking a change block's central arrow reverts exactly that block to `BASE`, leaving the rest of the working file untouched (the file's line endings and trailing newline are preserved). Incoming changes show the arrows for comparison only and cannot be reverted block by block. Large or binary files fall back to the built-in diff editor.

For an incoming file, right-click and choose **Update** to run `svn update` on that path, or **Show Remote Change** to diff its base revision against `HEAD`. Remote additions do not exist locally, so their remote content (or folder listing) is shown instead.

If the remote check fails (no network, bad credentials, certificate not trusted), the extension falls back to local status so local changes remain visible, and retries the server after 60 seconds. Manual refresh retries immediately. Set `svnc.remoteStatus` to `false` to skip the server check entirely.

## Commit dialog

Run `SVN: Commit...` from the Source Control title bar, the status bar menu, a file/folder context menu, or a resource-group context menu. The commit panel shows every committable change with:

- status badge and path;
- checkbox selection (unversioned files are unchecked by default);
- a filter box and Select All / Select None;
- click a path to open a native diff against BASE;
- commit-message field, recent-message history (`Ctrl+Enter` commits);
- automatic `svn add` for selected unversioned files;
- `svn delete --force` for selected missing files;
- conflicted files are shown but cannot be selected until resolved.

The panel uses a `--targets` file, so paths with spaces and large selections are handled safely.

## Repository browser

`SVN: Open Repository Browser` opens a dedicated webview tab. The activity bar view is a launcher: it lists working copies and saved repository URLs, and clicking an entry opens the browser tab.

- Add repository URLs; saved URLs persist in VS Code global state.
- Remove a saved URL from its home row or the tree item context menu.
- Navigate with Home, Up, Back, Forward, Repository Root, Refresh, and the URL bar.
- Browse outward as well as inward; Up stops at the detected repository root.
- Open files, show remote logs, check out or export folders, and copy URLs.

The browser is a VS Code webview tab rather than a separate operating-system window; VS Code extensions cannot create native windows.

## Packaging as VSIX

### Option 1: vsce (requires npm/network)

```bash
npm run make:icon
npx --yes @vscode/vsce package --allow-missing-repository
# or, which generates the icon first:
npm run package
```

`--allow-missing-repository` is only needed if the project has no `repository` field; a local install does not need Marketplace publishing. The output is `svnc-<version>.vsix`.

### Option 2: offline script (no npm/vsce/network)

```bash
python3 tools/package_vsix.py
# or
npm run package:offline
```

The script uses only the Python standard library and writes the VSIX/OPC structure directly:

```
[Content_Types].xml
extension.vsixmanifest
extension/...
```

The output is also `svnc-<version>.vsix`; use `-o` to choose another path. The offline builder generates `media/icon.png` automatically, because the extension page requires a PNG icon.

### Install

```bash
code --install-extension svnc-<version>.vsix
```

You can also use **Extensions → ... → Install from VSIX** in VS Code. Rebuild and reinstall after changing the icon so the Extensions page picks up `media/icon.png`.

Requirements:

- VS Code 1.75 or newer;
- a local `svn` command. SVN 1.10+ is recommended (for `--password-from-stdin`); `--trust-server-cert-failures` requires SVN 1.9+. Older clients fall back to `--password` and log a notice.

## TLS/SSL compatibility design

### Why special handling is needed

Subversion 1.14 uses serf for HTTP. Serf does not expose TLS-version or cipher-suite settings, and svn 1.14 has no `ssl-min-protocol-version` or `ssl-cipher-list` option. The effective protocol floor is determined by **OpenSSL**:

- OpenSSL 3 defaults to TLS 1.2 minimum and security level 1, so a TLS 1.0 server from 2004 fails with `E120171 / unsupported protocol`;
- expired, self-signed, and SHA-1 certificates produce `E230001`.

When serf creates its SSL context it only disables SSLv2/SSLv3 explicitly and does not override `OPENSSL_CONF`. An OpenSSL configuration file is therefore the usable compatibility lever.

### Four modes

`svnc.tls.mode`:

| Mode | Behavior |
|---|---|
| `auto` (default) | Try the system TLS defaults first; on `E120171`/SSL handshake failure, retry once with the compatibility configuration and remember that server |
| `modern` | Use only the system OpenSSL defaults |
| `legacy` | Always use the compatibility configuration (`MinProtocol=TLSv1`, `SECLEVEL=0`, legacy provider) |
| `custom` | Use the OpenSSL configuration file in `svnc.tls.customConfigPath` |

The compatibility file is generated into the extension's global storage directory (`openssl-svnc.cnf`):

```ini
openssl_conf = openssl_init

[openssl_init]
providers = provider_sect
ssl_conf = ssl_sect

[provider_sect]
default = default_sect
legacy = legacy_sect

[default_sect]
activate = 1

[legacy_sect]
activate = 1

[ssl_sect]
system_default = system_default_sect

[system_default_sect]
CipherString = DEFAULT@SECLEVEL=0
MinProtocol = TLSv1
```

The minimum/maximum protocol, security level, and legacy-provider switch can be changed in settings. **Note: serf hard-codes SSLv3 off. A server that only supports SSLv3 cannot be reached by modern svn; use a Subversion 1.6-era client.**

`svnc.svnPath` should point at a normal `svn`. The extension injects `OPENSSL_CONF` itself. A `svn-legacy` wrapper from earlier documentation also works (it preserves an externally supplied `OPENSSL_CONF`), but is unnecessary. On Windows, if svn uses SChannel instead of OpenSSL; use an OpenSSL-based svn.

### Certificate trust

On `E230001` the extension opens a modal dialog that:

- explains the failure (expired, self-signed, hostname mismatch, etc.);
- offers **View Certificate**, which uses `openssl s_client` to show the chain, Subject/Issuer, validity dates, SHA-256 fingerprint, protocol, and cipher;
- offers **Trust Permanently** (stored per server origin in VS Code globalState) and **Trust This Time** (only for the current command);
- adds `--trust-server-cert-failures=...` to later svn commands.

Certificate trust **never happens automatically**, even when `auto` mode downgrades TLS. Certificate verification still runs.

### Credentials

- The first authentication failure prompts for a username and password inside VS Code.
- Credentials are stored per server origin in `vscode.SecretStorage`.
- The password is passed through `--password-from-stdin` when supported, so it does not appear in the process arguments; older svn clients fall back to `--password`.
- Passwords and `--password` arguments are always redacted in the output log.

## Commands

| Command | Description |
|---|---|
| `SVN: Checkout...` | Enter a URL, choose a target folder, then optionally open it in a new window or add it to the workspace |
| `SVN: Update` / `Update to Revision...` | Update the working copy |
| `SVN: Commit...` | Open the commit dialog; from a resource context menu the selection is scoped to that path |
| `SVN: Add to Version Control` / `Delete from Version Control` / `Revert Changes` / `Resolve Conflicts...` / `Clean Up Working Copy` | Standard working-copy operations |
| `SVN: Show Log` | Open the log panel; filter entries, load more, inspect a revision diff, update to a revision, or reverse merge it |
| `SVN: Blame (Annotate)` | Open a read-only document with blame columns beside the editor |
| `SVN: Compare Changes` | Native VS Code diff for files; text diff for folders |
| `SVN: Show Remote Change` | Diff an incoming change against `HEAD`; shows remote content or a listing for server-side additions |
| `SVN: Switch URL...` | `svn switch` |
| `SVN: Merge...` | `svn merge -r N:M` |
| `SVN: Create Branch/Tag...` | Server-side `svn copy` |
| `SVN: Relocate...` | Relocate the working copy |
| `SVN: Export...` | `svn export` |
| `SVN: Show Properties` / `Add to Ignore List` | Properties and `svn:ignore` |
| `SVN: Lock...` / `Unlock` | `svn lock` / `svn unlock` |
| `SVN: Select TLS Compatibility Mode...` | Switch between `auto`, `modern`, `legacy`, and `custom` |
| `SVN: Set svn Executable Path...` | Point at a wrapper script or any svn version |
| `SVN: Show Server Certificate...` | Show the current repository certificate details |
| `SVN: Open Repository Browser` | Open the separate repository browser tab; the activity bar view is a launcher |
| `SVN: Remove Repository URL` | Remove a saved URL from the repository browser and launcher |

The table covers the main commands; `package.json` also defines Refresh Status, Show Output Log, Open Extension Settings, the status-bar menu, Refresh Repository Browser, and the repository-browser actions (Open Remote File, Show Remote Log, Checkout This Folder, Export This Folder, Copy URL).

## Settings

| Setting | Default | Description |
|---|---|---|
| `svnc.svnPath` | `svn` | Path to the svn executable |
| `svnc.tls.mode` | `auto` | TLS compatibility mode |
| `svnc.tls.minProtocol` | `TLSv1` | Minimum protocol in compatibility mode |
| `svnc.tls.maxProtocol` | empty | Maximum protocol in compatibility mode |
| `svnc.tls.securityLevel` | `0` | OpenSSL security level |
| `svnc.tls.legacyProvider` | `true` | Load the legacy provider |
| `svnc.tls.customConfigPath` | empty | OpenSSL configuration file for `custom` mode |
| `svnc.logLimit` | `100` | Log entries per page |
| `svnc.remoteStatus` | `true` | Run `svn status -u` during refresh to populate Incoming Changes (contacts the server) |
| `svnc.showUnversioned` | `true` | Show unversioned files |
| `svnc.showIgnored` | `false` | Show ignored files |
| `svnc.autoRefresh` | `true` | Refresh status after file changes |
| `svnc.refreshDelay` | `800` | Auto-refresh debounce in milliseconds |
| `svnc.confirmDangerous` | `true` | Confirm destructive operations |
| `svnc.verbose` | `false` | Log full svn stdout |
| `svnc.diff.useMeldStyle` | `false` | Render before/after changes in a built-in Meld-style side-by-side view inside VS Code (no external program) |

## Working copies and multi-root workspaces

- At startup each workspace root is checked: a folder with `.svn`, or a subdirectory inside a working copy (detected with a local `svn info`), gets its own Source Control provider. Opening a subdirectory of a working copy works.
- A multi-root workspace shows multiple SVN providers. The status bar follows the first working copy; click it for a menu. When no working copy is present, the SVN status bar item is hidden.
- **Commit, log, blame, diff, update, revert and the other working-copy commands only work inside a folder with SVN metadata (`.svn`).** Invoking them on a file outside a working copy shows a warning instead of starting a transient SVN operation.
- File-level commands resolve the owning working copy from the file path.
- After checkout you can add the new folder to the workspace or open it in a new window.
- The repository browser is separate from working-copy commands and can browse any URL you add.

## Security notes

- Certificate trust requires explicit user confirmation and is recorded per origin. The current implementation remembers **origin plus failure categories**, not a certificate fingerprint; a replaced certificate at the same origin still inherits the existing trust. Use a valid certificate for high-security environments.
- `--trust-server-cert-failures` requires SVN 1.9+; passing the password over stdin requires SVN 1.10+ (older clients fall back to `--password`).
- `legacy`/`auto` fallback accepts TLS 1.0, SHA-1 certificates, and weak algorithms. Use it only for internal legacy servers that cannot be upgraded.
- Credentials live in VS Code SecretStorage, not in the extension directory. `--no-auth-cache` prevents svn from writing another on-disk cache.
- The extension does not run repository hooks; it only invokes the local svn client.
- Do not enable this extension in untrusted workspaces (`capabilities.untrustedWorkspaces` is disabled).

## Development and testing

```bash
# Unit tests for parsers, TLS configuration, certificate parsing and log merging
node test/run.js

# Press F5 in VS Code to launch the extension development host
```

Directory structure:

```
extension.js            activation entry point
src/svnClient.js        svn process wrapper, TLS/certificate/auth recovery
src/registry.js         working-copy discovery and client lookup
src/scm.js              Source Control, status, decorations
src/commands.js         all commands
src/tls.js              OpenSSL compatibility configuration
src/cert.js             certificate trust and details
src/certParse.js        certificate-failure and URL parsing
src/detect.js           TLS/auth error classification and origin keys
src/commitView.js       commit dialog webview
src/commitPlan.js       pure commit-planning helpers
src/logView.js          log webview
src/logModel.js         log paging helpers
src/lineDiff.js         pure line diff used by the Meld-style view
src/meldDiff.js         built-in Meld-style side-by-side diff webview
src/repoBrowser.js      activity-bar repository launcher and saved URL store
src/repoBrowserView.js  separate repository browser webview (navigation, add/remove, actions)
src/blame.js            blame document
src/virtualDocs.js      BASE/revision documents and diff
src/parsers.js          svn --xml parsers
src/xml.js              small XML parser
src/util.js             URL, path and formatting helpers
src/logger.js           output-channel logger
src/statusBar.js        status bar item and menu
test/run.js             unit tests (node test/run.js)
tools/make_icon.py      generates media/icon.png with the Python standard library
tools/package_vsix.py   offline VSIX builder (Python standard library); reuses .vscodeignore
launch.json.example     debug configuration template
```

## Known limitations / roadmap

- SSLv3-only servers are not supported (serf hard-codes SSLv3 off); use an old svn client for those.
- Changelists, shelving, patch application, lock-status display, and shell overlay icons (the VS Code API does not support shell overlays) are not implemented.
- The log panel loads revisions in pages and filters locally; there is no author/path server-side query builder yet.
- Repository browsing uses a VS Code webview tab, not a separate operating-system window.
- Possible future work: changelists, three-way conflict comparison, review mode.
