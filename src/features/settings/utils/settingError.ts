import { emit } from "@tauri-apps/api/event";
import { failureText } from "../../../shared/lib/errorMessage";

type Translate = (key: string) => string;

// Settings save on every keystroke / slider step, so one broken backend
// would otherwise stack a toast per character. Identical failures within
// the window collapse into the first toast.
const DEDUPE_WINDOW_MS = 3000;
let lastMessage = "";
let lastShownAt = 0;

export const shouldShowSettingError = (message: string, now: number): boolean => {
    if (message === lastMessage && now - lastShownAt < DEDUPE_WINDOW_MS) return false;
    lastMessage = message;
    lastShownAt = now;
    return true;
};

/** Toast a failed settings action instead of swallowing it in the console. */
export const reportSettingError = (
    t: Translate,
    error: unknown,
    labelKey = "settings_save_failed"
) => {
    console.error(error);
    const message = failureText(t(labelKey), error);
    if (!shouldShowSettingError(message, Date.now())) return;
    void emit("toast", message).catch(() => undefined);
};

/**
 * Run an optimistic settings invoke: on failure, roll the UI back with
 * `revert` (so a switch never shows a state the backend rejected) and toast.
 */
export const runSettingInvoke = (
    t: Translate,
    promise: Promise<unknown>,
    revert?: () => void,
    labelKey = "settings_save_failed"
) => {
    void promise.catch((error) => {
        revert?.();
        reportSettingError(t, error, labelKey);
    });
};

/** A TCP port as typed in a settings field: integer 1-65535, nothing else. */
export const parsePort = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const port = Number(trimmed);
    return port >= 1 && port <= 65535 ? port : null;
};
