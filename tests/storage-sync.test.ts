// @vitest-environment happy-dom
import {afterEach, beforeEach, describe, expect, test, vi, type Mock} from "vitest";
import {fakeBrowser} from "wxt/testing/fake-browser";
import {storage, type StorageItemKey} from "wxt/utils/storage";
import {storageSync, typedListSync} from "@/core/storage/sync";

const KEY_A = "local:test:a";
const KEY_B = "local:test:b";
const listKey = (type: string): StorageItemKey => `local:test:list:${type}`;
const DEFAULTS_KEY: StorageItemKey = "local:test:defaults";

/** 목록은 문자열 배열이어야 합니다 - 문자열이 아닌 항목과 배열이 아닌 값은 비웁니다. */
const normalize = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** 스토어(get, set)와 저장소를 잇는 한 창분의 동기화. */
const createWindow = (options: {lock?: string; extra?: Partial<Record<StorageItemKey, (value: unknown) => void>>} = {}) => {
    let lists: Record<string, string[]> = {a: [], b: []};
    const set = vi.fn((next: Record<string, string[]>) => {
        lists = next;
    });
    const sync = typedListSync<string, string[]>({types: ["a", "b"], keyOf: listKey, normalize, get: () => lists, set, failure: "save failed", ...options});
    return {sync, set, lists: () => lists};
};

/** 브라우저의 navigator.locks: 같은 이름의 요청은 앞의 요청이 끝나야 callback을 부릅니다. */
const stubLocks = (): Mock<(name: string, callback: () => Promise<unknown>) => Promise<unknown>> => {
    const tails = new Map<string, Promise<unknown>>();
    const request = vi.fn((name: string, callback: () => Promise<unknown>): Promise<unknown> => {
        const run = (tails.get(name) ?? Promise.resolve()).then(callback, callback);
        tails.set(name, run.catch(() => undefined));
        return run;
    });
    Object.defineProperty(navigator, "locks", {value: {request}, configurable: true});
    return request;
};

/** 기다리게 할 쓰기. finish를 부르면 끝납니다. */
const gate = (): {promise: Promise<void>; finish: () => void} => {
    let finish!: () => void;
    return {promise: new Promise<void>((resolve) => {
        finish = resolve;
    }), finish: () => finish()};
};

/** happy-dom의 PageTransitionEvent는 그냥 Event라 persisted를 직접 심습니다. */
const pageshow = (persisted: boolean): Event => Object.defineProperty(new Event("pageshow"), "persisted", {value: persisted});

/** 저장소 I/O는 마이크로태스크로만 끝나니 턴을 충분히 넘깁니다 (타이머 없음). */
const flush = async (): Promise<void> => {
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
};

beforeEach(() => {
    fakeBrowser.reset();
    // happy-dom은 navigator.locks가 null입니다. 확장 테스트가 도는 Node처럼 undefined로 맞춥니다.
    Object.defineProperty(navigator, "locks", {value: undefined, configurable: true});
});

afterEach(() => {
    Reflect.deleteProperty(navigator, "locks");
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe("typedListSync", () => {
    test("update applies change to the list read back from storage, then reloads the store from what was written", async () => {
        const {sync, lists} = createWindow();
        await storage.setItem(listKey("a"), ["x", 7, "y"]);
        lists().a = ["stale"];
        const change = vi.fn((current: string[]) => [...current, "z"]);
        await sync.update("a", change);
        // 먼저 화면에 바로 보일 스토어 값에, 그다음 저장소에서 읽어 정규화한 값에 붙습니다.
        expect(change.mock.calls).toEqual([[["stale"]], [["x", "y"]]]);
        expect(await storage.getItem(listKey("a"))).toEqual(["x", "y", "z"]);
        expect(lists().a).toEqual(["x", "y", "z"]);
    });

    test.each([undefined, "oops", {a: true}])("update sees a missing or wrongly-shaped stored list (%j) as empty", async (stored) => {
        if (stored !== undefined) await storage.setItem(listKey("a"), stored);
        const {sync} = createWindow();
        const change = vi.fn((current: string[]) => [...current, "y"]);
        await sync.update("a", change);
        expect(change).toHaveBeenLastCalledWith([]);
        expect(await storage.getItem(listKey("a"))).toEqual(["y"]);
    });

    test("without a lock name (navigator.locks is undefined) concurrent updates still run one at a time in call order", async () => {
        const {sync, lists} = createWindow();
        const seenBySecond: string[][] = [];
        const first = sync.update("a", (list) => [...list, "x"]);
        const second = sync.update("a", (list) => {
            seenBySecond.push(list);
            return [...list, "y"];
        });
        await Promise.all([first, second]);
        // 스토어와 저장소 둘 다 첫 쓰기를 이미 들고 있습니다 - 뒤의 쓰기가 앞의 쓰기를 덮지 않습니다.
        expect(seenBySecond).toEqual([["x"], ["x"]]);
        expect(await storage.getItem(listKey("a"))).toEqual(["x", "y"]);
        expect(lists().a).toEqual(["x", "y"]);
    });

    test("two windows writing under the same Web Locks name don't overwrite each other", async () => {
        const request = stubLocks();
        const first = createWindow({lock: "refresher:blocks"});
        const second = createWindow({lock: "refresher:blocks"});
        await Promise.all([first.sync.update("a", (list) => [...list, "x"]), second.sync.update("a", (list) => [...list, "y"])]);
        expect(request.mock.calls.map(([name]) => name)).toEqual(["refresher:blocks", "refresher:blocks"]);
        expect(await storage.getItem(listKey("a"))).toEqual(["x", "y"]);
    });

    test("a Firefox content script skips the lock and still runs updates one at a time", async () => {
        vi.stubEnv("BROWSER", "firefox");
        expect(location.protocol).not.toBe("moz-extension:");
        const request = stubLocks();
        const {sync} = createWindow({lock: "refresher:blocks"});
        await Promise.all([sync.update("a", (list) => [...list, "x"]), sync.update("a", (list) => [...list, "y"])]);
        expect(request).not.toHaveBeenCalled();
        expect(await storage.getItem(listKey("a"))).toEqual(["x", "y"]);
    });

    test("a failed write rolls the store back to the stored list", async () => {
        const {sync, lists} = createWindow();
        await storage.setItem(listKey("a"), ["stored"]);
        await sync.load();
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.spyOn(storage, "setItem").mockRejectedValueOnce(new Error("quota"));
        const saving = sync.update("a", (list) => [...list, "new"]);
        expect(lists().a).toEqual(["stored", "new"]);
        await expect(saving).rejects.toThrow("quota");
        expect(lists().a).toEqual(["stored"]);
        expect(await storage.getItem(listKey("a"))).toEqual(["stored"]);
    });

    test("load replaces the store only when the stored list differs", async () => {
        const {sync, set} = createWindow();
        await storage.setItem(listKey("a"), ["x"]);
        await sync.load();
        expect(set).toHaveBeenCalledTimes(1);
        await sync.load();
        expect(set).toHaveBeenCalledTimes(1);
    });

    test("load hands non-list keys their raw stored value, null when nothing is stored", async () => {
        const defaults = vi.fn();
        const meta = vi.fn();
        const META_KEY: StorageItemKey = "local:test:meta";
        const {sync} = createWindow({extra: {[DEFAULTS_KEY]: defaults, [META_KEY]: meta}});
        await storage.setItem(DEFAULTS_KEY, {NICK: "CONTAIN"});
        await sync.load();
        expect(defaults.mock.calls).toEqual([[{NICK: "CONTAIN"}]]);
        expect(meta.mock.calls).toEqual([[null]]);
    });
});

describe("storageSync", () => {
    test("load reports every key, null when nothing is stored", async () => {
        await storage.setItem(KEY_A, 1);
        const onChange = vi.fn();
        const sync = storageSync([KEY_A, KEY_B], onChange);
        await sync.load();
        expect(onChange.mock.calls).toEqual([[KEY_A, 1], [KEY_B, null]]);
    });

    test("save keeps changes quiet while a write is pending, then reloads once", async () => {
        const onChange = vi.fn();
        const sync = storageSync([KEY_A], onChange);
        await sync.start();
        onChange.mockClear();
        const write = gate();
        const saving = sync.save(() => write.promise, "failure");
        await storage.setItem(KEY_A, 1);
        expect(onChange).not.toHaveBeenCalled();
        write.finish();
        await saving;
        expect(onChange.mock.calls).toEqual([[KEY_A, 1]]);
    });

    test("overlapping saves reload only after the last one finishes", async () => {
        const onChange = vi.fn();
        const reads = vi.spyOn(storage, "getItems");
        const sync = storageSync([KEY_A], onChange);
        const firstWrite = gate();
        const secondWrite = gate();
        const first = sync.save(() => firstWrite.promise, "failure");
        const second = sync.save(() => secondWrite.promise, "failure");
        firstWrite.finish();
        await first;
        // 아직 쓰기가 남아 있으면 읽지도 않습니다 - 읽어도 apply는 건너뜁니다.
        expect(onChange).not.toHaveBeenCalled();
        expect(reads).not.toHaveBeenCalled();
        secondWrite.finish();
        await second;
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(reads).toHaveBeenCalledTimes(1);
    });

    test("a failed write reloads the stored value so the store drops what was never saved, then rethrows", async () => {
        await storage.setItem(KEY_A, "stored");
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const onChange = vi.fn();
        const sync = storageSync([KEY_A], onChange);
        await expect(sync.save(async () => {
            throw new Error("boom");
        }, "failure")).rejects.toThrow("boom");
        expect(onChange.mock.calls).toEqual([[KEY_A, "stored"]]);
    });

    test("start watches first and then reads once, however many times it is called", async () => {
        await storage.setItem(KEY_A, 1);
        const onChange = vi.fn();
        const sync = storageSync([KEY_A], onChange);
        await Promise.all([sync.start(), sync.start()]);
        expect(onChange.mock.calls).toEqual([[KEY_A, 1]]);
        await storage.setItem(KEY_A, 2);
        expect(onChange.mock.calls).toEqual([[KEY_A, 1], [KEY_A, 2]]);
    });

    test("start doesn't let its read overwrite a change that arrived while the read was in flight", async () => {
        await storage.setItem(KEY_A, 1);
        const read = storage.getItems.bind(storage);
        const delivery = gate();
        vi.spyOn(storage, "getItems").mockImplementationOnce(async (keys) => {
            const captured = await read(keys);
            await delivery.promise;
            return captured;
        });
        const onChange = vi.fn();
        const sync = storageSync([KEY_A], onChange);
        const starting = sync.start();
        await storage.setItem(KEY_A, 2);
        delivery.finish();
        await starting;
        expect(onChange.mock.calls).toEqual([[KEY_A, 2]]);
    });

    test("after a failed first read, start releases its watches so the retry doesn't watch twice", async () => {
        vi.spyOn(storage, "getItems").mockRejectedValueOnce(new Error("read failed"));
        const onChange = vi.fn();
        const sync = storageSync([KEY_A], onChange);
        await expect(sync.start()).rejects.toThrow("read failed");
        await sync.start();
        await storage.setItem(KEY_A, 1);
        expect(onChange.mock.calls).toEqual([[KEY_A, null], [KEY_A, 1]]);
    });

    test("aborting the signal stops the watch", async () => {
        const controller = new AbortController();
        const onChange = vi.fn();
        const sync = storageSync([KEY_A], onChange);
        await sync.start(controller.signal);
        controller.abort();
        await storage.setItem(KEY_A, 1);
        expect(onChange.mock.calls).toEqual([[KEY_A, null]]);
    });

    test("an already aborted signal watches nothing", async () => {
        const controller = new AbortController();
        controller.abort();
        const onChange = vi.fn();
        const sync = storageSync([KEY_A], onChange);
        await sync.start(controller.signal);
        await storage.setItem(KEY_A, 1);
        expect(onChange.mock.calls).toEqual([[KEY_A, null]]);
    });

    test("a tab restored from bfcache (pageshow with persisted) reloads the changes it missed", async () => {
        const onChange = vi.fn();
        const sync = storageSync([KEY_A], onChange);
        await sync.start();
        // bfcache 탭은 저장소 변경을 못 받습니다: 감시 리스너가 없는 상태로 흉내냅니다.
        fakeBrowser.storage.local.onChanged.removeAllListeners();
        await storage.setItem(KEY_A, 1);
        window.dispatchEvent(pageshow(false));
        await flush();
        expect(onChange).toHaveBeenCalledTimes(1);
        window.dispatchEvent(pageshow(true));
        await flush();
        expect(onChange.mock.calls).toEqual([[KEY_A, null], [KEY_A, 1]]);
    });
});
