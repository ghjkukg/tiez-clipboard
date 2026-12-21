import { useCallback, useRef } from "react";
import { failureText } from "../lib/errorMessage";
import { invoke } from "@tauri-apps/api/core";

interface UseAppActionsOptions {
  t: (key: string) => string;
  mqttEnabled: boolean;
  cloudSyncEnabled: boolean;
  openConfirm: (opts: { title: string; message: string; danger?: boolean; confirmLabel?: string; onConfirm: () => void }) => void;
  closeConfirm: () => void;
  pushToast: (msg: string, duration?: number) => number;
  fetchHistory: (reset?: boolean) => Promise<void>;
}

const RESTART_DEBOUNCE_MS = 1200;
// Typing saves per keystroke; a broken backend must not stack a toast per
// character, but the first failure has to be visible (it used to be a
// console line only, so the field looked saved while nothing persisted).
const ERROR_TOAST_DEDUPE_MS = 3000;

export const useAppActions = ({
  t,
  mqttEnabled,
  cloudSyncEnabled,
  openConfirm,
  closeConfirm,
  pushToast,
  fetchHistory
}: UseAppActionsOptions) => {
  const lastErrorToast = useRef<{ message: string; at: number }>({ message: "", at: 0 });
  const reportSaveError = useCallback(
    (err: unknown) => {
      console.error("Setting save failed", err);
      const message = failureText(t("settings_save_failed"), err);
      const now = Date.now();
      if (message === lastErrorToast.current.message && now - lastErrorToast.current.at < ERROR_TOAST_DEDUPE_MS) return;
      lastErrorToast.current = { message, at: now };
      pushToast(message, 4000);
    },
    [pushToast, t]
  );

  // Saves are serialized per service. Fired concurrently (the one-click
  // presets save mode/topic/credentials/enabled back to back, typing saves
  // per keystroke) they could land out of order: an older value overwriting
  // a newer one, or the restart reading the config before the topic save
  // that preceded "enabled" had landed.
  const mqttQueue = useRef<Promise<void>>(Promise.resolve());
  const cloudQueue = useRef<Promise<void>>(Promise.resolve());
  const mqttRestartTimer = useRef<number | null>(null);
  const cloudRestartTimer = useRef<number | null>(null);

  const scheduleRestart = useCallback(
    (
      timer: { current: number | null },
      command: string,
      delay: number
    ) => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = null;
        invoke(command).catch(reportSaveError);
      }, delay);
    },
    [reportSaveError]
  );

  const saveMqtt = useCallback(
    (key: string, value: string) => {
      const run = async () => {
        await invoke("save_setting", { key, value });
        const mqttKeys = [
          "mqtt_mode",
          "mqtt_enabled",
          "mqtt_server",
          "mqtt_port",
          "mqtt_username",
          "mqtt_password",
          "mqtt_topic",
          "mqtt_protocol",
          "mqtt_ws_path",
          "mqtt_client_id"
        ];
        const shouldRestart = (key === "mqtt_enabled" && value === "true") || (mqttKeys.includes(key) && mqttEnabled);
        if (!shouldRestart) return;
        // Typing in a connection field saves on every keystroke. Restart
        // once the user pauses instead of reconnecting per character
        // (brokers may ban an IP after a burst of failed logins); this also
        // lets a protocol change and the port change it brings land together.
        scheduleRestart(mqttRestartTimer, "restart_mqtt_client", key === "mqtt_enabled" ? 0 : RESTART_DEBOUNCE_MS);
      };
      mqttQueue.current = mqttQueue.current.then(run, run).catch(reportSaveError);
      return mqttQueue.current;
    },
    [mqttEnabled, reportSaveError, scheduleRestart]
  );

  const clearHistory = useCallback(() => {
    openConfirm({
      title: t("clear_confirm_title"),
      message: t("clear_confirm_message"),
      danger: true,
      confirmLabel: t("clear_confirm_action"),
      onConfirm: async () => {
        try {
          await invoke("clear_clipboard_history");
          await fetchHistory(true);
        } catch (err) {
          console.error("清空失败", err);
          pushToast(failureText(t("clear_history_failed"), err), 4000);
        }
        closeConfirm();
      }
    });
  }, [closeConfirm, fetchHistory, openConfirm, pushToast, t]);

  const handleResetSettings = useCallback(() => {
    openConfirm({
      title: t("reset_defaults"),
      message: t("reset_confirm"),
      danger: true,
      confirmLabel: t("reset_confirm_action"),
      onConfirm: async () => {
        try {
          await invoke("reset_settings");
          window.location.reload();
        } catch (err) {
          const errorMsg = failureText(t("reset_failed"), err);
          pushToast(errorMsg, 3000);
        }
        closeConfirm();
      }
    });
  }, [closeConfirm, openConfirm, pushToast, t]);

  const saveCloudSync = useCallback(
    (key: string, value: string) => {
      const run = async () => {
        if (key === "cloud_sync_enabled" && value === "false") {
          if (cloudRestartTimer.current !== null) {
            window.clearTimeout(cloudRestartTimer.current);
            cloudRestartTimer.current = null;
          }
          await invoke("stop_cloud_sync_client");
        }
        await invoke("save_setting", { key, value });
        const cloudKeys = [
          "cloud_sync_enabled",
          "cloud_sync_auto",
          "cloud_sync_provider",
          "cloud_sync_server",
          "cloud_sync_api_key",
          "cloud_sync_interval_sec",
          "cloud_sync_snapshot_interval_min",
          "cloud_sync_webdav_url",
          "cloud_sync_webdav_username",
          "cloud_sync_webdav_password",
          "cloud_sync_webdav_base_path",
          "cloud_sync_content_prefs"
        ];
        if (key === "cloud_sync_enabled") {
          if (value !== "false") {
            scheduleRestart(cloudRestartTimer, "restart_cloud_sync_client", 0);
          }
        } else if (cloudKeys.includes(key) && cloudSyncEnabled) {
          // Same pause-debounce as MQTT: content-scope switches and blur
          // saves used to restart the client on every single change.
          scheduleRestart(cloudRestartTimer, "restart_cloud_sync_client", RESTART_DEBOUNCE_MS);
        }
      };
      cloudQueue.current = cloudQueue.current.then(run, run).catch(reportSaveError);
      return cloudQueue.current;
    },
    [cloudSyncEnabled, reportSaveError, scheduleRestart]
  );

  return { saveMqtt, saveCloudSync, clearHistory, handleResetSettings };
};
