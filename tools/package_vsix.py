#!/usr/bin/env python3
"""Build an installable VSIX for SVNC without vsce, npm or network access.

A VSIX is a zip archive with this layout:

    [Content_Types].xml
    extension.vsixmanifest
    extension/<all extension files>

Usage:
    python3 tools/package_vsix.py
    python3 tools/package_vsix.py -o /tmp/svnc.vsix

The resulting file can be installed with:

    code --install-extension svnc-0.1.0.vsix
"""

from __future__ import annotations

import argparse
import hashlib
import json
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr

try:
    from make_icon import write_icon
except Exception:  # The icon is optional if this file is copied on its own.
    write_icon = None

ROOT = Path(__file__).resolve().parent.parent

EXCLUDED_DIRS = {".git", ".vscode", "test", "tools", "node_modules", "__pycache__"}
EXCLUDED_FILES = {".gitignore", ".vscodeignore", "launch.json.example", ".DS_Store"}
EXCLUDED_SUFFIXES = {".vsix", ".pyc"}

CONTENT_TYPES = {
    ".json": "application/json",
    ".js": "application/javascript",
    ".md": "text/markdown",
    ".svg": "image/svg+xml",
    ".vsixmanifest": "text/xml",
    ".txt": "text/plain",
    ".png": "image/png",
}


def collect_files():
    files = []
    for path in sorted(ROOT.rglob("*")):
        if not path.is_file():
            continue
        relative = path.relative_to(ROOT)
        if any(part in EXCLUDED_DIRS for part in relative.parts[:-1]):
            continue
        if relative.name in EXCLUDED_FILES or path.suffix.lower() in EXCLUDED_SUFFIXES:
            continue
        files.append(relative.as_posix())
    return files


def build_manifest(package, files):
    name = str(package.get("name", "extension"))
    version = str(package.get("version", "0.0.0"))
    publisher = str(package.get("publisher", "local"))
    display_name = str(package.get("displayName") or name)
    description = str(package.get("description") or "")
    tags = ",".join(str(item) for item in (package.get("keywords") or []))
    categories = ",".join(str(item) for item in (package.get("categories") or []))
    engine = str((package.get("engines") or {}).get("vscode", "*"))
    dependencies = ",".join(str(item) for item in (package.get("extensionDependencies") or []))
    extension_pack = ",".join(str(item) for item in (package.get("extensionPack") or []))

    assets = []

    def add_asset(asset_type, relative_path):
        if relative_path in files:
            assets.append(
                "    <Asset Type={} Path={} Addressable=\"true\" />".format(
                    quoteattr(asset_type),
                    quoteattr("extension/" + relative_path),
                )
            )

    add_asset("Microsoft.VisualStudio.Code.Manifest", "package.json")
    add_asset("Microsoft.VisualStudio.Services.Content.Details", "README.md")
    add_asset("Microsoft.VisualStudio.Services.Content.Changelog", "CHANGELOG.md")
    add_asset("Microsoft.VisualStudio.Services.Content.License", "LICENSE")

    icon = str(package.get("icon") or "media/icon.png").lstrip("/")
    if icon:
        add_asset("Microsoft.VisualStudio.Services.Icons.Default", icon)

    assets_xml = "\n".join(assets)
    return f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id={quoteattr(name)} Version={quoteattr(version)} Publisher={quoteattr(publisher)} />
    <DisplayName>{escape(display_name)}</DisplayName>
    <Description xml:space="preserve">{escape(description)}</Description>
    <Tags>{escape(tags)}</Tags>
    <Categories>{escape(categories)}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value={quoteattr(engine)} />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value={quoteattr(dependencies)} />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value={quoteattr(extension_pack)} />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
{assets_xml}
  </Assets>
  <Prerequisites>
    <Prerequisite Id="Microsoft.VisualStudio.Component.CoreEditor" Version="[15.0,)" DisplayName="Visual Studio Core Editor" />
  </Prerequisites>
</PackageManifest>
"""


def build_content_types(files):
    suffixes = sorted({Path(name).suffix.lower() for name in files if Path(name).suffix})
    lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    ]
    for suffix in suffixes:
        content_type = CONTENT_TYPES.get(suffix, "application/octet-stream")
        lines.append(
            "  <Default Extension={} ContentType={} />".format(
                quoteattr(suffix),
                quoteattr(content_type),
            )
        )
    if ".vsixmanifest" not in suffixes:
        lines.append('  <Default Extension=".vsixmanifest" ContentType="text/xml" />')
    for name in files:
        if not Path(name).suffix:
            lines.append(
                "  <Override PartName={} ContentType=\"text/plain\" />".format(
                    quoteattr("/extension/" + name)
                )
            )
    lines.append("</Types>")
    return "\n".join(lines) + "\n"


def build(output):
    package_path = ROOT / "package.json"
    if not package_path.is_file():
        raise SystemExit(f"package.json not found: {package_path}")

    if write_icon is not None:
        try:
            write_icon(ROOT / "media" / "icon.png")
        except Exception as error:
            print(f"warning: could not generate media/icon.png: {error}")

    package = json.loads(package_path.read_text(encoding="utf-8"))
    files = collect_files()
    if "package.json" not in files:
        raise SystemExit("internal error: package.json was excluded from the package")

    manifest = build_manifest(package, set(files))
    content_types = build_content_types(files)

    destination = Path(output)
    if not destination.is_absolute():
        destination = ROOT / destination
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        destination.unlink()

    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", content_types)
        archive.writestr("extension.vsixmanifest", manifest)
        for relative in files:
            archive.write(ROOT / relative, "extension/" + relative)

    with zipfile.ZipFile(destination, "r") as archive:
        broken = archive.testzip()
        if broken:
            raise SystemExit(f"corrupt VSIX entry: {broken}")
        names = set(archive.namelist())

    for required in ("[Content_Types].xml", "extension.vsixmanifest", "extension/package.json"):
        if required not in names:
            raise SystemExit(f"missing required VSIX entry: {required}")

    digest = hashlib.sha256(destination.read_bytes()).hexdigest()
    print(f"Built: {destination}")
    print(f"Files: {len(files)} extension files")
    print(f"Size:  {destination.stat().st_size} bytes")
    print(f"SHA256: {digest}")
    print("")
    print("Install with:")
    print(f"  code --install-extension {destination}")
    return 0


def main():
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    default_name = f"{package.get('name', 'extension')}-{package.get('version', '0.0.0')}.vsix"
    parser = argparse.ArgumentParser(description="Build the SVNC extension as a VSIX")
    parser.add_argument("-o", "--output", default=default_name, help="output .vsix path")
    args = parser.parse_args()
    return build(args.output)


if __name__ == "__main__":
    raise SystemExit(main())
