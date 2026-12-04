// @vitest-environment happy-dom
// initBlocksStore() listens for pageshow on window, which the node environment lacks.
import {afterEach, beforeEach, describe, expect, test, vi} from "vitest";
import {fakeBrowser} from "wxt/testing/fake-browser";
import {initBlocksStore, useBlocksStore} from "@/stores/blocks";
import {BLOCK_DEFAULTS_KEY, blockListKey, DEFAULT_DETECT_MODE, rawKey} from "@/core/storage/items";
import type {DetectMode} from "@/core/storage/types";
import {installLocks, storedValue} from "@/tests/helpers";

// The store is a module singleton: every test starts from its initial state, as a fresh page would.
const initial = useBlocksStore.getState();

describe("useBlocksStore", () => {
    beforeEach(() => {
        fakeBrowser.reset();
        installLocks();
        useBlocksStore.setState({entries: initial.entries, defaults: initial.defaults});
    });
    afterEach(() => {
        Reflect.deleteProperty(navigator, "locks");
        vi.restoreAllMocks();
    });

    test("addEntries persists the new entries under their type's key, each with an id of its own", async () => {
        await useBlocksStore.getState().addEntries("NICK", [{content: "spam", isRegex: false}, {content: "^ad", isRegex: true, gallery: "dark"}]);

        const {entries} = useBlocksStore.getState();
        expect(await storedValue(blockListKey("NICK"))).toEqual([
            {id: expect.any(String), content: "spam", isRegex: false},
            {id: expect.any(String), content: "^ad", isRegex: true, gallery: "dark"}
        ]);
        expect(entries.NICK).toEqual(await storedValue(blockListKey("NICK")));
        expect(new Set(entries.NICK.map((entry) => entry.id)).size).toBe(2);
    });

    test("updateEntry persists the new fields under the entry's id", async () => {
        await useBlocksStore.getState().addEntries("NICK", [{content: "spam", isRegex: false}]);
        const {id} = useBlocksStore.getState().entries.NICK[0]!;

        await useBlocksStore.getState().updateEntry("NICK", id, {content: "^sp+m$", isRegex: true});

        expect(await storedValue(blockListKey("NICK"))).toEqual([{id, content: "^sp+m$", isRegex: true}]);
        expect(useBlocksStore.getState().entries.NICK).toEqual(await storedValue(blockListKey("NICK")));
    });

    test("removeEntry removes the entry from storage and leaves the other entries alone", async () => {
        await useBlocksStore.getState().addEntries("NICK", [{content: "spam", isRegex: false}, {content: "ads", isRegex: false}]);
        const {id} = useBlocksStore.getState().entries.NICK[0]!;

        await useBlocksStore.getState().removeEntry("NICK", id);

        expect(useBlocksStore.getState().entries.NICK.map((entry) => entry.content)).toEqual(["ads"]);
        expect(await storedValue(blockListKey("NICK"))).toEqual(useBlocksStore.getState().entries.NICK);
    });

    test("setDefault persists the type's default mode, which only entries without a mode of their own follow", async () => {
        await useBlocksStore.getState().addEntries("NICK", [{content: "spam", isRegex: false}, {content: "ads", isRegex: false, mode: "SAME"}]);
        const list = await storedValue(blockListKey("NICK"));
        const modes = (): DetectMode[] => {
            const {entries, defaults} = useBlocksStore.getState();
            // How core/block.ts reads an entry: its own mode, else the type's default.
            return entries.NICK.map((entry) => entry.mode ?? defaults.NICK);
        };
        expect(modes()).toEqual(["SAME", "SAME"]);

        await useBlocksStore.getState().setDefault("NICK", "CONTAIN");

        expect(modes()).toEqual(["CONTAIN", "SAME"]);
        expect(await storedValue(BLOCK_DEFAULTS_KEY)).toEqual({...DEFAULT_DETECT_MODE, NICK: "CONTAIN"});
        expect(await storedValue(blockListKey("NICK"))).toEqual(list);
    });

    test("a failed list write rolls the entries back to what storage holds", async () => {
        await useBlocksStore.getState().addEntries("NICK", [{content: "stored", isRegex: false}]);
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(fakeBrowser.storage.local, "set").mockRejectedValueOnce(new Error("QUOTA_BYTES quota exceeded"));

        const adding = useBlocksStore.getState().addEntries("NICK", [{content: "lost", isRegex: false}]);
        expect(useBlocksStore.getState().entries.NICK.map((entry) => entry.content)).toEqual(["stored", "lost"]);
        await expect(adding).rejects.toThrow("QUOTA_BYTES");

        expect(useBlocksStore.getState().entries.NICK).toEqual(await storedValue(blockListKey("NICK")));
        expect(useBlocksStore.getState().entries.NICK.map((entry) => entry.content)).toEqual(["stored"]);
    });

    test("a failed defaults write rolls the default mode back to what storage holds", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(fakeBrowser.storage.local, "set").mockRejectedValueOnce(new Error("QUOTA_BYTES quota exceeded"));

        const setting = useBlocksStore.getState().setDefault("NICK", "CONTAIN");
        expect(useBlocksStore.getState().defaults.NICK).toBe("CONTAIN");
        await expect(setting).rejects.toThrow("QUOTA_BYTES");

        expect(useBlocksStore.getState().defaults).toEqual(DEFAULT_DETECT_MODE);
        expect(await storedValue(BLOCK_DEFAULTS_KEY)).toBeUndefined();
    });

    test("initBlocksStore reads the stored lists and default modes, then follows changes made elsewhere", async () => {
        await fakeBrowser.storage.local.set({
            [rawKey(blockListKey("NICK"))]: [{id: "n1", content: "spam", isRegex: false}],
            [rawKey(BLOCK_DEFAULTS_KEY)]: {NICK: "CONTAIN"}
        });

        await initBlocksStore();

        expect(useBlocksStore.getState().entries.NICK).toEqual([{id: "n1", content: "spam", isRegex: false}]);
        expect(useBlocksStore.getState().defaults).toEqual({...DEFAULT_DETECT_MODE, NICK: "CONTAIN"});

        await fakeBrowser.storage.local.set({[rawKey(BLOCK_DEFAULTS_KEY)]: {...DEFAULT_DETECT_MODE, NICK: "NOT_SAME"}});
        expect(useBlocksStore.getState().defaults).toEqual({...DEFAULT_DETECT_MODE, NICK: "NOT_SAME"});
    });
});
