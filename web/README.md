# Habi web

The Habi homepage and developer docs. The site lives in the Habi repository but has its own dependencies and build.

## Local development

Use Node.js 24 and Bun. From the repository root:

```sh
cd web
bun install
bun run dev
```

Run `bun run build` to export the static site into `.output/public`. Run `bun run start` to serve that export locally.

## Website plan

1. Start with the homepage and the searchable Fumadocs quickstart.
2. Expand the docs with agent setup, keyboard shortcuts, permissions, delegation, troubleshooting, and contribution instructions.
3. Show the real terminal interface and link to the local quickstart.

### Landing page motion

Keep the palette black and white, with amber only in the shared gradient. Use [Sarthak’s coding-agent refresh](https://designeer.xyz/finds/msarthak29-2122150994897518721) and [Muddasir’s scroll-motion study](https://designeer.xyz/finds/hussain-mu20778-2118589523240366163) as references. Keep the headline and quickstart link on a solid surface and give the terminal preview its own space for motion.

The hero uses [Paper Shaders’ Grain Gradient](https://shaders.paper.design/grain-gradient) behind a screenshot of the real Habi terminal. The locally hosted workflow video is a silent, compressed excerpt from [Mixkit’s white ink footage](https://mixkit.co/free-stock-video/over-a-black-liquid-background-a-stream-of-pristine-white-99929/) under the Mixkit Stock Video Free License. See [landing page design engineering](LANDING-DESIGN.md) for motion behavior and checks.

## Deployment plan

The hosting budget is $0. Use Vercel's free plan for personal, non-commercial projects and its included `vercel.app` address. Import the Habi repository into a personal Vercel project and set its Root Directory to `web` when it is ready to publish. The repository configuration deploys only the static output, including the search index. The demo will use local fixtures so it needs no inference API, database, or server function.

Before launch, check the homepage, a direct link to the quickstart, and a docs search on a preview deployment. If the free plan stops meeting the site's needs, evaluate Cloudflare's free static hosting before adding any paid service.
