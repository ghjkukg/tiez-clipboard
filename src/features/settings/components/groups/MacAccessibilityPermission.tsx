import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ComponentType, ReactNode } from "react";
import { requestMacAccessibility } from "../../../../shared/lib/macAccessibility";
import { reportSettingError } from "../../utils/settingError";

interface LabelWithHintProps {
  label: string;
  hint?: string | ReactNode;
  hintKey: string;
}

interface MacAccessibilityPermissionProps {
  t: (key: string) => string;
  LabelWithHint: ComponentType<LabelWithHintProps>;
}

const MacAccessibilityPermission = ({ t, LabelWithHint }: MacAccessibilityPermissionProps) => {
  const [granted, setGranted] = useState<boolean | null>(null);
  const [checking, setChecking] = useState(false);
  const [binaryPath, setBinaryPath] = useState("");

  const checkedOnce = useRef(false);
  const refresh = useCallback(async () => {
    // Only the first check shows "checking…": the 3s poll used to flip
    // the row between checking/granted/authorize forever.
    if (!checkedOnce.current) setChecking(true);
    try {
      const [ok, path] = await Promise.all([
        invoke<boolean>("check_macos_permissions"),
        invoke<string>("get_macos_accessibility_binary_path")
      ]);
      setGranted(ok);
      setBinaryPath(path);
    } catch {
      setGranted(false);
    } finally {
      checkedOnce.current = true;
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => {
      void refresh();
    }, 3000);

    let disposed = false;
    let disposeFocus: (() => void) | undefined;
    getCurrentWindow()
      .onFocusChanged(({ payload: focused }) => {
        if (focused) void refresh();
      })
      .then((unlisten) => {
        if (disposed) unlisten();
        else disposeFocus = unlisten;
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      window.clearInterval(interval);
      disposeFocus?.();
    };
  }, [refresh]);

  const openSettings = async () => {
    await requestMacAccessibility().catch((error) =>
      reportSettingError(t, error, "accessibility_settings_failed")
    );
  };

  const copyBinaryPath = async () => {
    if (!binaryPath) return;
    try {
      await navigator.clipboard.writeText(binaryPath);
    } catch (error) {
      reportSettingError(t, error, "copy_failed");
    }
  };

  return (
    <div className="setting-item column">
      <div className="setting-item-heading">
        <LabelWithHint
          label={t("accessibility_permission")}
          hint={t("accessibility_permission_hint")}
          hintKey="accessibility_permission"
        />
        {checking ? (
          <span className="settings-permission-state">
            {t("accessibility_permission_checking")}
          </span>
        ) : granted ? (
          <span className="settings-permission-state is-granted">
            {t("accessibility_permission_granted")}
          </span>
        ) : (
          <button
            type="button"
            className="settings-action-button settings-action-button--small"
            onClick={() => {
              void openSettings();
            }}
          >
            {t("accessibility_go_authorize")}
          </button>
        )}
      </div>

      {!checking && !granted && (
        <div className="settings-permission-steps">
          <div>{t("accessibility_permission_steps")}</div>
          {/* A dev build runs from the build folder, so it has to be added by hand. */}
          {import.meta.env.DEV && <div>{t("accessibility_permission_dev_step")}</div>}
          {import.meta.env.DEV && binaryPath && (
            <div className="settings-permission-binary">
              <span>{t("accessibility_permission_binary")}</span>
              <code>{binaryPath}</code>
              <button
                type="button"
                className="settings-link-button"
                onClick={() => {
                  void copyBinaryPath();
                }}
              >
                {t("accessibility_copy_binary")}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default MacAccessibilityPermission;
