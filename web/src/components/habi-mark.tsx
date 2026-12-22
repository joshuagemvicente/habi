const loop =
  "M-4.5 1.5V-7.7A4.5 4.5 0 0 1 4.5-7.7V-7.5M4.5-1.5V7.7A4.5 4.5 0 0 1-4.5 7.7V7.5";

/** The habi knot: two linked loops, in the text's colour. public/favicon.svg is the same drawing. */
export const HabiMark = (props: { size: number; color?: string }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="-14 -14 28 28"
    width={props.size}
    height={props.size}
    fill="none"
    stroke={props.color ?? "currentColor"}
    strokeWidth="3.5"
    aria-hidden="true"
  >
    <path d={loop} transform="rotate(20)" />
    <path d={loop} transform="rotate(110)" />
  </svg>
);
