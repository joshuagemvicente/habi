#!/usr/bin/env bun
// Loads React's production build (faster than the development one), then starts habi (main.tsx).
// NODE_ENV is set only while React loads: the agents habi starts inherit the environment, and
// NODE_ENV=production there would make their `npm install` skip dev dependencies.
// No static imports here or React would load first, whatever this file sets.
const before = process.env.NODE_ENV;
process.env.NODE_ENV = "production";
require("react");
const { jsx } = require("react/jsx-runtime");
// Outside habi's own folder Bun compiles JSX to jsxDEV calls, which the production build leaves undefined.
require("react/jsx-dev-runtime").jsxDEV ??= jsx;
// OpenTUI's own dependency, so it is looked up from there.
const from = { paths: [require.resolve("@opentui/react")] };
require(require.resolve("react-reconciler", from));
require(require.resolve("react-reconciler/constants", from));
if (before === undefined) delete process.env.NODE_ENV;
else process.env.NODE_ENV = before;

await import("./main");

export {};
