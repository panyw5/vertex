# Export the lemniscate Vertex icon into every app, desktop and favicon slot.
# Run generate.py first. Needs rsvg-convert, magick and iconutil on PATH.
import pathlib, re, shutil, subprocess, tempfile

here = pathlib.Path(__file__).parent
root = here.parents[1]
app = (here / "vertex-lemniscate-app.svg").read_text()
inner = re.search(r"<svg[^>]*>(.*)</svg>", app, re.S).group(1)
inner = re.sub(r"<title>.*?</title>", "", inner)
rect = '<rect width="100" height="100" rx="22" fill="url(#graphite)"/>'

def framed(inset, shadow):
    # The 100x100 icon scaled into a 100x100 canvas with `inset` margin on each side,
    # with a hairline edge so the white tile reads on white pages.
    s = (100 - 2 * inset) / 100
    drop = ('<filter id="drop" x="-20%" y="-20%" width="140%" height="140%">'
            '<feDropShadow dx="0" dy="1.2" stdDeviation="1.6" flood-color="#101014" flood-opacity=".22"/></filter>'
            '<rect width="100" height="100" rx="22" fill="#fff" filter="url(#drop)"/>') if shadow else ""
    edge = '<rect x=".25" y=".25" width="99.5" height="99.5" rx="21.75" fill="none" stroke="#dcdde2" stroke-width=".5"/>'
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="1024" height="1024">'
            f'<g transform="translate({inset} {inset}) scale({s})">{drop}{inner}{edge}</g></svg>')

masters = {
    "mac": framed(9.5, True),     # macOS grid: ~81% tile with shadow, like the previous icon
    "win": framed(1.5, False),    # Windows/web: near full bleed
    "square": framed(0, False).replace(rect, '<rect width="100" height="100" fill="url(#graphite)"/>').replace('rx="21.75"', ""),
}
tmp = pathlib.Path(tempfile.mkdtemp())
for k, v in masters.items():
    (tmp / f"{k}.svg").write_text(v)
(here / "vertex-lemniscate-macos.svg").write_text(masters["mac"])

def png(kind, size, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["rsvg-convert", "-w", str(size), "-h", str(size), str(tmp / f"{kind}.svg"), "-o", str(dest)], check=True)

def size_of(p):
    return int(subprocess.run(["magick", "identify", "-format", "%w", str(p)], capture_output=True, text=True, check=True).stdout)

def ico(kind, sizes, dest):
    parts = []
    for n in sizes:
        p = tmp / f"{kind}-{n}.png"
        png(kind, n, p)
        parts.append(str(p))
    subprocess.run(["magick", *parts, str(dest)], check=True)
    print("ico", dest.relative_to(root))

def icns(dest):
    iconset = tmp / "icon.iconset"
    iconset.mkdir(exist_ok=True)
    for n in (16, 32, 128, 256, 512):
        png("mac", n, iconset / f"icon_{n}x{n}.png")
        png("mac", 2 * n, iconset / f"icon_{n}x{n}@2x.png")
    subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(dest)], check=True)
    print("icns", dest.relative_to(root))

def refresh(folder, kind_for):
    # Re-render every existing PNG at its current size; keep file names and sizes.
    for p in sorted(folder.rglob("*.png")):
        kind = kind_for(p)
        png(kind, size_of(p), p)
        print("png", kind, p.relative_to(root))

desk = root / "packages/desktop"
desktop_kind = lambda p: "square" if ("ios" in p.parts or "android" in p.parts) else ("win" if "Logo" in p.name else "mac")
for d in ("icons/prod", "icons/dev", "icons/beta", "resources/icons"):
    refresh(desk / d, desktop_kind)
    icns(desk / d / "icon.icns")
    ico("mac", (256, 128, 64, 48, 32, 24, 16), desk / d / "icon.ico")
refresh(desk / "icons/windows", lambda p: "win")
ico("win", (256, 128, 64, 48, 32, 24, 16), desk / "icons/windows/icon.ico")
shutil.copy(desk / "icons/windows/icon.ico", desk / "resources/icons/windows.ico")

fav = root / "packages/ui/src/assets/favicon"
refresh(fav, lambda p: "win")
for name in ("favicon.ico", "favicon-v3.ico"):
    ico("win", (48, 32, 16), fav / name)
for name in ("favicon.svg", "favicon-v3.svg"):
    (fav / name).write_text(masters["win"].replace('width="1024" height="1024"', 'width="512" height="512"'))
    print("svg", (fav / name).relative_to(root))
