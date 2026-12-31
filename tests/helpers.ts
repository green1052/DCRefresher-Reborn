import {vi, type Mock} from "vitest";
import {fakeBrowser} from "wxt/testing/fake-browser";

import {rawKey} from "@/core/storage/items";
import {LOCK_PORT} from "@/core/storage/sync";

type Request = Mock<(name: string, callback: () => Promise<unknown>) => Promise<unknown>>;

/** The browser's navigator.locks: a request with the same name runs its callback only once the previous one has settled. */
const stubRequest = (): Request => {
    const tails = new Map<string, Promise<unknown>>();
    const request = vi.fn((name: string, callback: () => Promise<unknown>): Promise<unknown> => {
        const run = (tails.get(name) ?? Promise.resolve()).then(callback, callback);
        tails.set(name, run.catch(() => undefined));
        return run;
    });
    Object.defineProperty(navigator, "locks", {value: {request}, configurable: true});
    return request;
};

/** navigator.locks plus the port a DC tab opens to have the background hold a lock on its behalf. */
export const stubLocks = () => {
    const request = stubRequest();
    // Like the background: when the name's turn comes it says "held" and holds the lock until the port closes.
    const connect = vi.spyOn(fakeBrowser.runtime, "connect").mockImplementation(((info: {name?: string}) => {
        const name = (info.name ?? "").slice(LOCK_PORT.length);
        const listeners = new Set<(message: unknown) => void>();
        const disconnects = new Set<() => void>();
        let open = true;
        const port = {
            onMessage: {
                addListener: (listener: (message: unknown) => void): void => {
                    listeners.add(listener);
                },
                removeListener: (listener: (message: unknown) => void): void => {
                    listeners.delete(listener);
                }
            },
            onDisconnect: {
                addListener: (listener: () => void): void => {
                    disconnects.add(listener);
                },
                removeListener: (listener: () => void): void => {
                    disconnects.delete(listener);
                }
            },
            postMessage: (message: unknown): void => {
                if (open) queueMicrotask(() => {
                    if (open) for (const listener of listeners) listener(message);
                });
            },
            disconnect: (): void => {
                if (!open) return;
                open = false;
                for (const listener of disconnects) listener();
            }
        };
        void request(name, async () => {
            port.postMessage("held");
            await new Promise<void>((resolve) => disconnects.add(resolve));
        });
        return port;
    }) as never) as Mock<(info: {name?: string}) => unknown>;
    return {request, connect};
};

/** Smallest Web Locks for tests that only need writes to line up. The test runtime has no navigator.locks. */
export const installLocks = (): void => {
    stubLocks();
};

/** The value a `local:` key holds in the fake browser's storage, read without wxt/storage. */
export const storedValue = async (key: `local:${string}`): Promise<unknown> => (await fakeBrowser.storage.local.get(rawKey(key)))[rawKey(key)];
