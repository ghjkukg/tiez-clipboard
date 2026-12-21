import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight } from "lucide-react";
import ConfigShareQr from "../ConfigShareQr";
import { SettingSwitch } from "../SettingControls";
import {
    buildMqttConfigQrPayload,
    isMqttConfigQrReady,
} from "../../utils/configQr";
import E2eKeyPanel from "./E2eKeyPanel";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { withNativeDialog } from "../../../../shared/lib/focus";
import { parsePort, runSettingInvoke } from "../../utils/settingError";
import { formatError } from "../../../../shared/lib/errorMessage";
import {
    buildSmsForwarderConfig,
    SMSFORWARDER_RELEASES_URL,
} from "../../utils/smsForwarderExport";

interface LabelWithHintProps {
    label: string;
    hint?: string | ReactNode;
    hintKey: string;
}

interface SyncSettingsGroupProps {
    t: (key: string) => string;
    collapsed: boolean;
    onToggle: () => void;
    LabelWithHint: ComponentType<LabelWithHintProps>;
    mqttEnabled: boolean;
    mqttStatus: "connected" | "disconnected" | "connecting";
    setMqttEnabled: (val: boolean) => void;
    saveMqtt: (key: string, val: string) => void;
    mqttProtocol: string;
    setMqttProtocol: (val: string) => void;
    mqttWsPath: string;
    setMqttWsPath: (val: string) => void;
    mqttServer: string;
    setMqttServer: (val: string) => void;
    mqttPort: string;
    setMqttPort: (val: string) => void;
    mqttUser: string;
    setMqttUser: (val: string) => void;
    mqttPass: string;
    setMqttPass: (val: string) => void;
    mqttTopic: string;
    setMqttTopic: (val: string) => void;
    mqttNotificationEnabled: boolean;
    setMqttNotificationEnabled: (val: boolean) => void;
    e2eKey: string;
    saveE2eKey: (value: string) => Promise<void>;
}

const SyncSettingsGroup = ({
    t,
    collapsed,
    onToggle,
    LabelWithHint,
    mqttEnabled,
    mqttStatus,
    setMqttEnabled,
    saveMqtt,
    mqttProtocol,
    setMqttProtocol,
    mqttWsPath,
    setMqttWsPath,
    mqttServer,
    setMqttServer,
    mqttPort,
    setMqttPort,
    mqttUser,
    setMqttUser,
    mqttPass,
    setMqttPass,
    mqttTopic,
    setMqttTopic,
    mqttNotificationEnabled,
    setMqttNotificationEnabled,
    e2eKey,
    saveE2eKey
}: SyncSettingsGroupProps) => {
    const [syncAutoCopy, setSyncAutoCopy] = useState(false);
    const [smsExportStatus, setSmsExportStatus] = useState("");
    // Default LAN: phone publishes straight to this computer (same Wi-Fi),
    // no third-party broker. An unset mode keeps a custom server working;
    // the old public-broker preset moves to LAN (mirrors the backend).
    const [mqttMode, setMqttMode] = useState<"lan" | "server">("lan");
    const [lanInfo, setLanInfo] = useState<{ ip: string; port: number; running: boolean; error: string | null } | null>(null);
    const [modeNotice, setModeNotice] = useState("");
    const [loadFailed, setLoadFailed] = useState(false);
    // Last port that was actually saved; an invalid edit reverts to it
    // instead of persisting junk the broker restart then chokes on.
    const lastSavedPort = useRef(mqttPort);
    const portEditing = useRef(false);
    useEffect(() => {
        if (!portEditing.current && parsePort(mqttPort) !== null) lastSavedPort.current = mqttPort;
    }, [mqttPort]);
    const refreshLanInfo = useCallback(() => {
        invoke<{ ip: string; port: number; running: boolean; error: string | null }>('get_lan_mqtt_info')
            .then(setLanInfo)
            .catch((error) => {
                console.error(error);
                setLoadFailed(true);
            });
    }, []);
    useEffect(() => {
        invoke<Record<string, string>>('get_settings')
            .then((settings) => {
                setSyncAutoCopy(settings['app.sync_auto_copy'] === 'true');
                const stored = settings['mqtt_mode'];
                if (stored === 'lan' || stored === 'server') {
                    setMqttMode(stored);
                } else {
                    const server = (settings['mqtt_server'] || '').trim();
                    setMqttMode(server && server !== 'broker-cn.emqx.io' ? 'server' : 'lan');
                }
            })
            .catch((error) => {
                console.error(error);
                setLoadFailed(true);
            });
        refreshLanInfo();
        const unlisten = listen<string>('mqtt-lan-error', () => refreshLanInfo());
        return () => { unlisten.then((fn) => fn()); };
    }, [refreshLanInfo]);
    useEffect(() => {
        refreshLanInfo();
        // The LAN broker starts asynchronously after a mode/enable change;
        // one immediate read still shows the old address or error.
        const timer = window.setTimeout(refreshLanInfo, 1500);
        return () => window.clearTimeout(timer);
    }, [mqttMode, mqttEnabled, refreshLanInfo]);
    return (
    <div className={`settings-group ${collapsed ? 'collapsed' : ''}`}>
        <button type="button" className="group-header" aria-expanded={!collapsed} onClick={onToggle}>
            <div className="group-header-title">
                <h3>{t('sync_settings')}</h3>
                {mqttEnabled && (
                    <span
                        className={`settings-status-dot is-${mqttStatus}`}
                        title={t(`mqtt_status_${mqttStatus}`)}
                    />
                )}
            </div>
            {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
        </button>
        {!collapsed && (
            <div className="group-content">
                {loadFailed && (
                    <div className="settings-notice" role="alert"><span>{t('settings_load_failed')}</span></div>
                )}
                <div className="settings-notice settings-notice--action">
                    <span>{t('mqtt_tutorial_hint')}</span>
                    <button
                        type="button"
                        className="settings-action-button settings-action-button--small"
                        onClick={() => {
                            runSettingInvoke(t, invoke("open_content", {
                                id: 0,
                                content: 'https://my.feishu.cn/docx/JFjVdSqaGou5ZDxFGUZczCz2nth?from=from_copylink',
                                contentType: 'url'
                            }), undefined, "open_failed");
                        }}
                    >
                        {t('view_tutorial')}
                    </button>
                </div>
                <div className="setting-item">
                    <LabelWithHint
                        label={t('mqtt_mode')}
                        hint={t('mqtt_mode_hint')}
                        hintKey="mqtt_mode"
                    />
                    <select
                        className="search-input settings-field"
                        value={mqttMode}
                        onChange={(e) => {
                            const mode = e.target.value as "lan" | "server";
                            setMqttMode(mode);
                            saveMqtt('mqtt_mode', mode);
                            setModeNotice(t('mqtt_mode_switch_reexport'));
                            setSmsExportStatus("");
                        }}
                    >
                        <option value="lan">{t('mqtt_mode_lan')}</option>
                        <option value="server">{t('mqtt_mode_server')}</option>
                    </select>
                </div>
                {mqttMode === 'lan' && (
                    <div className="settings-notice">
                        <span>
                            {lanInfo?.error
                                ? `${t('mqtt_lan_error')} ${lanInfo.error}`
                                : lanInfo?.ip
                                    ? `${t('mqtt_lan_address')} ${lanInfo.ip}:${lanInfo.port}。${t('mqtt_lan_firewall_hint')}`
                                    : t('mqtt_lan_no_ip')}
                        </span>
                    </div>
                )}
                {modeNotice && (
                    <div className="settings-notice"><span>{modeNotice}</span></div>
                )}
                <div className="settings-notice settings-notice--action">
                    <span>{mqttMode === 'lan' ? t('mqtt_preset_hint_lan') : t('mqtt_preset_hint')}</span>
                    <button
                        type="button"
                        className="settings-action-button settings-action-button--small"
                        onClick={() => {
                            const topic = mqttTopic.trim() && mqttTopic.trim() !== 'tiez/tiez_test'
                                ? mqttTopic.trim()
                                : `tiez/${crypto.randomUUID().replace(/-/g, '')}`;
                            if (mqttMode === 'lan') {
                                // LAN preset: built-in broker on this computer;
                                // server fields stay as-is for switching back.
                                saveMqtt('mqtt_mode', 'lan');
                                setMqttTopic(topic);
                                saveMqtt('mqtt_topic', topic);
                                setMqttNotificationEnabled(true);
                                saveMqtt('mqtt_notification_enabled', 'true');
                                // Presets must not turn auto-copy on: synced
                                // notifications would overwrite whatever the
                                // user just copied, breaking Ctrl+V.
                                setSyncAutoCopy(false);
                                runSettingInvoke(t, invoke('save_setting', { key: 'app.sync_auto_copy', value: 'false' }));
                                setMqttEnabled(true);
                                saveMqtt('mqtt_enabled', 'true');
                                setModeNotice(t('mqtt_mode_switch_reexport'));
                                refreshLanInfo();
                                return;
                            }
                            // Server preset: public EMQX broker over TLS, a
                            // hard-to-guess topic, sync on, auto-copy off.
                            saveMqtt('mqtt_mode', 'server');
                            setMqttProtocol('mqtts://');
                            saveMqtt('mqtt_protocol', 'mqtts://');
                            runSettingInvoke(t, invoke('save_setting', { key: 'mqtt_ssl', value: 'true' }));
                            setMqttServer('broker-cn.emqx.io');
                            saveMqtt('mqtt_server', 'broker-cn.emqx.io');
                            setMqttPort('8883');
                            saveMqtt('mqtt_port', '8883');
                            setMqttUser('');
                            saveMqtt('mqtt_username', '');
                            setMqttPass('');
                            saveMqtt('mqtt_password', '');
                            setMqttTopic(topic);
                            saveMqtt('mqtt_topic', topic);
                            setMqttNotificationEnabled(true);
                            saveMqtt('mqtt_notification_enabled', 'true');
                            // See LAN preset: auto-copy stays off so synced
                            // text never overwrites the user's clipboard.
                            setSyncAutoCopy(false);
                            runSettingInvoke(t, invoke('save_setting', { key: 'app.sync_auto_copy', value: 'false' }));
                            setMqttEnabled(true);
                            saveMqtt('mqtt_enabled', 'true');
                        }}
                    >
                        {t('mqtt_preset_apply')}
                    </button>
                </div>
                <div className="settings-notice settings-notice--action">
                    <span>{smsExportStatus || t('smsforwarder_export_hint')}</span>
                    <button
                        type="button"
                        className="settings-action-button settings-action-button--small"
                        onClick={async () => {
                            if (mqttMode === 'lan') {
                                if (!lanInfo?.ip || !mqttTopic.trim()) {
                                    setSmsExportStatus(t('smsforwarder_export_need_topic'));
                                    return;
                                }
                            } else if (!mqttServer.trim() || !mqttTopic.trim()) {
                                setSmsExportStatus(t('smsforwarder_export_need_topic'));
                                return;
                            }
                            if (mqttMode === 'server' && parsePort(mqttPort) === null) {
                                setSmsExportStatus(t('port_invalid'));
                                return;
                            }
                            try {
                                const target = await withNativeDialog(
                                    () => saveDialog({
                                        defaultPath: "SmsForwarder.json",
                                        filters: [{ name: "JSON", extensions: ["json"] }],
                                    }),
                                    "settings:smsforwarder-export",
                                );
                                if (!target) return;
                                await invoke("export_text_file", {
                                    targetPath: target,
                                    content: buildSmsForwarderConfig(
                                        mqttMode === 'lan'
                                            ? {
                                                server: lanInfo?.ip ?? '',
                                                port: String(lanInfo?.port ?? 1883),
                                                topic: mqttTopic,
                                                username: '',
                                                password: '',
                                                ssl: false,
                                            }
                                            : {
                                                server: mqttServer,
                                                port: mqttPort,
                                                topic: mqttTopic,
                                                username: mqttUser,
                                                password: mqttPass,
                                                ssl: mqttProtocol === 'mqtts://',
                                            },
                                    ),
                                });
                                setSmsExportStatus(t('smsforwarder_export_done'));
                            } catch (error) {
                                console.error("Failed to export SmsForwarder config", error);
                                setSmsExportStatus(`${t('smsforwarder_export_failed')}：${formatError(error, t)}`);
                            }
                        }}
                    >
                        {t('smsforwarder_export_apply')}
                    </button>
                    <button
                        type="button"
                        className="settings-action-button settings-action-button--small"
                        onClick={() => {
                            runSettingInvoke(t, invoke("open_content", {
                                id: 0,
                                content: SMSFORWARDER_RELEASES_URL,
                                contentType: 'url'
                            }), undefined, "open_failed");
                        }}
                    >
                        {t('smsforwarder_download_apk')}
                    </button>
                </div>
                <div className="setting-item">
                    <div className="item-label-group">
                        <span className="item-label">{t('enable_sync')}</span>
                        {/* The header dot alone doesn't say what its colour means. */}
                        {mqttEnabled && <span className="item-desc">{t(`mqtt_status_${mqttStatus}`)}</span>}
                    </div>
                    <SettingSwitch
                        checked={mqttEnabled}
                        onChange={(e) => {
                            const val = e.target.checked;
                            setMqttEnabled(val);
                            saveMqtt('mqtt_enabled', String(val));
                        }}
                    />
                </div>
                <div className="setting-item">
                    <LabelWithHint
                        label={t('sync_auto_copy')}
                        hint={t('sync_auto_copy_hint')}
                        hintKey="sync_auto_copy"
                    />
                    <SettingSwitch
                        checked={syncAutoCopy}
                        onChange={(e) => {
                            const val = e.target.checked;
                            setSyncAutoCopy(val);
                            runSettingInvoke(t, invoke('save_setting', {
                                key: 'app.sync_auto_copy',
                                value: String(val)
                            }), () => setSyncAutoCopy(!val));
                        }}
                    />
                </div>
                {mqttEnabled && (
                    <>
                        <div className="setting-item is-child">
                            <LabelWithHint
                                label={t('mqtt_notification_enabled')}
                                hint={t('mqtt_notification_enabled_hint')}
                                hintKey="mqtt_notification_enabled"
                            />
                            <SettingSwitch
                                checked={mqttNotificationEnabled}
                                onChange={(e) => {
                                    const val = e.target.checked;
                                    setMqttNotificationEnabled(val);
                                    saveMqtt('mqtt_notification_enabled', String(val));
                                }}
                            />
                        </div>

                        <h4 className="settings-section-title">{t('settings_section_connection')}</h4>
                        {mqttMode === 'server' && (<>
                        <div className="setting-item">
                            <LabelWithHint
                                label={t('mqtt_protocol')}
                                hint={t('mqtt_protocol_hint')}
                                hintKey="mqtt_protocol"
                            />
                            <select
                                className="search-input settings-field"
                                value={mqttProtocol}
                                onChange={e => {
                                    const protocol = e.target.value;
                                    setMqttProtocol(protocol);
                                    saveMqtt('mqtt_protocol', protocol);
                                    runSettingInvoke(t, invoke('save_setting', {
                                        key: 'mqtt_ssl',
                                        value: String(protocol === 'mqtts://' || protocol === 'wss://')
                                    }));
                                    // Auto-update port based on protocol
                                    let defaultPort = '1883';
                                    if (protocol === 'mqtts://') defaultPort = '8883';
                                    else if (protocol === 'ws://') defaultPort = '8083';
                                    else if (protocol === 'wss://') defaultPort = '8084';
                                    setMqttPort(defaultPort);
                                    saveMqtt('mqtt_port', defaultPort);
                                }}
                            >
                                <option value="mqtt://">mqtt://</option>
                                <option value="mqtts://">mqtts://</option>
                                <option value="ws://">ws://</option>
                                <option value="wss://">wss://</option>
                            </select>
                        </div>
                        {(mqttProtocol === 'ws://' || mqttProtocol === 'wss://') && (
                            <div className="setting-item">
                                <div className="item-label-group"><span className="item-label">{t('mqtt_ws_path')}</span></div>
                                <input
                                    className="search-input settings-field"
                                    value={mqttWsPath}
                                    onChange={e => { setMqttWsPath(e.target.value); saveMqtt('mqtt_ws_path', e.target.value); }}
                                    placeholder="/mqtt"
                                />
                            </div>
                        )}
                        <div className="setting-item">
                            <div className="item-label-group">
                                <span className="item-label">{t('mqtt_host')}</span>
                                {/* Messages are not end-to-end encrypted; the broker's access rules are the only protection. */}
                                <span className="item-desc">{t('mqtt_host_privacy_hint')}</span>
                            </div>
                            <input
                                className="search-input settings-field"
                                value={mqttServer}
                                onChange={e => { setMqttServer(e.target.value); saveMqtt('mqtt_server', e.target.value); }}
                                placeholder="mqtt.example.com"
                            />
                        </div>
                        <div className="setting-item">
                            <div className="item-label-group"><span className="item-label">{t('mqtt_port')}</span></div>
                            <input
                                className="search-input settings-field"
                                value={mqttPort}
                                inputMode="numeric"
                                onFocus={() => { portEditing.current = true; }}
                                onChange={e => { setMqttPort(e.target.value); }}
                                onBlur={() => {
                                    portEditing.current = false;
                                    const port = parsePort(mqttPort);
                                    if (port === null) {
                                        setMqttPort(lastSavedPort.current);
                                        setModeNotice(t('mqtt_port_invalid'));
                                        return;
                                    }
                                    lastSavedPort.current = String(port);
                                    setMqttPort(String(port));
                                    saveMqtt('mqtt_port', String(port));
                                }}
                                onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                                placeholder="1883"
                            />
                        </div>
                        <div className="setting-item">
                            <div className="item-label-group"><span className="item-label">{t('mqtt_user')}</span></div>
                            <input
                                className="search-input settings-field"
                                value={mqttUser}
                                onChange={e => { setMqttUser(e.target.value); saveMqtt('mqtt_username', e.target.value); }}
                                placeholder={t('optional_placeholder')}
                            />
                        </div>
                        <div className="setting-item">
                            <div className="item-label-group"><span className="item-label">{t('mqtt_password')}</span></div>
                            <input
                                className="search-input settings-field"
                                type="password"
                                value={mqttPass}
                                onChange={e => { setMqttPass(e.target.value); saveMqtt('mqtt_password', e.target.value); }}
                                placeholder={t('optional_placeholder')}
                            />
                        </div>
                        </>)}
                        <div className="setting-item">
                            <div className="item-label-group"><span className="item-label">{t('mqtt_topic')}</span></div>
                            <input
                                className="search-input settings-field"
                                value={mqttTopic}
                                onChange={e => { setMqttTopic(e.target.value); saveMqtt('mqtt_topic', e.target.value); }}
                                placeholder="tiez/my_device"
                            />
                        </div>
                        {/* Encryption is not offered to new setups; a device that already
                            has a key still sees it, so it can be turned off. Above the
                            QR code, which carries the key while one is set. */}
                        {e2eKey && <E2eKeyPanel t={t} e2eKey={e2eKey} saveE2eKey={saveE2eKey} hintPrefix="mqtt" />}
                        {(() => {
                            const mqttQr = buildMqttConfigQrPayload(
                                mqttMode === 'lan'
                                    ? {
                                        server: lanInfo?.ip ?? '',
                                        port: String(lanInfo?.port ?? 1883),
                                        protocol: 'mqtt://',
                                        wsPath: mqttWsPath,
                                        username: '',
                                        password: '',
                                        topic: mqttTopic,
                                        e2eKey,
                                    }
                                    : {
                                        server: mqttServer,
                                        port: mqttPort,
                                        protocol: mqttProtocol,
                                        wsPath: mqttWsPath,
                                        username: mqttUser,
                                        password: mqttPass,
                                        topic: mqttTopic,
                                        e2eKey,
                                    },
                            );
                            const mqttQrReady = isMqttConfigQrReady(mqttQr);
                            return (
                                <ConfigShareQr
                                    value={JSON.stringify(mqttQr)}
                                    ready={mqttQrReady}
                                    title={t('mqtt_share_qr_title')}
                                    hint={t('mqtt_share_qr_hint')}
                                    emptyHint={t('mqtt_share_qr_empty')}
                                revealLabel={t('config_qr_reveal')}
                                revealHint={t('config_qr_reveal_hint')}
                                />
                            );
                        })()}
                    </>
                )}
            </div>
        )}
    </div>
    );
};

export default SyncSettingsGroup;
