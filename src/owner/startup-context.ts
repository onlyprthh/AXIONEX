import { createContext } from "react";

export const StartupPhaseContext = createContext<((phase: string | null) => void) | null>(null);
