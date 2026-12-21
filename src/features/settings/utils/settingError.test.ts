import { describe, expect, it } from "vitest";
import { parsePort, shouldShowSettingError } from "./settingError";

describe("parsePort", () => {
    it("accepts valid ports and rejects junk a Number() cast would pass", () => {
        expect(parsePort("1883")).toBe(1883);
        expect(parsePort(" 8883 ")).toBe(8883);
        // Number("") is 0 and Number("99999") is an integer: both used to
        // reach the backend as a real port.
        expect(parsePort("")).toBeNull();
        expect(parsePort("0")).toBeNull();
        expect(parsePort("99999")).toBeNull();
        expect(parsePort("18.83")).toBeNull();
        expect(parsePort("1883abc")).toBeNull();
        expect(parsePort("-1")).toBeNull();
    });
});

describe("shouldShowSettingError", () => {
    it("collapses repeats of the same failure but not new ones", () => {
        expect(shouldShowSettingError("save failed: db", 10_000)).toBe(true);
        expect(shouldShowSettingError("save failed: db", 11_000)).toBe(false);
        expect(shouldShowSettingError("save failed: io", 11_500)).toBe(true);
        expect(shouldShowSettingError("save failed: io", 20_000)).toBe(true);
    });
});
