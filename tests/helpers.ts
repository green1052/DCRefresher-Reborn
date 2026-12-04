import {fakeBrowser} from "wxt/testing/fake-browser";

import {rawKey} from "@/core/storage/items";

/** Smallest Web Locks: requests with the same name run one at a time, in order. The test runtime has no navigator.locks. */
export const installLocks = (): void => {
    const tails = new Map<string, Promise<unknown>>();
    const request = (name: string, run: () => Promise<unknown>): Promise<unknown> => {
        const tail = (tails.get(name) ?? Promise.resolve()).catch(() => undefined).then(run);
        tails.set(name, tail);
        return tail;
    };
    Object.defineProperty(navigator, "locks", {value: {request}, configurable: true});
};

/** The value a `local:` key holds in the fake browser's storage, read without wxt/storage. */
export const storedValue = async (key: `local:${string}`): Promise<unknown> => (await fakeBrowser.storage.local.get(rawKey(key)))[rawKey(key)];
