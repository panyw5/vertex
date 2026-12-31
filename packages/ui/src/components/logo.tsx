import { ComponentProps, createUniqueId } from "solid-js"

// Vertex mark: a three-focus lemniscate |z^3 - i| = 1.35 whose centroid (the
// orange vertex) is joined to the two upper foci. Source:
// vertex-icons/lemniscate/generate.py. Gradient ids are made unique per
// instance so several marks can share one document.
const PETAL =
  "M85.3 41.9 86.6 40.6 88.0 39.2 89.2 37.8 90.4 36.2 91.4 34.6 92.3 32.9 93.0 31.2 93.5 29.4 93.8 27.6 94.0 25.9 94.0 24.1 93.7 22.4 93.3 20.8 92.7 19.2 92.0 17.6 91.0 16.2 90.0 14.9 88.7 13.8 87.3 12.7 85.9 11.8 84.3 11.0 82.6 10.4 80.8 10.0 78.9 9.8 77.0 9.7 75.1 9.8 73.2 10.0 71.3 10.3 69.4 10.8 67.6 11.3 65.9 11.9 64.3 12.5 62.8 13.1 61.4 13.6 60.1 14.1 58.9 14.5 57.7 14.9 56.6 15.2 55.6 15.5 54.6 15.7 53.6 15.9 52.7 16.0 51.8 16.1 50.9 16.2 50.0 16.2 49.1 16.2 48.2 16.1 47.3 16.0 46.4 15.9 45.4 15.7 44.4 15.5 43.4 15.2 42.3 14.9 41.1 14.5 39.9 14.1 38.6 13.6 37.2 13.1 35.7 12.5 34.1 11.9 32.4 11.3 30.6 10.8 28.7 10.3 26.8 10.0 24.9 9.8 23.0 9.7 21.1 9.8 19.2 10.0 17.4 10.4 15.7 11.0 14.1 11.8 12.7 12.7 11.3 13.8 10.1 14.9 9.0 16.2 8.0 17.6 7.3 19.2 6.7 20.8 6.3 22.4 6.0 24.1 6.0 25.9 6.2 27.6 6.5 29.4 7.0 31.2 7.7 32.9 8.6 34.6 9.6 36.2 10.8 37.8 12.0 39.2 13.4 40.6 14.7 41.9 16.1 43.1 17.4 44.2 18.6 45.2 19.8 46.1 20.9 47.0 21.8 47.9 22.7 48.7 23.6 49.5 24.3 50.2 25.0 51.0 25.7 51.7 26.2 52.5 26.8 53.2 27.3 54.0 27.8 54.7 28.2 55.5 28.6 56.3 29.0 57.2 29.3 58.0 29.6 59.0 29.9 59.9 30.2 61.0 30.5 62.1 30.7 63.3 31.0 64.5 31.2 65.9 31.4 67.4 31.7 69.0 32.0 70.7 32.4 72.4 32.8 74.2 33.3 76.1 34.0 77.9 34.7 79.7 35.6 81.4 36.6 83.0 37.8 84.5 39.0 85.8 40.4 87.0 41.9 88.0 43.4 88.8 45.0 89.5 46.6 90.0 48.3 90.2 50.0 90.3 51.7 90.2 53.4 90.0 55.0 89.5 56.6 88.8 58.1 88.0 59.6 87.0 61.0 85.8 62.2 84.5 63.4 83.0 64.4 81.4 65.3 79.7 66.0 77.9 66.7 76.1 67.2 74.2 67.6 72.4 68.0 70.7 68.3 69.0 68.5 67.4 68.8 65.9 69.0 64.5 69.3 63.3 69.5 62.1 69.8 61.0 70.1 59.9 70.4 59.0 70.7 58.0 71.0 57.2 71.4 56.3 71.8 55.5 72.2 54.7 72.7 54.0 73.2 53.2 73.8 52.5 74.3 51.7 75.0 51.0 75.7 50.2 76.4 49.5 77.3 48.7 78.2 47.9 79.2 47.0 80.2 46.1 81.4 45.2 82.6 44.2 83.9 43.1Z"

function VertexGlyph(
  props: Pick<ComponentProps<"svg">, "ref" | "class" | "x" | "y" | "width" | "height"> & { component: string },
) {
  const id = createUniqueId()
  const ref = (name: string) => `url(#vx-${name}-${id})`
  return (
    <svg
      ref={props.ref}
      x={props.x}
      y={props.y}
      width={props.width}
      height={props.height}
      data-component={props.component}
      classList={{ [props.class ?? ""]: !!props.class }}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={`vx-accent-${id}`} x2="0.25" y2="1">
          <stop stop-color="#ff974a" />
          <stop offset="1" stop-color="#f45f13" />
        </linearGradient>
        <linearGradient id={`vx-petal-${id}`} x2="0.3" y2="1">
          <stop stop-color="#5a5c65" />
          <stop offset="1" stop-color="#43454d" />
        </linearGradient>
      </defs>
      <path d={PETAL} fill={ref("petal")} stroke="#2a2b31" stroke-width="2.6" stroke-linejoin="round" />
      <path
        d="M56.63 38.05 76.2 26.75M43.37 38.05 23.8 26.75"
        stroke="#f7f7f9"
        stroke-width="3.4"
        stroke-linecap="round"
      />
      <g stroke="#f7f7f9" stroke-width="2.4">
        <circle cx="81.56" cy="23.66" r="6.2" />
        <circle cx="18.44" cy="23.66" r="6.2" />
        <circle cx="50" cy="78.32" r="6.2" />
      </g>
      <g fill="#f7f7f9">
        <circle cx="81.56" cy="23.66" r="2.6" />
        <circle cx="18.44" cy="23.66" r="2.6" />
        <circle cx="50" cy="78.32" r="2.6" />
      </g>
      <circle cx="50" cy="41.88" r="7.65" stroke={ref("accent")} stroke-width="2.8" />
      <circle cx="50" cy="41.88" r="3.83" fill={ref("accent")} />
    </svg>
  )
}

export const Mark = (props: { class?: string }) => <VertexGlyph component="logo-mark" class={props.class} />

export const Splash = (props: Pick<ComponentProps<"svg">, "ref" | "class">) => (
  <VertexGlyph component="logo-splash" ref={props.ref} class={props.class} />
)

// Wordmark: the mark followed by "Vertex". Keeps the old 234x42 box so existing
// width classes (home page, error page) still size it the same way.
export const Logo = (props: { class?: string }) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 234 42"
      fill="none"
      classList={{ [props.class ?? ""]: !!props.class }}
    >
      <VertexGlyph component="logo-wordmark-mark" x="0" y="0" width="42" height="42" />
      <text
        x="54"
        y="33"
        fill="var(--icon-strong-base)"
        font-family="ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif"
        font-size="34"
        font-weight="600"
        letter-spacing="1"
      >
        Vertex
      </text>
    </svg>
  )
}
