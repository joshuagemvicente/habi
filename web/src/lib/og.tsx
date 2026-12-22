import { generateOGImage } from "fumadocs-ui/og/takumi";

/** A link preview card in the site's monochrome. PNG: some apps do not show WebP previews. */
export const ogImage = (title: string, description?: string) =>
  generateOGImage({
    title,
    description,
    site: "habi",
    icon: (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="64"
        height="64"
        viewBox="0 0 16 16"
        fill="none"
        stroke="white"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m3 5 3 3-3 3m5 0h5" />
      </svg>
    ),
    primaryColor: "rgba(255,255,255,0.25)",
    primaryTextColor: "white",
    format: "png",
  });
