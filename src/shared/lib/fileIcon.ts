import { invoke } from "@tauri-apps/api/core";
import { createIconCache } from "./iconCache";

const fileIcons = createIconCache(
  (filePath) => invoke<string | null>("get_file_icon", { filePath }),
  "file icon"
);

export const peekFileIcon = fileIcons.peek;
export const getFileIcon = fileIcons.get;
