// @vitest-environment happy-dom
// initModulesStore() listens for pageshow on window, which the node environment lacks.
import {afterEach, beforeEach, describe, expect, test, vi} from "vitest";
import {fakeBrowser} from "wxt/testing/fake-browser";
import {installLocks} from "@/tests/helpers";

type Modules = typeof import("@/stores/modules");

let modules: Modules;

/** A read to hold up: it finishes when finish is called. */
const gate = (): {promise: Promise<void>; finish: () => void} => {
    let finish!: () => void;
    return {promise: new Promise<void>((resolve) => {
        finish = resolve;
    }), finish: () => finish()};
};

/** The fake browser does not implement getKeys(): the stored keys are the keys. */
const allKeys = async (): Promise<string[]> => Object.keys(await fakeBrowser.storage.local.get(null));

/** What the options and popup pages do when opened. initModulesStore doesn't await its cleanup, so wait for the lock it runs under. */
const openPage = async (): Promise<void> => {
    await modules.initModulesStore();
    await vi.mocked(navigator.locks.request).mock.results.at(-1)?.value;
};

beforeEach(async () => {
    fakeBrowser.reset();
    // The store keeps one-time state (watches, once), so every test loads a fresh copy.
    vi.resetModules();
    vi.spyOn(fakeBrowser.storage.local, "getKeys").mockImplementation(allKeys);
    installLocks();
    vi.spyOn(navigator.locks, "request");
    modules = await import("@/stores/modules");
});

afterEach(() => {
    Reflect.deleteProperty(navigator, "locks");
    vi.restoreAllMocks();
});

describe("useModulesStore (browser.storage.local)", () => {
    test("toggle writes the switch into the stored on/off record next to the switches already there", async () => {
        await fakeBrowser.storage.local.set({"refresher:modules": {search: true}});

        const {toggle} = modules.useModulesStore.getState();
        await toggle("write", true);
        // A module that is on by default keeps an explicit false.
        await toggle("block", false);

        expect(await fakeBrowser.storage.local.get(null)).toEqual({"refresher:modules": {search: true, write: true, block: false}});
        expect(modules.useModulesStore.getState().enables).toMatchObject({write: true, block: false});
    });

    test("changeSetting writes the value fitted to its schema into the module's settings key, next to the settings already there", async () => {
        await fakeBrowser.storage.local.set({"refresher:module:write:settings": {preventExit: false}});

        await modules.useModulesStore.getState().changeSetting("write", "webpQuality", 77);

        // webpQuality is a range that starts at 10 and steps by 5.
        expect(await fakeBrowser.storage.local.get(null)).toEqual({"refresher:module:write:settings": {preventExit: false, webpQuality: 75}});
        expect(modules.useModulesStore.getState().values["write"]).toMatchObject({preventExit: false, webpQuality: 75});
    });

    test("two toggles made at once both land: the second write starts after the first one is stored", async () => {
        const {toggle} = modules.useModulesStore.getState();

        await Promise.all([toggle("write", true), toggle("search", false)]);

        expect(await fakeBrowser.storage.local.get("refresher:modules")).toEqual({"refresher:modules": {write: true, search: false}});
        expect(modules.useModulesStore.getState().enables).toMatchObject({write: true, search: false});
    });

    test.each([
        {
            name: "toggle",
            change: (m: Modules) => m.useModulesStore.getState().toggle("write", false),
            read: (m: Modules) => m.useModulesStore.getState().enables["write"],
            optimistic: false
        },
        {
            name: "changeSetting",
            change: (m: Modules) => m.useModulesStore.getState().changeSetting("write", "webpQuality", 95),
            read: (m: Modules) => m.useModulesStore.getState().values["write"]?.webpQuality,
            optimistic: 95
        }
    ])("$name: a failed write rolls the optimistic state back to what is stored", async ({change, read, optimistic}) => {
        await fakeBrowser.storage.local.set({
            "refresher:modules": {write: true},
            "refresher:module:write:settings": {webpQuality: 40}
        });
        await openPage();
        const snapshot: Record<string, unknown> = await fakeBrowser.storage.local.get(null);
        const {enables, values} = modules.useModulesStore.getState();
        const loaded = {enables, values};

        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(fakeBrowser.storage.local, "set").mockRejectedValueOnce(new Error("QUOTA_BYTES quota exceeded"));

        const saving = change(modules);
        expect(read(modules)).toBe(optimistic);
        await expect(saving).rejects.toThrow("QUOTA_BYTES");

        expect(await fakeBrowser.storage.local.get(null)).toEqual(snapshot);
        expect(modules.useModulesStore.getState()).toMatchObject(loaded);
    });

    test("initModulesStore reads the stored switches and settings, then follows changes made elsewhere", async () => {
        await fakeBrowser.storage.local.set({
            "refresher:modules": {write: true},
            "refresher:module:write:settings": {webpQuality: 40}
        });

        await openPage();

        expect(modules.useModulesStore.getState().enables).toMatchObject({write: true});
        expect(modules.useModulesStore.getState().values["write"]).toMatchObject({webpQuality: 40});

        await fakeBrowser.storage.local.set({"refresher:modules": {write: false}, "refresher:module:write:settings": {webpQuality: 100}});
        expect(modules.useModulesStore.getState().enables["write"]).toBe(false);
        expect(modules.useModulesStore.getState().values["write"]?.webpQuality).toBe(100);
    });

    test("initModulesStore prunes a removed module's switch, settings and cache and an unknown setting of a known module, nothing else", async () => {
        await fakeBrowser.storage.local.set({
            "refresher:modules": {write: false, gone: true},
            "refresher:module:write:settings": {webpQuality: 40, removedSetting: true},
            "refresher:module:gone:settings": {old: true},
            "refresher:module:gone:data": {cached: true},
            // Not in the on/off record: only the key list knows about it.
            "refresher:module:vanished:data": {cached: true},
            "refresher:db:meta": {version: "1", lastUpdate: 0}
        });

        await openPage();

        expect(await fakeBrowser.storage.local.get(null)).toEqual({
            "refresher:modules": {write: false},
            "refresher:module:write:settings": {webpQuality: 40},
            "refresher:db:meta": {version: "1", lastUpdate: 0}
        });
    });

    test("initModulesStore writes nothing when there is nothing stale to prune", async () => {
        await fakeBrowser.storage.local.set({"refresher:modules": {write: false}, "refresher:module:write:settings": {webpQuality: 40}});
        const set = vi.spyOn(fakeBrowser.storage.local, "set");
        const remove = vi.spyOn(fakeBrowser.storage.local, "remove");

        await openPage();

        expect(set).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
    });

    test("a toggle made while the page is still pruning waits for it, so the toggle and the cleanup both land", async () => {
        await fakeBrowser.storage.local.set({"refresher:modules": {write: false, gone: true}});
        // Hold the prune after it has started, before it writes.
        const held = gate();
        const pruning = gate();
        vi.mocked(fakeBrowser.storage.local.getKeys).mockImplementationOnce(async () => {
            pruning.finish();
            await held.promise;
            return allKeys();
        });

        const opening = modules.initModulesStore();
        await pruning.promise;
        const toggling = modules.useModulesStore.getState().toggle("write", true);
        held.finish();

        await Promise.all([opening, toggling]);
        expect(await fakeBrowser.storage.local.get(null)).toEqual({"refresher:modules": {write: true}});
    });
});
