import { invoke } from "@tauri-apps/api/core";
import { createIconCache } from "./iconCache";

const sourceAppIcons = createIconCache(
  (executablePath) => invoke<string | null>("get_executable_icon", { executablePath }),
  "source app icon"
);

export const peekSourceAppIcon = sourceAppIcons.peek;
export const getSourceAppIcon = sourceAppIcons.get;
