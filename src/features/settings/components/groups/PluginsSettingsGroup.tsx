import { useEffect, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, FolderOpen, RefreshCw } from "lucide-react";
import { SettingSwitch } from "../SettingControls";
import {
    getPluginSettingValue,
    getPluginState,
    loadPlugins,
    setPluginEnabled,
    setPluginSettingValue,
    subscribePlugins,
    type PluginSettingDef,
} from "../../../plugins/pluginEngine";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

const PluginSettingRow = ({ def }: { def: PluginSettingDef }) => {
    const [value, setValue] = useState<boolean | string>(def.defaultValue);
    const [error, setError] = useState("");
    useEffect(() => {
        let alive = true;
        void getPluginSettingValue(def)
            .then((v) => {
                if (alive) {
                    setValue(def.type === 'toggle' ? Boolean(v) : String(v ?? ''));
                    setError("");
                }
            })
            .catch((err) => {
                if (alive) setError(errorText(err));
            });
        return () => { alive = false; };
    }, [def]);
    const save = (next: boolean | string) => {
        const prev = value;
        setValue(next);
        void setPluginSettingValue(def, next)
            .then(() => setError(""))
            .catch((err) => {
                // Revert so the switch/input never shows a value that was
                // not actually persisted.
                setValue(prev);
                setError(errorText(err));
            });
    };
    return (
        <div className="setting-item is-child">
            <div className="item-label-group">
                <span className="item-label">{def.label}</span>
                {error && (
                    <span className="item-desc" role="alert" style={{ color: 'var(--danger, #d33)' }}>
                        {error}
                    </span>
                )}
            </div>
            {def.type === 'toggle' ? (
                <SettingSwitch
                    checked={Boolean(value)}
                    onChange={(e) => save(e.target.checked)}
                />
            ) : (
                <input
                    type="text"
                    className="search-input settings-field settings-field--md"
                    value={String(value)}
                    onChange={(e) => setValue(e.target.value)}
                    onBlur={(e) => save(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                />
            )}
        </div>
    );
};

interface PluginsSettingsGroupProps {
    t: (key: string) => string;
    collapsed: boolean;
    onToggle: () => void;
}

const PluginsSettingsGroup = ({ t, collapsed, onToggle }: PluginsSettingsGroupProps) => {
    const pluginState = useSyncExternalStore(subscribePlugins, getPluginState);
    const [busy, setBusy] = useState("");
    const [opError, setOpError] = useState("");

    useEffect(() => {
        if (!pluginState.loaded) {
            void loadPlugins();
        }
    }, [pluginState.loaded]);

    const runOp = async (key: string, op: () => Promise<unknown>) => {
        if (busy) return;
        setBusy(key);
        setOpError("");
        try {
            await op();
        } catch (err) {
            setOpError(errorText(err));
        } finally {
            setBusy("");
        }
    };

    const globalError = pluginState.errors[""];
    const globalWarnings = pluginState.warnings[""] ?? [];
    // Enabled in settings but the file is gone: still offer a switch so the
    // user can turn the ghost entry off instead of it warning forever.
    const knownFiles = new Set(pluginState.plugins.map((p) => p.fileName));
    const ghostEnabled = pluginState.enabled.filter((name) => !knownFiles.has(name));

    return (
        <div className={`settings-group ${collapsed ? 'collapsed' : ''}`}>
            <button type="button" className="group-header" aria-expanded={!collapsed} onClick={onToggle}>
                <div className="group-header-title">
                    <h3>{t('plugins_settings')}</h3>
                </div>
                {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
            </button>
            {!collapsed && (
                <div className="group-content">
                    <div className="settings-notice">
                        <span>{t('plugins_hint')}</span>
                    </div>
                    <div className="settings-notice">
                        <span>{t('plugins_risk_hint')}</span>
                    </div>
                    <div className="setting-item">
                        <div className="item-label-group">
                            <span className="item-label">{t('plugins_folder')}</span>
                            <span className="item-desc">{t('plugins_folder_hint')}</span>
                        </div>
                        <div style={{ display: 'flex', gap: 8 }}>
                            <button
                                type="button"
                                className="settings-action-button settings-action-button--small"
                                disabled={Boolean(busy)}
                                onClick={() => { void runOp('open', () => invoke('open_plugins_dir')); }}
                            >
                                <FolderOpen size={14} /> {t('plugins_open_folder')}
                            </button>
                            <button
                                type="button"
                                className="settings-action-button settings-action-button--small"
                                disabled={Boolean(busy)}
                                onClick={() => { void runOp('reload', () => loadPlugins()); }}
                            >
                                <RefreshCw size={14} /> {t('plugins_reload')}
                            </button>
                        </div>
                    </div>
                    {(opError || globalError) && (
                        <div className="setting-item">
                            <span className="item-desc" role="alert" style={{ color: 'var(--danger, #d33)' }}>
                                {t('plugins_load_error')}: {opError || globalError}
                            </span>
                        </div>
                    )}
                    {globalWarnings.map((warning) => (
                        <div className="setting-item" key={warning}>
                            <span className="item-desc" role="alert" style={{ color: 'var(--warning, #b8860b)' }}>
                                {warning}
                            </span>
                        </div>
                    ))}
                    {pluginState.loaded && pluginState.plugins.length === 0 && ghostEnabled.length === 0 && !globalError && (
                        <div className="setting-item">
                            <span className="item-desc">{t('plugins_empty')}</span>
                        </div>
                    )}
                    {pluginState.plugins.map((plugin) => {
                        const error = pluginState.errors[plugin.fileName];
                        const warnings = pluginState.warnings[plugin.fileName] ?? [];
                        const meta = [plugin.version && `v${plugin.version}`, plugin.author, plugin.fileName]
                            .filter(Boolean)
                            .join(' · ');
                        const defs = pluginState.settingDefs.filter(
                            (def) => def.pluginFile === plugin.fileName
                        );
                        return (
                            <div key={plugin.fileName}>
                            <div className="setting-item">
                                <div className="item-label-group">
                                    <span className="item-label">{plugin.name}</span>
                                    {plugin.description && (
                                        <span className="item-desc">{plugin.description}</span>
                                    )}
                                    <span className="item-desc">{meta}</span>
                                    {error && (
                                        <span className="item-desc" role="alert" style={{ color: 'var(--danger, #d33)' }}>
                                            {t('plugins_load_error')}: {error}
                                        </span>
                                    )}
                                    {warnings.map((warning) => (
                                        <span
                                            key={warning}
                                            className="item-desc"
                                            role="alert"
                                            style={{ color: 'var(--warning, #b8860b)' }}
                                        >
                                            {warning}
                                        </span>
                                    ))}
                                </div>
                                <SettingSwitch
                                    checked={pluginState.enabled.includes(plugin.fileName)}
                                    disabled={Boolean(busy)}
                                    onChange={(e) => {
                                        void runOp(plugin.fileName, () =>
                                            setPluginEnabled(plugin.fileName, e.target.checked));
                                    }}
                                />
                            </div>
                            {defs.map((def) => (
                                <PluginSettingRow key={`${def.pluginFile}:${def.key}`} def={def} />
                            ))}
                            </div>
                        );
                    })}
                    {ghostEnabled.map((fileName) => (
                        <div className="setting-item" key={fileName}>
                            <div className="item-label-group">
                                <span className="item-label">{fileName}</span>
                            </div>
                            <SettingSwitch
                                checked
                                disabled={Boolean(busy)}
                                onChange={(e) => {
                                    void runOp(fileName, () =>
                                        setPluginEnabled(fileName, e.target.checked));
                                }}
                            />
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

export default PluginsSettingsGroup;
