import {describe, expect, test} from "vitest";
import {candidateKey, createIpLookup, encodeIpData, parseIpData, type CompactIpData, type IpCandidate} from "@/core/ipdb";

const kt: IpCandidate = {org: "KT", country: "", vpn: false};
const lg: IpCandidate = {org: "LG U+", country: "", vpn: false};
const softbank: IpCandidate = {org: "", country: "일본", vpn: true};

/** The a.b.0.0/16 prefix → the table slot its lookups read. */
const slot = (a: number, b: number): number => a * 256 + b;

/** runs is the base64 of the u16 words [start₀..startₙ₋₁, value₀..valueₙ₋₁]: where each run of equal table values begins, and its value + 1 (0 = no data). */
const decodeRuns = (runs: string): {starts: number[]; values: number[]} => {
    const words = new Uint16Array(Uint8Array.fromBase64(runs).buffer);
    const count = words.length / 2;
    return {starts: Array.from(words.slice(0, count)), values: Array.from(words.slice(count))};
};

const encodeRuns = (starts: number[], values: number[]): string => new Uint8Array(Uint16Array.from([...starts, ...values]).buffer).toBase64();

/** What the background and then a page do with ip.json: the text is validated, then the lookup a page queries is built from it. */
const lookupFor = (prefixes: Map<number, IpCandidate[]>): ((ip: string) => IpCandidate[] | undefined) => {
    const data = parseIpData(JSON.stringify({...encodeIpData(prefixes), version: "2026-12-15T09:00"}));
    if (!data) throw new Error("parseIpData rejected what encodeIpData produced");
    return createIpLookup(data);
};

describe("encodeIpData", () => {
    test("an empty table, or one whose only prefix has no candidates, is one run of no data", () => {
        const noData = {runs: expect.any(String), orgs: [], countries: [], meta: [], lists: []};
        const data = encodeIpData(new Map());

        expect(data).toEqual(noData);
        expect(decodeRuns(data.runs)).toEqual({starts: [0], values: [0]});
        expect(encodeIpData(new Map([[slot(1, 2), []]]))).toEqual(data);
        expect(lookupFor(new Map())("1.2.3.4")).toBeUndefined();
    });

    test("adjacent prefixes with the same candidates form one run, overlapping but different sets get their own, and each distinct list is stored once", () => {
        const prefixes = new Map<number, IpCandidate[]>([
            [10, [kt]], [11, [kt]],
            [12, [lg]],
            [13, [kt, lg]], [14, [kt, lg]],
            [15, [lg, kt]],
            [16, [kt]],
            [20, [kt, lg]]
        ]);
        const data = encodeIpData(prefixes);

        expect(decodeRuns(data.runs)).toEqual({starts: [0, 10, 12, 13, 15, 16, 17, 20, 21], values: [0, 1, 2, 3, 4, 1, 0, 3, 0]});
        expect(data).toMatchObject({orgs: ["KT", "LG U+"], countries: [""], meta: [0, 0, 0, 1, 0, 0], lists: [[0, 1], [1, 0]]});

        const lookup = lookupFor(prefixes);
        expect(lookup("0.11.9.9")).toEqual([{org: "KT", vpn: false}]);
        expect(lookup("0.13.0.0")).toEqual([{org: "KT", vpn: false}, {org: "LG U+", vpn: false}]);
        expect(lookup("0.15.0.0")).toEqual([{org: "LG U+", vpn: false}, {org: "KT", vpn: false}]);
        expect(lookup("0.17.0.0")).toBeUndefined();
        expect(lookup("0.20.0.0")).toEqual([{org: "KT", vpn: false}, {org: "LG U+", vpn: false}]);
    });

    test("candidateKey treats a missing org or country as an empty one, so both are one candidate", () => {
        expect(candidateKey({org: "", country: "", vpn: false})).toBe(candidateKey({vpn: false}));
        expect(candidateKey({country: "일본", vpn: false})).not.toBe(candidateKey({vpn: false}));
        expect(candidateKey({vpn: true})).not.toBe(candidateKey({vpn: false}));

        // One meta triple for the two spellings of the same candidate.
        expect(encodeIpData(new Map([[1, [{org: "", country: "", vpn: false}]], [2, [{vpn: false}]]])).meta).toHaveLength(3);
    });
});

describe("createIpLookup", () => {
    test("a prefix looks up the candidates it was encoded with, in order, and a prefix that was not encoded has none", () => {
        const lookup = lookupFor(new Map([
            [slot(1, 2), [kt]],
            [slot(1, 3), [softbank, kt]],
            [0, [{org: "Unknown", vpn: false}]],
            [65535, [kt]]
        ]));

        // "" comes back as no org and as Korea (no country), which is what the badge code expects.
        expect(lookup("1.2.3.4")).toEqual([{org: "KT", vpn: false}]);
        expect(lookup("1.3.200.1")).toEqual([{country: "일본", vpn: true}, {org: "KT", vpn: false}]);
        expect(lookup("0.0.0.0")).toEqual([{org: "Unknown", vpn: false}]);
        expect(lookup("255.255.255.255")).toEqual([{org: "KT", vpn: false}]);
        expect(lookup("1.4.1.1")).toBeUndefined();
    });

    test("only the first two octets matter: a.b is slot a*256+b, and anything out of range or not a number has no data", () => {
        const lookup = lookupFor(new Map([[slot(0, 0), [kt]], [slot(1, 2), [lg]], [slot(255, 255), [softbank]]]));

        expect(lookup("1.2.0.0")).toEqual([{org: "LG U+", vpn: false}]);
        expect(lookup("1.2.199.255")).toEqual([{org: "LG U+", vpn: false}]);
        expect(lookup("0.0.0.0")).toEqual([{org: "KT", vpn: false}]);
        expect(lookup("255.255.255.255")).toEqual([{country: "일본", vpn: true}]);

        // Not given to the encoder, so excluded.
        expect(lookup("1.20.1.1")).toBeUndefined();
        expect(lookup("2.1.1.1")).toBeUndefined();

        for (const ip of ["", "1", "abc", "256.1.1.1", "1.256.1.1", "-1.2.3.4", "1e99.1.1.1"]) {
            expect(lookup(ip), ip).toBeUndefined();
        }
    });

    test("createIpLookup throws instead of quietly shifting the table when runs is not a well-formed list of runs", () => {
        const data = encodeIpData(new Map([[0, [kt]]]));
        const broken = (runs: string): CompactIpData => ({...data, runs});
        const message = "IP 데이터 형식이 올바르지 않습니다";

        // An odd number of words.
        expect(() => createIpLookup(broken(encodeRuns([0], [])))).toThrow(message);
        // A start that does not move forward.
        expect(() => createIpLookup(broken(encodeRuns([0, 10, 10], [1, 1, 1])))).toThrow(message);
        // A value past the last meta and list.
        expect(() => createIpLookup(broken(encodeRuns([0, 10], [1, 2])))).toThrow(message);
        expect(() => createIpLookup(broken("not base64!!"))).toThrow();
    });
});

describe("parseIpData", () => {
    const valid = {runs: "AAAA", orgs: ["KT"], countries: [""], meta: [0, 0, 0], lists: []};

    test("a compact record comes back as it was written, version included", () => {
        expect(parseIpData(JSON.stringify({...valid, version: "2026-12-15T09:00"}))).toEqual({...valid, version: "2026-12-15T09:00"});
    });

    test("empty text, or a record of the previous format, is null: there is no data to look up", () => {
        expect(parseIpData("")).toBeNull();
        expect(parseIpData(JSON.stringify({version: "2026-01-01T09:00", table: "AAAA", orgs: ["KT"], countries: [""], meta: [0, 0, 0], lists: []}))).toBeNull();
    });

    test.each([
        ["an array", []],
        ["null", null],
        ["a record without runs", {orgs: [], countries: [], meta: [], lists: []}],
        ["runs that are not a string", {...valid, runs: 0}],
        ["a version that is not a string", {...valid, version: 2}],
        ["a non-string org", {...valid, orgs: ["KT", 1]}],
        ["a non-string country", {...valid, countries: [null]}],
        ["meta whose length is not a multiple of three", {...valid, meta: [0, 0]}],
        ["a non-number in meta", {...valid, meta: [0, "0", 0]}],
        ["an org number past orgs", {...valid, meta: [1, 0, 0]}],
        ["a country number past countries", {...valid, meta: [0, 1, 0]}],
        ["a fractional meta number", {...valid, meta: [0.5, 0, 0]}],
        ["lists that are not an array", {...valid, lists: {}}],
        ["a list that is not numbers", {...valid, lists: [["0"]]}],
        ["a list number past meta", {...valid, lists: [[1]]}],
        ["a negative list number", {...valid, lists: [[-1]]}]
    ])("parseIpData gives null for %s", (_, data) => {
        expect(parseIpData(JSON.stringify(data))).toBeNull();
    });

    test("text that is not JSON at all throws, which the background reports as a failed update", () => {
        expect(() => parseIpData("<html>")).toThrow();
    });
});
