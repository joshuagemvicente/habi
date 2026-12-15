import { ConsolePosition, createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { App } from "./app";

const renderer = await createCliRenderer({
  exitOnCtrlC: false, // App owns quitting so it can stop agent processes first
  consoleOptions: { position: ConsolePosition.BOTTOM, sizePercent: 30 },
});
createRoot(renderer).render(<App />);
