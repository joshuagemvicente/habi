import { generateOGImage } from "fumadocs-ui/og/takumi";
import { HabiMark } from "@/components/habi-mark";

/** A link preview card in the site's monochrome. PNG: some apps do not show WebP previews. */
export const ogImage = (title: string, description?: string) =>
  generateOGImage({
    title,
    description,
    site: "habi",
    icon: <HabiMark size={64} color="white" />,
    primaryColor: "rgba(255,255,255,0.25)",
    primaryTextColor: "white",
    format: "png",
  });
