import { describe, expect, it } from "vitest";
import { buildSmsForwarderConfig } from "./smsForwarderExport";

describe("buildSmsForwarderConfig", () => {
    it("builds an importable SmsForwarder clone config", () => {
        const parsed = JSON.parse(
            buildSmsForwarderConfig({
                server: "broker-cn.emqx.io",
                port: "8883",
                topic: "tiez/abc123",
                ssl: true,
            }),
        );
        expect(parsed.version_code).toBe(100055);
        expect(parsed.settings).toContain("enable_sms");
        expect(parsed.sender_list).toHaveLength(1);
        const sender = parsed.sender_list[0];
        expect(sender.type).toBe(15);
        const setting = JSON.parse(sender.jsonSetting);
        expect(setting).toMatchObject({
            method: "MQTT",
            address: "broker-cn.emqx.io",
            port: 8883,
            uriType: "ssl",
            inMessageTopic: "tiez/abc123",
            outMessageTopic: "tiez/abc123",
        });
        const rule = parsed.rule_list[0];
        expect(rule).toMatchObject({
            type: "sms",
            filed: "msg_content",
            check: "contain",
            value: "验证码",
            regexReplace: "^.*?(\\d{4,6}).*$===$1",
            senderId: sender.id,
        });
        expect(rule.senderList[0].id).toBe(sender.id);
    });

    it("builds a LAN config pointing at the computer IP without ssl", () => {
        const parsed = JSON.parse(
            buildSmsForwarderConfig({
                server: "192.168.1.20",
                port: "1883",
                topic: "tiez/lan123",
                username: "",
                password: "",
                ssl: false,
            }),
        );
        const setting = JSON.parse(parsed.sender_list[0].jsonSetting);
        expect(setting).toMatchObject({
            address: "192.168.1.20",
            port: 1883,
            uriType: "tcp",
            username: "",
            password: "",
            inMessageTopic: "tiez/lan123",
            outMessageTopic: "tiez/lan123",
        });
    });

    it("falls back per scheme instead of always 8883 for a bad port", () => {
        const lan = JSON.parse(buildSmsForwarderConfig({
            server: "192.168.1.20", port: "junk", topic: "tiez/x", ssl: false,
        }));
        expect(JSON.parse(lan.sender_list[0].jsonSetting).port).toBe(1883);
        const tls = JSON.parse(buildSmsForwarderConfig({
            server: "broker.example.com", port: "99999", topic: "tiez/x", ssl: true,
        }));
        expect(JSON.parse(tls.sender_list[0].jsonSetting).port).toBe(8883);
    });

    it("uses tcp when ssl is off", () => {
        const parsed = JSON.parse(
            buildSmsForwarderConfig({
                server: "broker-cn.emqx.io",
                port: "1883",
                topic: "tiez/x",
                ssl: false,
            }),
        );
        expect(JSON.parse(parsed.sender_list[0].jsonSetting).uriType).toBe("tcp");
    });
});
