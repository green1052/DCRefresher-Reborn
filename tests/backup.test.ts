import {createHash} from "node:crypto";
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi} from "vitest";
import {fakeBrowser} from "wxt/testing/fake-browser";
import {readCloudBackup, runBackup} from "@/core/backup";
import {backupStorage} from "@/core/storage/items";

/** Block entries with a sha256 hex content: gzip cannot shrink one below ~32 bytes, so 1000 of them need several chunks. */
const bigList = (count: number) =>
    Array.from({length: count}, (_, index) => ({id: `id-${index}`, content: createHash("sha256").update(String(index)).digest("hex"), isRegex: false}));
const withoutIds = (list: ReturnType<typeof bigList>) => list.map(({content, isRegex}) => ({content, isRegex}));

describe("cloud backup (browser.storage.sync)", () => {
    beforeAll(() => {
        // Node 27 has no static Response.bytes(), which core/backup.ts gzips with. Stand in with its one-line definition for this file only.
        vi.stubGlobal("Response", Object.assign(class extends Response {}, {
            bytes: async (body: BodyInit | null) => new Uint8Array(await new Response(body).arrayBuffer())
        }));
    });
    afterAll(() => vi.unstubAllGlobals());

    beforeEach(() => {
        fakeBrowser.reset();
        // The fake browser does not implement getKeys(): the stored keys are the keys.
        vi.spyOn(fakeBrowser.storage.local, "getKeys").mockImplementation(async () => Object.keys(await fakeBrowser.storage.local.get(null)));
        vi.spyOn(fakeBrowser.storage.sync, "getKeys").mockImplementation(async () => Object.keys(await fakeBrowser.storage.sync.get(null)));
    });
    afterEach(() => vi.restoreAllMocks());

    test("large data is split into gzip+base64 chunks under a meta record and reads back unchanged", async () => {
        const entries = bigList(1000);
        await fakeBrowser.storage.local.set({
            "refresher:modules": {block: true, write: false},
            "refresher:block:NICK": entries,
            "refresher:memo:UID": {"123": {text: "memo", color: "#f00"}},
            "refresher:module:block:settings": {mode: "all"},
            // Never backed up: DB, module cache, a removed module's settings.
            "refresher:db:meta": {version: "1", lastUpdate: 0},
            "refresher:module:block:data": {cached: true},
            "refresher:module:gone:settings": {old: true}
        });

        await runBackup("manual");

        const stored: Record<string, unknown> = await fakeBrowser.storage.sync.get(null);
        const meta = stored["backup"] as Record<string, unknown>;
        const chunkKeys = Object.keys(stored).filter((key) => key.startsWith("backup:"));
        const chunks = chunkKeys.map((key) => stored[key] as string);
        const encoded = chunks.join("");

        // Chunks are backup:0.., all but the last of one size, each small enough for the per-item sync quota.
        expect(chunkKeys).toEqual(chunkKeys.map((_, index) => `backup:${index}`));
        expect(new Set(chunks.slice(0, -1).map((chunk) => chunk.length)).size).toBe(1);
        expect(Math.max(...chunks.map((chunk) => chunk.length)) + "backup:0".length + 2).toBeLessThanOrEqual(fakeBrowser.storage.sync.QUOTA_BYTES_PER_ITEM);
        expect(meta).toMatchObject({
            format: 1,
            chunks: chunks.length,
            size: encoded.length,
            hash: createHash("sha256").update(Uint8Array.fromBase64(encoded)).digest("hex"),
            device: await backupStorage.device().getValue()
        });
        // The other slot is not touched.
        expect(Object.keys(stored).some((key) => key.startsWith("autoBackup"))).toBe(false);

        expect(await readCloudBackup("manual")).toEqual({
            createdAt: meta["createdAt"],
            data: {
                "refresher:modules": {block: true, write: false},
                // Backup targets only, and block entry ids are stripped (the reader assigns new ones).
                "refresher:block:NICK": withoutIds(entries),
                "refresher:memo:UID": {"123": {text: "memo", color: "#f00"}},
                "refresher:module:block:settings": {mode: "all"}
            }
        });
    });

    test("a wrong hash, a corrupted chunk or a missing chunk makes the read throw", async () => {
        await fakeBrowser.storage.local.set({"refresher:modules": {block: true}});
        await runBackup("manual");
        const original: Record<string, unknown> = await fakeBrowser.storage.sync.get(null);
        const meta = original["backup"];
        const chunk = original["backup:0"] as string;

        await fakeBrowser.storage.sync.set({backup: {...(meta as object), hash: "0".repeat(64)}});
        await expect(readCloudBackup("manual")).rejects.toThrow("백업 데이터가 맞지 않습니다");

        await fakeBrowser.storage.sync.set({backup: meta, "backup:0": (chunk[0] === "A" ? "B" : "A") + chunk.slice(1)});
        await expect(readCloudBackup("manual")).rejects.toThrow("백업 데이터가 맞지 않습니다");

        await fakeBrowser.storage.sync.set({"backup:0": "not base64!!"});
        await expect(readCloudBackup("manual")).rejects.toThrow("백업 데이터가 맞지 않습니다");

        await fakeBrowser.storage.sync.remove("backup:0");
        await expect(readCloudBackup("manual")).rejects.toThrow("백업 조각이 빠져 있습니다");
    });

    test("chunks left over from a previous, larger backup are removed", async () => {
        await fakeBrowser.storage.local.set({"refresher:block:NICK": bigList(1000)});
        await runBackup("manual");
        expect(await fakeBrowser.storage.sync.getKeys()).toContain("backup:1");

        await fakeBrowser.storage.local.set({"refresher:block:NICK": bigList(5)});
        await runBackup("manual");

        expect((await fakeBrowser.storage.sync.getKeys()).toSorted()).toEqual(["backup", "backup:0"]);
        expect((await readCloudBackup("manual"))?.data).toEqual({"refresher:block:NICK": withoutIds(bigList(5))});
    });

    test("leftover chunks are kept when another device replaced the slot before the cleanup", async () => {
        await fakeBrowser.storage.local.set({"refresher:block:NICK": bigList(1000)});
        await runBackup("manual");
        const realSet = fakeBrowser.storage.sync.set.bind(fakeBrowser.storage.sync);
        // Right after this device's write lands, another device uploads its own backup into the same slot.
        vi.spyOn(fakeBrowser.storage.sync, "set").mockImplementation(async (items) => {
            await realSet(items);
            const meta = (await fakeBrowser.storage.sync.get("backup")).backup as Record<string, unknown>;
            await realSet({backup: {...meta, createdAt: Number(meta["createdAt"]) + 1, device: "other-device"}});
        });

        await fakeBrowser.storage.local.set({"refresher:block:NICK": bigList(5)});
        await runBackup("manual");

        // backup:1.. are this device's leftovers, but they may now be the other device's chunks.
        expect(await fakeBrowser.storage.sync.getKeys()).toContain("backup:1");
    });

    test("a backup made by a newer format is rejected instead of being read as data", async () => {
        await fakeBrowser.storage.local.set({"refresher:modules": {block: true}});
        await runBackup("manual");
        const meta = (await fakeBrowser.storage.sync.get("backup")).backup as Record<string, unknown>;

        await fakeBrowser.storage.sync.set({backup: {...meta, format: 2}});

        await expect(readCloudBackup("manual")).rejects.toThrow("새 버전 확장에서 만든 백업입니다");
    });

    test("an empty local state overwrites the cloud auto backup with {} - core never pauses auto backup itself", async () => {
        await fakeBrowser.storage.local.set({"refresher:modules": {block: true}});
        await backupStorage.auto().setValue(true);
        await runBackup("auto");
        expect((await readCloudBackup("auto"))?.data).toEqual({"refresher:modules": {block: true}});

        // Settings cleared. The options page switches auto backup off right before such a write; the background would upload this a minute later.
        await fakeBrowser.storage.local.remove("refresher:modules");
        await runBackup("auto");

        expect((await readCloudBackup("auto"))?.data).toEqual({});
        expect(await backupStorage.auto().getValue()).toBe(true);
    });

    describe("a run that fails on a quota", () => {
        /** Make the next storage.sync.set() fail the way the browser does when its quota is exceeded. */
        const rejectNextSyncWrite = () => {
            vi.spyOn(console, "error").mockImplementation(() => undefined);
            return vi.spyOn(fakeBrowser.storage.sync, "set").mockRejectedValueOnce(new Error("QUOTA_BYTES quota exceeded"));
        };

        test("a rejected write leaves the previous backup intact and readable, and the failure is recorded", async () => {
            await fakeBrowser.storage.local.set({"refresher:modules": {block: true}});
            await runBackup("manual");
            const previous: Record<string, unknown> = await fakeBrowser.storage.sync.get(null);
            await fakeBrowser.storage.local.set({"refresher:modules": {block: false}});
            const set = rejectNextSyncWrite();

            await expect(runBackup("manual")).rejects.toThrow("QUOTA_BYTES");

            // Every chunk and the meta go in that one call, so a rejected call leaves none of the new backup behind.
            expect(set).toHaveBeenCalledTimes(1);
            expect(await fakeBrowser.storage.sync.get(null)).toEqual(previous);
            expect(await readCloudBackup("manual")).toMatchObject({data: {"refresher:modules": {block: true}}});
            expect(await backupStorage.error().getValue()).toBe("저장 공간이 부족합니다.");
        });

        test("the next successful run replaces the backup with the new data and clears the recorded failure", async () => {
            await fakeBrowser.storage.local.set({"refresher:modules": {block: true}});
            await runBackup("manual");
            await fakeBrowser.storage.local.set({"refresher:modules": {block: false}});
            rejectNextSyncWrite();
            await expect(runBackup("manual")).rejects.toThrow("QUOTA_BYTES");

            await runBackup("manual");

            expect((await readCloudBackup("manual"))?.data).toEqual({"refresher:modules": {block: false}});
            expect(await backupStorage.error().getValue()).toBe("");
            expect((await fakeBrowser.storage.sync.getKeys()).toSorted()).toEqual(["backup", "backup:0"]);
        });

        test("a failed cleanup of leftover chunks after the write doesn't fail the backup, and the next run removes them", async () => {
            await fakeBrowser.storage.local.set({"refresher:block:NICK": bigList(1000)});
            await runBackup("manual");
            await fakeBrowser.storage.local.set({"refresher:block:NICK": bigList(5)});
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            vi.spyOn(fakeBrowser.storage.sync, "remove").mockRejectedValueOnce(new Error("MAX_WRITE_OPERATIONS_PER_MINUTE quota exceeded"));

            await runBackup("manual");

            expect((await readCloudBackup("manual"))?.data).toEqual({"refresher:block:NICK": withoutIds(bigList(5))});
            expect(await backupStorage.error().getValue()).toBe("");
            expect(await fakeBrowser.storage.sync.getKeys()).toContain("backup:1");

            await runBackup("manual");
            expect((await fakeBrowser.storage.sync.getKeys()).toSorted()).toEqual(["backup", "backup:0"]);
        });
    });
});
