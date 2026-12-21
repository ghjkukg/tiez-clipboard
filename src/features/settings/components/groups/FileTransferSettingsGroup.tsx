import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { withNativeDialog } from "../../../../shared/lib/focus";
import { ChevronDown, ChevronRight, HelpCircle } from "lucide-react";
import { motion } from "framer-motion";
import { QRCodeCanvas } from "qrcode.react";
import { buildPairingUrl } from "../../../file-transfer/utils/transferHelpers";
import { parsePort, reportSettingError, runSettingInvoke } from "../../utils/settingError";

interface FileTransferSettingsGroupProps {
    t: (key: string) => string;
    collapsed: boolean;
    onToggle: () => void;
    fileServerEnabled: boolean;
    setFileServerEnabled: (val: boolean) => void;
    fileServerPort: string;
    setFileServerPort: (val: string) => void;
    applyFileServerPort: (portStr: string) => void;
    localIp: string;
    availableIps?: string[];
    setLocalIp?: (val: string) => void;
    actualPort: string;
    accessToken: string;
    lanKey: string;
    fileTransferAutoOpen: boolean;
    setFileTransferAutoOpen: (val: boolean) => void;
    showAutoCloseHint: boolean;
    setShowAutoCloseHint: (val: boolean) => void;
    fileServerAutoClose: boolean;
    setFileServerAutoClose: (val: boolean) => void;
    fileTransferAutoCopy: boolean;
    setFileTransferAutoCopy: (val: boolean) => void;
    onOpenChat?: () => void;
    fileTransferPath: string;
    saveSetting: (key: string, val: string) => void;
    fetchEffectiveTransferPath: () => void;
}

const FileTransferSettingsGroup = ({
    t,
    collapsed,
    onToggle,
    fileServerEnabled,
    setFileServerEnabled,
    fileServerPort,
    setFileServerPort,
    applyFileServerPort,
    localIp,
    availableIps,
    setLocalIp,
    actualPort,
    accessToken,
    lanKey,
    fileTransferAutoOpen,
    setFileTransferAutoOpen,
    showAutoCloseHint,
    setShowAutoCloseHint,
    fileServerAutoClose,
    setFileServerAutoClose,
    fileTransferAutoCopy,
    setFileTransferAutoCopy,
    onOpenChat,
    fileTransferPath,
    saveSetting,
    fetchEffectiveTransferPath
}: FileTransferSettingsGroupProps) => (
    <div className={`settings-group ${collapsed ? 'collapsed' : ''}`}>
        <button type="button" className="group-header" aria-expanded={!collapsed} onClick={onToggle}>
            <h3>{t('file_transfer')}</h3>
            {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
        </button>
        {!collapsed && (
            <div className="group-content">
                <div className="setting-item">
                    <div className="item-label-group">
                        <span className="item-label">{t('enable_file_server')}</span>
                    </div>
                    <label className="switch">
                        <input
                            className="cb"
                            type="checkbox"
                            checked={fileServerEnabled}
                            onChange={(e) => {
                                const val = e.target.checked;
                                // Number("") is 0 and Number("99999") is an
                                // integer: both used to reach the backend.
                                const port = parsePort(fileServerPort);
                                if (val && port === null) {
                                    reportSettingError(t, t('port_invalid'), "settings_apply_failed");
                                    return;
                                }
                                setFileServerEnabled(val);
                                invoke("toggle_file_server", {
                                    enabled: val,
                                    port: port ?? undefined
                                }).catch((error) => {
                                    setFileServerEnabled(!val);
                                    reportSettingError(t, error, "settings_apply_failed");
                                });
                            }}
                        />
                        <div className="toggle"><div className="left" /><div className="right" /></div>
                    </label>
                </div>

                {fileServerEnabled && (
                    <>
                        <div className="setting-item">
                            <div className="item-label-group"><span className="item-label">{t('file_server_port')}</span></div>
                            <input
                                className="search-input settings-field settings-field--sm settings-field--numeric"
                                value={fileServerPort}
                                inputMode="numeric"
                                onChange={e => { setFileServerPort(e.target.value); }}
                                onBlur={() => applyFileServerPort(fileServerPort)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                        e.preventDefault();
                                        applyFileServerPort(fileServerPort);
                                    }
                                }}
                                placeholder="28462"
                            />
                        </div>
                        <div className="setting-item">
                            <div className="item-label-group"><span className="item-label">{t('local_ip')}</span></div>
                            <div className="data-panel settings-address-panel">
                                {availableIps && availableIps.length > 1 && setLocalIp ? (
                                    <select
                                        className="settings-address-select"
                                        value={localIp}
                                        onChange={(e) => {
                                            const newIp = e.target.value;
                                            const previousIp = localIp;
                                            setLocalIp(newIp);
                                            runSettingInvoke(t, invoke("set_display_ip", { ip: newIp }), () => setLocalIp(previousIp), "settings_apply_failed");
                                        }}
                                    >
                                        {availableIps.map(ip => (
                                            <option key={ip} value={ip}>{ip}</option>
                                        ))}
                                    </select>
                                ) : (
                                    <span>{localIp || t('not_set')}</span>
                                )}
                            </div>
                        </div>
                        <div className="setting-item">
                            <div className="item-label-group">
                                <span className="item-label">{t('file_transfer_auto_open')}</span>
                                <span className="hint">{t('file_transfer_auto_open_hint')}</span>
                            </div>
                            <label className="switch">
                                <input
                                    className="cb"
                                    type="checkbox"
                                    checked={fileTransferAutoOpen}
                                    onChange={(e) => {
                                        const val = e.target.checked;
                                        setFileTransferAutoOpen(val);
                                    }}
                                />
                                <div className="toggle"><div className="left" /><div className="right" /></div>
                            </label>
                        </div>
                        <div className="setting-item">
                            <div className="item-label-group">
                                <div className="item-label-row">
                                    <span className="item-label">{t('file_server_auto_close')}</span>
                                    <button
                                        type="button"
                                        onClick={() => setShowAutoCloseHint(!showAutoCloseHint)}
                                        className="hint-icon-btn"
                                        aria-expanded={showAutoCloseHint}
                                        aria-label={t('auto_close_hint')}
                                    >
                                        <HelpCircle size={13} />
                                    </button>
                                </div>
                            </div>
                            {showAutoCloseHint && (
                                <div className="setting-hint-panel">
                                    <span className="hint">{t('auto_close_hint')}</span>
                                </div>
                            )}
                            <label className="switch">
                                <input
                                    className="cb"
                                    type="checkbox"
                                    checked={fileServerAutoClose}
                                    onChange={(e) => {
                                        const val = e.target.checked;
                                        setFileServerAutoClose(val);
                                    }}
                                />
                                <div className="toggle"><div className="left" /><div className="right" /></div>
                            </label>
                        </div>
                        <div className="setting-item">
                            <div className="item-label-group">
                                <span className="item-label">{t('file_transfer_auto_copy')}</span>
                                <span className="hint">{t('file_transfer_auto_copy_hint')}</span>
                            </div>
                            <label className="switch">
                                <input
                                    className="cb"
                                    type="checkbox"
                                    checked={fileTransferAutoCopy}
                                    onChange={(e) => {
                                        const val = e.target.checked;
                                        setFileTransferAutoCopy(val);
                                    }}
                                />
                                <div className="toggle"><div className="left" /><div className="right" /></div>
                            </label>
                        </div>

                        {localIp && actualPort && accessToken && (
                            <motion.div
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: 'auto', opacity: 1 }}
                                style={{ overflow: 'hidden', paddingBottom: '10px' }}
                            >
                                <div className="file-transfer-panel">
                                    <div className="qr-container">
                                        <QRCodeCanvas
                                            value={buildPairingUrl(localIp, actualPort, accessToken, lanKey)}
                                            size={90}
                                        />
                                        <div className="qr-label">{t('scan_me')}</div>
                                    </div>
                                    <div className="transfer-info">
                                        <div className="transfer-info-head">
                                            <div className="scan-title">{t('scan_to_send')}</div>
                                            <button
                                                type="button"
                                                className="open-browser-btn"
                                                onClick={() => {
                                                    if (onOpenChat) onOpenChat();
                                                }}
                                            >
                                                {t('open_page')}
                                            </button>
                                        </div>
                                        <div className="info-row">
                                            <span className="info-label">{t('status')}</span>
                                            <span className="status-online">{t('online')}</span>
                                        </div>
                                        <div className="info-row">
                                            <span className="info-label">{t('host')}</span>
                                            <span className="info-value">{localIp}</span>
                                        </div>
                                        <div className="info-row">
                                            <span className="info-label">{t('port')}</span>
                                            <span className="info-value">{actualPort}</span>
                                        </div>
                                    </div>
                                </div>
                            </motion.div>
                        )}

                        <div className="setting-item column">
                            <div className="setting-item-heading">
                                <div className="item-label-group">
                                    <span className="item-label">{t('custom_save_path')}</span>
                                </div>
                                <button
                                    type="button"
                                    className="settings-action-button settings-action-button--small"
                                    onClick={async () => {
                                        try {
                                            const selected = await withNativeDialog(
                                                () => open({ directory: true, multiple: false }),
                                                "settings:file-transfer-path"
                                            );
                                            if (selected) {
                                                saveSetting('file_transfer_path', selected as string);
                                                // saveSetting is fire-and-forget;
                                                // re-read a few times so a slow
                                                // save doesn't leave the old path
                                                // on screen.
                                                setTimeout(fetchEffectiveTransferPath, 100);
                                                setTimeout(fetchEffectiveTransferPath, 600);
                                            }
                                        } catch (e) { reportSettingError(t, e, "open_failed"); }
                                    }}
                                >
                                    {t('choose_path')}
                                </button>
                            </div>
                            <div
                                className="data-panel settings-path-panel"
                                onClick={async () => {
                                    let path = fileTransferPath;
                                    if (!path) {
                                        try {
                                            path = await invoke<string>("get_active_file_transfer_path");
                                        } catch (e) { reportSettingError(t, e, "open_failed"); }
                                    }
                                    if (path) {
                                        runSettingInvoke(t, invoke("open_folder", { path }), undefined, "open_failed");
                                    }
                                }}
                                title={fileTransferPath || t('not_set')}
                            >
                                {fileTransferPath ? fileTransferPath : t('not_set')}
                            </div>
                        </div>
                    </>
                )}
            </div>
        )}
    </div>
);

export default FileTransferSettingsGroup;
