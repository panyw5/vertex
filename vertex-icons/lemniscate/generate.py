# Vertex logo: three-focus polynomial lemniscate |z^3 - i| = k.
# Polar form: r^3 = sin(3φ) + sqrt(sin^2(3φ) + k^2 - 1); foci are the cube roots of i,
# whose centroid (origin) is the vertex joining the three legs.
import math, pathlib

K = 1.35
N = 720
out = pathlib.Path(__file__).parent

def curve():
    pts = []
    for j in range(N):
        p = 2 * math.pi * j / N
        s = math.sin(3 * p)
        r = (s + math.sqrt(s * s + K * K - 1)) ** (1 / 3)
        pts.append((r * math.cos(p), r * math.sin(p)))
    return pts

pts = curve()
foci = [(math.cos(a), math.sin(a)) for a in (math.pi / 6, 5 * math.pi / 6, 3 * math.pi / 2)]
xs, ys = [p[0] for p in pts], [p[1] for p in pts]
cy = (max(ys) + min(ys)) / 2
span = max(max(xs) - min(xs), max(ys) - min(ys))

def svg(size, pad):
    s = (100 - 2 * pad) / span
    to = lambda x, y: (50 + s * x, 50 - s * (y - cy))  # math y-up -> svg y-down
    d = "M" + " L".join("%.2f %.2f" % to(*p) for p in pts) + " Z"
    c = to(0, 0)
    f = [to(*p) for p in foci]
    return s, d, c, f

def write(name, title, bg, line, ring, accent, pad, petal):
    s, d, c, f = svg(100, pad)
    rn, rc = 0.17 * s, 0.21 * s  # outer node / centre node ring radii
    def seg(a, ra, b, rb):  # line from node a to node b, trimmed to the ring edges
        dx, dy = b[0] - a[0], b[1] - a[1]
        L = math.hypot(dx, dy)
        ux, uy = dx / L, dy / L
        return '<line x1="%.2f" y1="%.2f" x2="%.2f" y2="%.2f"/>' % (
            a[0] + ux * ra, a[1] + uy * ra, b[0] - ux * rb, b[1] - uy * rb)
    # centre -> upper-left / upper-right
    legs = seg(c, rc, f[0], rn) + seg(c, rc, f[1], rn)
    nodes = "".join(
        '<circle cx="%.2f" cy="%.2f" r="%.2f" fill="none" stroke="%s" stroke-width="2.4"/>'
        '<circle cx="%.2f" cy="%.2f" r="%.2f" fill="%s"/>' % (x, y, rn, ring, x, y, rn * 0.42, ring)
        for x, y in f)
    centre = ('<circle cx="%.2f" cy="%.2f" r="%.2f" fill="none" stroke="url(#accent)" stroke-width="2.8"/>'
              '<circle cx="%.2f" cy="%.2f" r="%.2f" fill="url(#accent)"/>' % (c[0], c[1], rc, c[0], c[1], rc * 0.5))
    back = ('<rect width="100" height="100" rx="22" fill="url(#graphite)"/>' if bg else "")
    body = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="1024" height="1024">
  <title>{title}</title>
  <defs>
    <linearGradient id="accent" x2="0.25" y2="1"><stop stop-color="#ff974a"/><stop offset="1" stop-color="#f45f13"/></linearGradient>
    <linearGradient id="petal-dark" x2="0.3" y2="1"><stop stop-color="#5a5c65"/><stop offset="1" stop-color="#43454d"/></linearGradient>
    <linearGradient id="petal-light" x2="0.3" y2="1"><stop stop-color="#f2f2f4"/><stop offset="1" stop-color="#d9dadf"/></linearGradient>
    <linearGradient id="graphite" x2="1" y2="0.35"><stop stop-color="#ffffff"/><stop offset="1" stop-color="#f6f6f8"/></linearGradient>
  </defs>
  {back}
  <path d="{d}" fill="{petal}" stroke="{petal}" stroke-width="2.6" stroke-linejoin="round"/>
  <g stroke="{ring}" stroke-width="3.4" stroke-linecap="round">{legs}</g>
  {nodes}
  {centre}
</svg>
'''
    (out / name).write_text(body)

write("vertex-lemniscate-app.svg", "Vertex — Lemniscate (app icon)", True, "#2a2b31", "#f7f7f9", "#f45f13", 10, "url(#petal-dark)")
write("vertex-lemniscate-mark-light.svg", "Vertex — Lemniscate (mark, light bg)", False, "#2a2b31", "#f7f7f9", "#f45f13", 6, "url(#petal-dark)")
write("vertex-lemniscate-mark-dark.svg", "Vertex — Lemniscate (mark, dark bg)", False, "#f7f7f9", "#18191d", "#f45f13", 6, "url(#petal-light)")
