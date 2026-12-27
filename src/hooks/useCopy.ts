import { createContext, useContext } from "react";

/** Copies text to the clipboard and says so in a toast (app.tsx). */
export const CopyContext = createContext<(text: string) => void>(() => {});
export const useCopy = () => useContext(CopyContext);
