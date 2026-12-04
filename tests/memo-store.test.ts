// @vitest-environment happy-dom
// initMemosStore() listens for pageshow on window, which the node environment lacks.
import {afterEach, beforeEach, describe, expect, test, vi} from "vitest";
import {fakeBrowser} from "wxt/testing/fake-browser";
import {findMemo, initMemosStore, useMemosStore} from "@/stores/memos";
import {memoMapKey, rawKey} from "@/core/storage/items";
import type {MemoEntry} from "@/core/storage/types";
import {installLocks, storedValue} from "@/tests/helpers";

const NOW = 1_760_000_000_000;
const memo = (text: string): MemoEntry => ({text, color: "#f00"});

// The store is a module singleton: every test starts from its initial state, as a fresh page would.
const initial = useMemosStore.getState();

describe("useMemosStore", () => {
    beforeEach(() => {
        fakeBrowser.reset();
        installLocks();
        vi.setSystemTime(NOW);
        useMemosStore.setState({memos: initial.memos});
    });
    afterEach(() => {
        vi.useRealTimers();
        Reflect.deleteProperty(navigator, "locks");
        vi.restoreAllMocks();
    });

    test("setMemo persists the memo with the time it was added, and editing it keeps that time", async () => {
        await useMemosStore.getState().setMemo("UID", "42", {text: "first", color: "#f00"});
        expect(await storedValue(memoMapKey("UID"))).toEqual({"42": {text: "first", color: "#f00", added: NOW}});

        vi.setSystemTime(NOW + 60_000);
        await useMemosStore.getState().setMemo("UID", "42", {text: "edited", color: "#00f"});

        expect(await storedValue(memoMapKey("UID"))).toEqual({"42": {text: "edited", color: "#00f", added: NOW}});
        expect(useMemosStore.getState().memos.UID).toEqual(await storedValue(memoMapKey("UID")));
    });

    test("removeMemo removes the memo from storage and leaves the other memos alone", async () => {
        await useMemosStore.getState().setMemo("NICK", "alice", memo("a"));
        await useMemosStore.getState().setMemo("NICK", "bob", memo("b"));

        await useMemosStore.getState().removeMemo("NICK", "alice");

        expect(await storedValue(memoMapKey("NICK"))).toEqual({bob: {text: "b", color: "#f00", added: NOW}});
        expect(useMemosStore.getState().memos.NICK).toEqual(await storedValue(memoMapKey("NICK")));
    });

    test("findMemo prefers the UID memo, then the IP memo, then the nick memo", async () => {
        const user = {uid: "42", ip: "1.2.3.4", nick: "writer"};
        await useMemosStore.getState().setMemo("NICK", user.nick, memo("by nick"));
        await useMemosStore.getState().setMemo("IP", user.ip, memo("by ip"));
        await useMemosStore.getState().setMemo("UID", user.uid, memo("by uid"));

        expect(findMemo(user)?.text).toBe("by uid");
        await useMemosStore.getState().removeMemo("UID", user.uid);
        expect(findMemo(user)?.text).toBe("by ip");
        await useMemosStore.getState().removeMemo("IP", user.ip);
        expect(findMemo(user)?.text).toBe("by nick");
        await useMemosStore.getState().removeMemo("NICK", user.nick);
        expect(findMemo(user)).toBeUndefined();
    });

    test("findMemo skips a memo saved for another gallery, so the next key's memo wins", async () => {
        const user = {uid: "42", ip: "1.2.3.4"};
        await useMemosStore.getState().setMemo("UID", user.uid, {...memo("for comedy"), gallery: "comedy"});
        await useMemosStore.getState().setMemo("IP", user.ip, memo("everywhere"));

        expect(findMemo(user, "comedy")?.text).toBe("for comedy");
        expect(findMemo(user, "program")?.text).toBe("everywhere");
        expect(findMemo(user)?.text).toBe("everywhere");
    });

    test("a nick that is a prototype key (constructor, __proto__, toString) is no memo unless one was saved under it", async () => {
        await useMemosStore.getState().setMemo("NICK", "alice", memo("a"));

        expect(findMemo({nick: "constructor"})).toBeUndefined();
        expect(findMemo({nick: "__proto__"})).toBeUndefined();
        expect(findMemo({nick: "toString"})).toBeUndefined();

        await useMemosStore.getState().setMemo("NICK", "__proto__", memo("saved"));
        expect(Object.keys((await storedValue(memoMapKey("NICK"))) as object).toSorted()).toEqual(["__proto__", "alice"]);
        expect(findMemo({nick: "__proto__"})?.text).toBe("saved");
    });

    test("initMemosStore reads the stored memos, then follows changes made elsewhere", async () => {
        await fakeBrowser.storage.local.set({[rawKey(memoMapKey("UID"))]: {"42": {text: "stored", color: "#f00"}}});

        await initMemosStore();

        expect(useMemosStore.getState().memos).toEqual({UID: {"42": {text: "stored", color: "#f00"}}, IP: {}, NICK: {}});

        await fakeBrowser.storage.local.set({[rawKey(memoMapKey("IP"))]: {"1.2.3.4": {text: "elsewhere", color: "#00f"}}});
        expect(useMemosStore.getState().memos.IP).toEqual({"1.2.3.4": {text: "elsewhere", color: "#00f"}});
    });
});
