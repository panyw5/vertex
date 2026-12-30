import { ComponentProps, createUniqueId } from "solid-js"

// Vertex mark: a cone whose apex and rim vertices are joined by edges, with the
// accent vertex in sunset orange. Source: vertex-icons/kiro/center/orange.svg.
// Gradient and filter ids are made unique per instance so several marks can
// share one document.
const RIM =
  "M92 25C92 26.589 90.46 28.186 87.542 29.849C84.624 31.511 80.332 33.248 75.115 34.921C69.899 36.594 63.765 38.195 57.357 39.385C50.949 40.575 44.276 41.335 38.037 41.335C32.302 41.335 26.94 40.684 22.428 39.335C17.915 37.987 14.256 35.939 11.777 33.431C9.297 30.923 8 27.965 8 25"
const CONE = "M50 91 9.818 31 90.59 28Z"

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
        <filter
          id={`vx-shadow-${id}`}
          filterUnits="userSpaceOnUse"
          x="0"
          y="0"
          width="100"
          height="100"
          color-interpolation-filters="sRGB"
        >
          <feGaussianBlur stdDeviation="1.85" />
        </filter>
        <linearGradient id={`vx-graphite-${id}`} x2="1" y2="0.35">
          <stop stop-color="#303137" />
          <stop offset="1" stop-color="#08080a" />
        </linearGradient>
        <linearGradient id={`vx-silver-${id}`} x2="0.8" y2="0.5">
          <stop stop-color="#73747c" />
          <stop offset="1" stop-color="#33343a" />
        </linearGradient>
        <linearGradient id={`vx-inside-${id}`}>
          <stop stop-color="#d3d4da" />
          <stop offset="0.7" stop-color="#fafafb" />
        </linearGradient>
      </defs>
      <path d={CONE} fill="#101014" opacity=".25" filter={ref("shadow")} transform="translate(1.25 2.6)" />
      <path d={CONE} fill={ref("graphite")} />
      <path fill={ref("silver")} d="M50 91 9.818 31 38.037 41.335Z" />
      <path fill={ref("inside")} d="M8 24H92V26H8Z" />
      <g stroke-width="5.4" fill={ref("inside")}>
        <path d={RIM} transform="translate(0 50) scale(1 -1)" stroke="#17181c" />
        <path d={RIM} stroke="#93969f" />
        <path d="M38.037 41.335 50 91" stroke="#93969f" />
      </g>
      <g fill="#93969f">
        <circle cx="8" cy="25" r="6.4" />
        <circle cx="92" cy="25" r="6.4" />
        <circle cx="38.037" cy="41.335" r="7.4" fill={ref("accent")} />
        <circle cx="50" cy="91" r="8" />
      </g>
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
