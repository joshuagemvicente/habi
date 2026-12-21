// Provides the resolved Keymap (defaults + settings.keybindings) to all screens and components.
import { createContext, useContext } from "react";
import { defaultKeymap, type Keymap } from "../keys";

export const KeymapContext = createContext<Keymap>(defaultKeymap);

export const useKeymap = (): Keymap => useContext(KeymapContext);
