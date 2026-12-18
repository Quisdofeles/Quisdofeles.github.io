// Every module in ./list/ (one file each, default export = ModuleDef), collected at build time.
import type { ModuleDef } from "./types";

const files = import.meta.glob<{ default: ModuleDef }>("./list/*.ts", { eager: true });

export const MODULES: ModuleDef[] = Object.values(files)
  .map((m) => m.default)
  .sort((a, b) => a.order - b.order);

export const findModule = (id: string) => MODULES.find((m) => m.id === id);
