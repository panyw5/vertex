# Vertex logo.
# Petal: three-focus polynomial lemniscate |z^3 - i| = K; its foci are the cube roots of i.
# Dots: the three foci pulled in to radius RHO (their centroid stays at the origin), plus
# the orange centroid. Band: the soft level set
#     sum_j w_j exp(-|z - c_j|^2 / SIGMA^2) = T
# of Gaussian bumps on the two upper dots and the centroid. The centre weight is tuned so
# every dot gets the same clearance PAD. The band is then smoothly intersected with the
# petal shrunk inward by OFFSET, so its upper edge runs parallel to the petal:
#     band = { smin(d_petal - OFFSET, d_blob + GROW) > 0 }
# with d_* signed distances (positive inside) and smin a soft minimum of width BLEND.
# Both closed curves are traced, resampled by arc length and drawn as Catmull-Rom cubics.
# Usage: python3 generate.py [RHO=0.85 SIGMA=0.5 PAD=0.09 OFFSET=0.17 GROW=0.12 OUT=dir]
import cmath, math, pathlib, sys

K = 1.35
RHO = 0.85
SIGMA = 0.5
PAD = 0.09
OFFSET = 0.17
GROW = 0.12
BLEND = 0.05
R_DOT, R_CENTRE, R_RING, R_RING_DOT = 0.1326, 0.1848, 0.17, 0.0714  # math units
out = pathlib.Path(__file__).parent
for arg in sys.argv[1:]:
    key, value = arg.split("=")
    if key == "OUT":
        out = pathlib.Path(value)
    else:
        globals()[key] = float(value)

foci = [RHO * cmath.exp(1j * a) for a in (math.pi / 6, 5 * math.pi / 6, -math.pi / 2)]
held = [(foci[0], R_DOT), (foci[1], R_DOT), (0j, R_CENTRE)]  # dots inside the band


def petal_points(n=720):
    # Polar form of |z^3 - i| = K: r^3 = sin 3φ + sqrt(sin^2 3φ + K^2 - 1).
    pts = []
    for j in range(n):
        p = 2 * math.pi * j / n
        s = math.sin(3 * p)
        pts.append(cmath.rect((s + math.sqrt(s * s + K * K - 1)) ** (1 / 3), p))
    return pts


def bumps(z, wc):
    return sum(w * math.exp(-abs(z - c) ** 2 / SIGMA ** 2) for (c, _), w in zip(held, (1, 1, wc)))


def level_for(c, r, wc):
    # Largest T that keeps the circle of radius r + PAD around c inside the band.
    return min(bumps(c + (r + PAD) * cmath.exp(2j * math.pi * k / 360), wc) for k in range(360))


def tune():
    # Bisect the centre weight until the orange dot and the white dots need the same T.
    lo, hi = 0.2, 5.0
    for _ in range(50):
        wc = (lo + hi) / 2
        white, orange = level_for(*held[0], wc), level_for(*held[2], wc)
        lo, hi = (wc, hi) if orange < white else (lo, wc)
    return wc, min(white, orange)


def trace(g, x0, x1, y0, y1, n):
    # Marching squares for the zero set of g (negative inside); returns the longest loop.
    hx, hy = (x1 - x0) / n, (y1 - y0) / n
    v = [[g(complex(x0 + i * hx, y0 + j * hy)) for i in range(n + 1)] for j in range(n + 1)]
    links = {}
    for j in range(n):
        for i in range(n):
            cs = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
            es = [tuple(sorted((cs[k], cs[(k + 1) % 4]))) for k in range(4)
                  if (v[cs[k][1]][cs[k][0]] < 0) != (v[cs[(k + 1) % 4][1]][cs[(k + 1) % 4][0]] < 0)]
            if len(es) == 4:  # saddle: pair edges by the sign at the cell centre
                mid = g(complex(x0 + (i + 0.5) * hx, y0 + (j + 0.5) * hy)) < 0
                pairs = [(es[0], es[1]), (es[2], es[3])] if mid == (v[j][i] < 0) else [(es[3], es[0]), (es[1], es[2])]
            else:
                pairs = [tuple(es)] if es else []
            for a, b in pairs:
                links.setdefault(a, []).append(b)
                links.setdefault(b, []).append(a)

    def point(e):
        (i1, j1), (i2, j2) = e
        f1, f2 = v[j1][i1], v[j2][i2]
        t = f1 / (f1 - f2)
        return complex(x0 + (i1 + t * (i2 - i1)) * hx, y0 + (j1 + t * (j2 - j1)) * hy)

    seen, loops = set(), []
    for start in links:
        if start in seen:
            continue
        loop, prev, cur = [], None, start
        while cur not in seen:
            seen.add(cur)
            loop.append(point(cur))
            nxt = [e for e in links[cur] if e != prev and e not in seen]
            prev, cur = cur, (nxt[0] if nxt else start)
        loops.append(loop)
    return max(loops, key=len)


def resample(pts, n):
    # n points evenly spaced by arc length along a closed polyline.
    seg = [abs(pts[(k + 1) % len(pts)] - pts[k]) for k in range(len(pts))]
    total, res, k, acc = sum(seg), [], 0, 0.0
    for m in range(n):
        target = total * m / n
        while acc + seg[k] < target:
            acc += seg[k]
            k += 1
        t = (target - acc) / seg[k]
        res.append(pts[k] + t * (pts[(k + 1) % len(pts)] - pts[k]))
    return res


def signed(poly, inside):
    return lambda z: (1 if inside(z) else -1) * min(abs(z - q) for q in poly)


def smin(a, b, k):
    return -k * math.log(math.exp(-a / k) + math.exp(-b / k))


petal = resample(petal_points(), 120)
wc, T = tune()
blob = resample(trace(lambda z: T - bumps(z, wc), -1.4, 1.4, -0.9, 1.9, 280), 160)
d_petal = signed(resample(petal_points(), 360), lambda z: abs(z ** 3 - 1j) < K)
d_blob = signed(blob, lambda z: bumps(z, wc) > T)
band = resample(trace(lambda z: -smin(d_petal(z) - OFFSET, d_blob(z) + GROW, BLEND), -1.3, 1.3, -0.6, 1.4, 200), 72)
ys = [p.imag for p in petal]
cy = (max(ys) + min(ys)) / 2
span = max(max(p.real for p in petal) - min(p.real for p in petal), max(ys) - min(ys))

# Report: clearance between each dot and the band edge, and the gap from band to petal edge.
clear = [min(abs(b - c) for b in band) - r for c, r in held]
gap = min(abs(b - p) for b in band for p in resample(petal_points(), 1440))
print("RHO=%g SIGMA=%g PAD=%g OFFSET=%g GROW=%g wc=%.3f T=%.4f clearance=%s petal-gap=%.3f" % (
    RHO, SIGMA, PAD, OFFSET, GROW, wc, T, ",".join("%.3f" % c for c in clear), gap))


def svg(pad):
    s = (100 - 2 * pad) / span
    to = lambda z: complex(50 + s * z.real, 50 - s * (z.imag - cy))  # math y-up -> svg y-down

    def path(q):  # closed Catmull-Rom spline through q as cubic Béziers
        q = [to(z) for z in q]
        n = len(q)
        d = "M%.2f %.2f" % (q[0].real, q[0].imag)
        for k in range(n):
            p0, p1, p2, p3 = q[k - 1], q[k], q[(k + 1) % n], q[(k + 2) % n]
            a, b = p1 + (p2 - p0) / 6, p2 - (p3 - p1) / 6
            d += "C%.2f %.2f %.2f %.2f %.2f %.2f" % (a.real, a.imag, b.real, b.imag, p2.real, p2.imag)
        return d + "Z"

    return s, path(petal), path(band), to(0j), [to(z) for z in foci]


def write(name, title, bg, ring, pad, petal_fill, fill, lower):
    # ring: dots inside the band; fill: band colour; lower: the lone bottom dot on the petal.
    s, d, b, c, f = svg(pad)
    nodes = "".join('<circle cx="%.2f" cy="%.2f" r="%.2f" fill="%s"/>' % (z.real, z.imag, R_DOT * s, ring) for z in f[:2])
    z = f[2]
    nodes += ('<circle cx="%.2f" cy="%.2f" r="%.2f" fill="none" stroke="%s" stroke-width="2.4"/>'
              '<circle cx="%.2f" cy="%.2f" r="%.2f" fill="%s"/>' % (z.real, z.imag, R_RING * s, lower, z.real, z.imag, R_RING_DOT * s, lower))
    centre = '<circle cx="%.2f" cy="%.2f" r="%.2f" fill="url(#accent)"/>' % (c.real, c.imag, R_CENTRE * s)
    # Tile: warm paper-gray gradient plus faint warm-brown grain from fractal noise.
    back = ('<rect width="100" height="100" rx="22" fill="url(#tile)"/>'
            '<rect width="100" height="100" rx="22" fill="#000" filter="url(#grain)"/>') if bg else ""
    body = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="1024" height="1024">
  <title>{title}</title>
  <defs>
    <linearGradient id="accent" x2="0.25" y2="1"><stop stop-color="#ff974a"/><stop offset="1" stop-color="#f45f13"/></linearGradient>
    <linearGradient id="petal-dark" x2="0.3" y2="1"><stop stop-color="#5a5c65"/><stop offset="1" stop-color="#43454d"/></linearGradient>
    <linearGradient id="petal-light" x2="0.3" y2="1"><stop stop-color="#f2f2f4"/><stop offset="1" stop-color="#d9dadf"/></linearGradient>
    <linearGradient id="tile" x2="1" y2="0.35"><stop stop-color="#f9f7f3"/><stop offset="1" stop-color="#eeebe4"/></linearGradient>
    <filter id="grain" filterUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
      <feTurbulence type="fractalNoise" baseFrequency="5" numOctaves="2" seed="7" stitchTiles="stitch"/>
      <feColorMatrix values="0 0 0 0 0.35  0 0 0 0 0.30  0 0 0 0 0.22  0.36 0 0 0 -0.156"/>
      <feComposite in2="SourceGraphic" operator="in"/>
    </filter>
  </defs>
  {back}
  <path d="{d}" fill="{petal_fill}" stroke="{petal_fill}" stroke-width="2.6" stroke-linejoin="round"/>
  <path d="{b}" fill="{fill}"/>
  {nodes}
  {centre}
</svg>
'''
    (out / name).write_text(body)


write("vertex-lemniscate-app.svg", "Vertex — Lemniscate (app icon)", True, "#f7f7f9", 10, "url(#petal-dark)", "#8b8d97", "#f7f7f9")
write("vertex-lemniscate-mark-light.svg", "Vertex — Lemniscate (mark, light bg)", False, "#f7f7f9", 6, "url(#petal-dark)", "#8b8d97", "#f7f7f9")
write("vertex-lemniscate-mark-dark.svg", "Vertex — Lemniscate (mark, dark bg)", False, "#43454d", 6, "url(#petal-light)", "#9a9ca5", "#43454d")
