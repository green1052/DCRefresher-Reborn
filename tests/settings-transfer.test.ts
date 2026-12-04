import {afterEach, beforeEach, describe, expect, test, vi} from "vitest";
import {fakeBrowser} from "wxt/testing/fake-browser";
import {writeSettings} from "@/core/settings-transfer";

const NOW = 1_760_000_000_000;
const UNDO = "refresher:backup:undo";

/** Smallest Web Locks: requests with the same name run one at a time, in order. */
const installLocks = (): void => {
    const tails = new Map<string, Promise<unknown>>();
    const request = (name: string, run: () => Promise<unknown>): Promise<unknown> => {
        const tail = (tails.get(name) ?? Promise.resolve()).catch(() => undefined).then(run);
        tails.set(name, tail);
        return tail;
    };
    Object.defineProperty(navigator, "locks", {value: {request}, configurable: true});
};

describe("writeSettings (browser.storage.local)", () => {
    beforeEach(() => {
        fakeBrowser.reset();
        vi.setSystemTime(NOW);
        // The fake browser does not implement getKeys(): the stored keys are the keys.
        vi.spyOn(fakeBrowser.storage.local, "getKeys").mockImplementation(async () => Object.keys(await fakeBrowser.storage.local.get(null)));
        installLocks();
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        Reflect.deleteProperty(navigator, "locks");
    });

    test("replace writes the given settings, removes what the snapshot lacks and leaves non-setting data alone", async () => {
        await fakeBrowser.storage.local.set({
            "refresher:modules": {block: true, write: true},
            "refresher:block:NICK": [{id: "old-nick", content: "spam", isRegex: false}],
            "refresher:memo:UID": {"1": {text: "old", color: "#000"}},
            "refresher:module:gone:settings": {old: true},
            "refresher:db:meta": {version: "1", lastUpdate: 0},
            "refresher:module:block:data": {cached: true}
        });

        const at = await writeSettings(
            {
                "refresher:modules": {block: false},
                "refresher:block:NICK": [{content: "spam", isRegex: false}, {content: "ads", isRegex: true}],
                NICK: "block list export, not a setting"
            },
            "replace"
        );

        expect(at).toBe(NOW);
        expect(await fakeBrowser.storage.local.get(null)).toEqual({
            "refresher:modules": {block: false},
            // Same content+gallery keeps the local id; a new entry gets a fresh one.
            "refresher:block:NICK": [
                {id: "old-nick", content: "spam", isRegex: false},
                {id: expect.any(String), content: "ads", isRegex: true}
            ],
            "refresher:db:meta": {version: "1", lastUpdate: 0},
            "refresher:module:block:data": {cached: true},
            // Written before the removal, with everything that was replaced (the gone module's settings included).
            [UNDO]: {
                createdAt: NOW,
                data: {
                    "refresher:modules": {block: true, write: true},
                    "refresher:block:NICK": [{id: "old-nick", content: "spam", isRegex: false}],
                    "refresher:memo:UID": {"1": {text: "old", color: "#000"}},
                    "refresher:module:gone:settings": {old: true}
                }
            }
        });
    });

    test("merge layers map entries over local values, keeps local default modes and removes nothing", async () => {
        await fakeBrowser.storage.local.set({
            "refresher:modules": {block: true, write: false},
            "refresher:block:defaults": {NICK: "SAME"},
            "refresher:block:NICK": [{id: "local-nick", content: "local", isRegex: false}],
            "refresher:memo:UID": {"1": {text: "local", color: "#000"}},
            "refresher:memo:NICK": {"9": {text: "local", color: "#000"}}
        });

        expect(await writeSettings(
            {
                "refresher:modules": {write: true, search: true},
                "refresher:block:defaults": {NICK: "CONTAIN"},
                "refresher:block:NICK": [{content: "imported", isRegex: false}, {content: "own mode", isRegex: false, mode: "NOT_SAME"}],
                "refresher:memo:NICK": {"2": {text: "imported", color: "#f00"}}
            },
            "merge"
        )).toBe(NOW);

        const {[UNDO]: undo, ...settings} = await fakeBrowser.storage.local.get(null);
        expect(settings).toEqual({
            // Shallow: incoming entries win, the rest stays.
            "refresher:modules": {block: true, write: true, search: true},
            "refresher:block:defaults": {NICK: "SAME"},
            // An imported list replaces the local one; entries without a mode get the import's default mode.
            "refresher:block:NICK": [
                {id: expect.any(String), content: "imported", isRegex: false, mode: "CONTAIN"},
                {id: expect.any(String), content: "own mode", isRegex: false, mode: "NOT_SAME"}
            ],
            // Not in the import: untouched.
            "refresher:memo:UID": {"1": {text: "local", color: "#000"}},
            // Memo maps are replaced whole, not merged.
            "refresher:memo:NICK": {"2": {text: "imported", color: "#f00"}}
        });
        expect(undo).toMatchObject({createdAt: NOW});
    });

    test("replace with {} (reset) removes every setting, and the undo record keeps all of it", async () => {
        await fakeBrowser.storage.local.set({
            "refresher:modules": {block: true},
            "refresher:module:gone:settings": {old: true},
            "refresher:db:meta": {version: "1", lastUpdate: 0}
        });

        expect(await writeSettings({}, "replace")).toBe(NOW);

        expect(await fakeBrowser.storage.local.get(null)).toEqual({
            "refresher:db:meta": {version: "1", lastUpdate: 0},
            [UNDO]: {createdAt: NOW, data: {"refresher:modules": {block: true}, "refresher:module:gone:settings": {old: true}}}
        });
    });

    test.each(["replace", "merge"] as const)("%s: data without a settings key is rejected before anything is written", async (mode) => {
        await writeSettings({"refresher:modules": {block: true}}, "replace");
        const snapshot = await fakeBrowser.storage.local.get(null);
        vi.setSystemTime(NOW + 1000);

        await expect(writeSettings({NICK: [{content: "spam", isRegex: false}]}, mode)).rejects.toThrow("쓸 수 있는 설정이 없습니다");

        // Neither the settings nor the undo record of the last successful write changed.
        expect(await fakeBrowser.storage.local.get(null)).toEqual(snapshot);
    });

    test("a failed write puts the removed values back and still leaves the undo record", async () => {
        await fakeBrowser.storage.local.set({
            "refresher:modules": {block: true},
            "refresher:block:NICK": [{id: "old-nick", content: "spam", isRegex: false}]
        });
        const before = await fakeBrowser.storage.local.get(null);
        const realSet = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);
        // Only the settings write fails: it alone carries a key that was not stored before (the undo record is written first, the rollback writes no new key).
        vi.spyOn(fakeBrowser.storage.local, "set").mockImplementation(async (items) => {
            if ("refresher:memo:UID" in items) throw new Error("QUOTA_BYTES quota exceeded");
            await realSet(items);
        });

        await expect(
            writeSettings({"refresher:modules": {block: false}, "refresher:memo:UID": {"1": {text: "new", color: "#f00"}}}, "replace")
        ).rejects.toThrow("QUOTA_BYTES");

        const {[UNDO]: undo, ...after} = await fakeBrowser.storage.local.get(null);
        expect(after).toEqual(before);
        expect(undo).toMatchObject({createdAt: NOW});
    });
});
