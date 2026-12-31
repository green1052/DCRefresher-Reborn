import {describe, expect, test} from "vitest";
import {blockingEntries, compile, isAnyBlocked, isBlocked, type BlockLists, type BlockValues} from "@/core/block";
import {BLOCK_TYPES, DEFAULT_DETECT_MODE} from "@/core/storage/items";
import type {BlockEntry, BlockType} from "@/core/storage/types";

let nextId = 0;
const entry = (content: string, fields: Partial<BlockEntry> = {}): BlockEntry => ({id: `entry-${nextId++}`, content, isRegex: false, ...fields});

/** Only `type` has entries; every type starts from the stored default modes. */
const listsWith = (type: BlockType, entries: BlockEntry[]): BlockLists => ({
    entries: {...Object.fromEntries(BLOCK_TYPES.map((other) => [other, []])), [type]: entries} as Record<BlockType, BlockEntry[]>,
    defaults: {...DEFAULT_DETECT_MODE}
});

const blocks = (entries: BlockEntry[], content: string, type: BlockType = "NICK", gallery?: string): boolean => isBlocked(listsWith(type, entries), type, content, gallery);

describe("compile", () => {
    test("compile builds the content into a search regex and a whole-match regex that keeps alternation together", () => {
        expect(compile(entry("alice"))).toEqual({regex: /alice/, anchored: /^(?:alice)$/});
        expect(compile(entry("ad|min", {isRegex: true}))).toEqual({regex: /ad|min/, anchored: /^(?:ad|min)$/});
    });

    test.each(["(", "[a-z", "\\"])("compile returns null for the invalid pattern %j", (content) => {
        expect(compile(entry(content, {isRegex: true}))).toBeNull();
    });
});

describe("isBlocked", () => {
    test.each([
        {mode: "SAME", content: "alice", blocked: true},
        {mode: "SAME", content: "alic", blocked: false},
        {mode: "SAME", content: "Alice", blocked: false},
        {mode: "NOT_SAME", content: "alice", blocked: false},
        {mode: "NOT_SAME", content: "alic", blocked: true},
        {mode: "CONTAIN", content: "xalicex", blocked: true},
        {mode: "CONTAIN", content: "bob", blocked: false},
        {mode: "NOT_CONTAIN", content: "xalicex", blocked: false},
        {mode: "NOT_CONTAIN", content: "bob", blocked: true}
    ] as const)("a $mode entry 'alice' against $content is blocked: $blocked", ({mode, content, blocked}) => {
        expect(blocks([entry("alice", {mode})], content)).toBe(blocked);
    });

    test.each([
        {mode: "SAME", content: "ad", blocked: true},
        {mode: "SAME", content: "admin", blocked: false},
        {mode: "NOT_SAME", content: "ad", blocked: false},
        {mode: "NOT_SAME", content: "admin", blocked: true},
        {mode: "CONTAIN", content: "admin", blocked: true},
        {mode: "CONTAIN", content: "xyz", blocked: false},
        {mode: "NOT_CONTAIN", content: "admin", blocked: false},
        {mode: "NOT_CONTAIN", content: "xyz", blocked: true}
    ] as const)("a $mode regex entry 'ad|min' against $content is blocked: $blocked", ({mode, content, blocked}) => {
        expect(blocks([entry("ad|min", {isRegex: true, mode})], content)).toBe(blocked);
    });

    test("an IP entry that is contained in the value stops at digit boundaries, unlike the other types", () => {
        const ip = entry("1.2.3.4", {mode: "CONTAIN"});
        expect(blocks([ip], "1.2.3.4", "IP")).toBe(true);
        expect(blocks([ip], "(1.2.3.4)", "IP")).toBe(true);
        expect(blocks([ip], "1.2.3.45", "IP")).toBe(false);
        expect(blocks([ip], "11.2.3.45", "IP")).toBe(false);

        // Only a trailing digit gets a boundary, so a prefix entry may end with a dot.
        const prefix = entry("1.2.3.", {mode: "CONTAIN"});
        expect(blocks([prefix], "1.2.3.45", "IP")).toBe(true);
        expect(blocks([prefix], "11.2.3.45", "IP")).toBe(false);

        // The same boundary serves NOT_*, and another type matches by plain inclusion.
        expect(blocks([entry("1.2.3.4", {mode: "NOT_CONTAIN"})], "11.2.3.45", "IP")).toBe(true);
        expect(blocks([ip], "11.2.3.45", "TEXT")).toBe(true);
    });

    test("an entry counts in its own type only, where an entry without a mode follows the type's default", () => {
        const lists = listsWith("NICK", [entry("spam")]);
        expect(isBlocked(lists, "NICK", "xspamx")).toBe(false);
        expect(isBlocked(lists, "TEXT", "spam")).toBe(false);
        expect(blocks([entry("spam")], "xspamx", "TEXT")).toBe(true);
        expect(blocks([entry("42")], "142", "ID")).toBe(false);
    });

    test("an entry without a mode follows the type's default even after the default changes for the same list", () => {
        const lists = listsWith("NICK", [entry("alice")]);
        expect(isBlocked(lists, "NICK", "alice")).toBe(true);
        expect(isBlocked(lists, "NICK", "alic")).toBe(false);

        lists.defaults.NICK = "NOT_SAME";
        expect(isBlocked(lists, "NICK", "alice")).toBe(false);
        expect(isBlocked(lists, "NICK", "alic")).toBe(true);
    });

    test("an entry saved for one gallery counts only there, and extra is a display name that plays no part", () => {
        const entries = [entry("alice", {gallery: "dark", extra: "앨리스"}), entry("bob", {mode: "NOT_SAME", gallery: "dark"})];
        // Outside "dark" neither entry counts, so the allow list blocks nobody.
        expect(blocks(entries, "alice")).toBe(false);
        expect(blocks(entries, "carol")).toBe(false);
        // In "dark" alice is blocked, and so is everyone but bob.
        expect(blocks(entries, "alice", "NICK", "dark")).toBe(true);
        expect(blocks(entries, "carol", "NICK", "dark")).toBe(true);
        expect(blocks(entries, "bob", "NICK", "dark")).toBe(false);
        expect(blocks([entry("alice")], "alice", "NICK", "comedy")).toBe(true);
    });

    describe("NOT_* entries form an allow list", () => {
        test("one NOT_* entry matching is enough to allow the value, and none matching blocks it", () => {
            const entries = [entry("alice", {mode: "NOT_SAME"}), entry("bo", {mode: "NOT_CONTAIN"})];
            expect(blocks(entries, "bob")).toBe(false);
            expect(blocks(entries, "alice")).toBe(false);
            expect(blocks(entries, "carol")).toBe(true);
        });

        test("a SAME or CONTAIN hit stays blocked even when the allow list matches", () => {
            const entries = [entry("bo", {mode: "CONTAIN"}), entry("zed", {mode: "NOT_CONTAIN"})];
            expect(blocks(entries, "zed")).toBe(false);
            expect(blocks(entries, "bozed")).toBe(true);
            expect(blocks(entries, "alice")).toBe(true);
            expect(blocks([entry("bo", {mode: "SAME"}), entry("b", {mode: "NOT_CONTAIN"})], "bo")).toBe(true);
            expect(blocks([entry("bo", {mode: "CONTAIN"}), entry("o", {mode: "NOT_CONTAIN"})], "bo")).toBe(true);
        });

        test("an invalid regex never matches: it blocks nothing as a normal entry and, as NOT_*, joins no allow list", () => {
            expect(blocks([entry("(", {isRegex: true, mode: "CONTAIN"})], "anything")).toBe(false);
            expect(blocks([entry("(", {isRegex: true, mode: "NOT_CONTAIN"})], "anything")).toBe(false);
            expect(blocks([entry("(", {isRegex: true, mode: "NOT_SAME"})], "anything")).toBe(false);
        });

        test("blockingEntries reports the NOT_* entries, after the hits, only when none of them matched", () => {
            const alice = entry("alice", {mode: "NOT_SAME"});
            const bo = entry("bo", {mode: "CONTAIN"});
            const carol = entry("carol", {mode: "NOT_SAME"});
            const lists = listsWith("NICK", [alice, bo, carol]);
            const reported = (values: BlockValues): (string | undefined)[][] => blockingEntries(lists, values).map(({type, entry}) => [type, entry.content]);

            expect(reported({NICK: "bob", IP: ""})).toEqual([["NICK", "bo"], ["NICK", "alice"], ["NICK", "carol"]]);
            expect(reported({NICK: "alic"})).toEqual([["NICK", "alice"], ["NICK", "carol"]]);
            expect(reported({NICK: "alice"})).toEqual([]);
            expect(reported({NICK: "carol"})).toEqual([]);
            expect(blockingEntries(lists, {NICK: "alic"})).toEqual([{type: "NICK", entry: alice}, {type: "NICK", entry: carol}]);
        });

        test("a value that is empty is never blocked, so an allow list cannot block a user who has no IP", () => {
            const lists = listsWith("IP", [entry("1.", {mode: "NOT_CONTAIN"})]);
            expect(isBlocked(lists, "IP", "")).toBe(false);
            expect(isAnyBlocked(lists, {NICK: null, IP: undefined})).toBe(false);
            expect(isAnyBlocked(lists, {NICK: undefined, IP: ""})).toBe(false);
            expect(isAnyBlocked(lists, {NICK: null, IP: "1.2.3.4"})).toBe(false);
            expect(isAnyBlocked(lists, {NICK: undefined, IP: "3.4.5.6"})).toBe(true);
        });
    });
});
