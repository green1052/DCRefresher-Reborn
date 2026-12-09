import {afterEach, beforeEach, expect, test, vi} from "vitest";
import {fakeBrowser} from "wxt/testing/fake-browser";
import {readEnables, readModuleStorage} from "@/core/module/settings";
import {MODULES_KEY, moduleSettingsKey, rawKey} from "@/core/storage/items";

beforeEach(() => fakeBrowser.reset());
afterEach(() => vi.restoreAllMocks());

test("readEnables returns the stored module switches", async () => {
    await fakeBrowser.storage.local.set({[rawKey(MODULES_KEY)]: {block: true, memo: false}});
    expect(await readEnables()).toEqual({block: true, memo: false});
});

test("readEnables returns {} (every module on its defaultEnable) when nothing is stored", async () => {
    expect(await readEnables()).toEqual({});
});

// 행은 인수 목록으로 펼쳐집니다 - []를 인수 하나로 주려면 [[]]로 쌉니다. 안 싸면 인수 없음이 되어 "저장값 없음"만 확인하게 됩니다.
test.each([[[]], ["false"], [3]])("readEnables returns {} when the stored value %j is not an object", async (stored) => {
    await fakeBrowser.storage.local.set({[rawKey(MODULES_KEY)]: stored});
    expect(await readEnables()).toEqual({});
});

test("readModuleStorage reads enables and every module's settings in a single storage read, as stored", async () => {
    const get = vi.spyOn(fakeBrowser.storage.local, "get");
    await fakeBrowser.storage.local.set({
        [rawKey(MODULES_KEY)]: {block: true},
        [rawKey(moduleSettingsKey("block"))]: {color: "red", speed: "0.5"}
    });
    const {enables, settings} = await readModuleStorage(["block", "memo"]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(enables).toEqual({block: true});
    expect(settings.get("block")).toEqual({color: "red", speed: "0.5"});
    expect(settings.get("memo")).toBeNull();
});

test("readModuleStorage gives {} enables and null settings when nothing is stored", async () => {
    const {enables, settings} = await readModuleStorage(["block"]);
    expect(enables).toEqual({});
    expect(settings.get("block")).toBeNull();
});

test.each([[[]], ["false"]])("readModuleStorage gives {} enables for a non-object stored value %j", async (stored) => {
    await fakeBrowser.storage.local.set({[rawKey(MODULES_KEY)]: stored});
    expect((await readModuleStorage(["block"])).enables).toEqual({});
});
