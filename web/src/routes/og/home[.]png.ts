import { createFileRoute } from "@tanstack/react-router";
import { ogImage } from "@/lib/og";
import { siteDescription, siteTagline } from "@/lib/shared";

export const Route = createFileRoute("/og/home.png")({
  server: {
    handlers: { GET: () => ogImage(siteTagline, siteDescription) },
  },
});
