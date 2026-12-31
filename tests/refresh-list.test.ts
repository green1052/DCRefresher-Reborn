// @vitest-environment happy-dom
import {beforeEach, describe, expect, test} from "vitest";
import {insertionOf, replaceList} from "@/features/refresh/list";

/** A list row the way DCInside prints it: data-no, number cell, title link, the three count cells. */
const row = (no: number, archived = false): HTMLTableRowElement => {
    const row = document.createElement("tr");
    row.dataset.no = String(no);
    row.classList.toggle("refresherDeleted", archived);
    row.innerHTML = `<td class="gall_num">${no}</td><td class="gall_tit"><a href="/board/view?id=gallery&no=${no}">제목 ${no}</a></td><td class="gall_count">1</td><td class="gall_recommend">0</td><td class="reply_num">[2]</td>`;
    return row;
};

const range = (from: number, to: number): number[] => Array.from({length: to - from + 1}, (_, index) => from + index);

/** A mounted list table body holding the rows. */
const board = (rows: HTMLElement[]): HTMLTableSectionElement => {
    const tbody = document.createElement("tbody");
    tbody.append(...rows);
    document.body.appendChild(document.createElement("table")).appendChild(tbody);
    return tbody;
};

const keys = (list: Element): (string | undefined)[] => Array.from(list.children, (child) => (child as HTMLElement).dataset.no);

/** A polling refresh of the same, unfiltered first page with the deleted-article archive on. */
const poll = {navigated: false, search: undefined, searchType: null, fadeIn: false, keepDeleted: true};

describe("insertionOf", () => {
    test("finds where new rows were inserted at one spot and as many were cut from the bottom", () => {
        expect(insertionOf(["3", "2", "1"], ["5", "4", "3", "2", "1"])).toEqual({at: 0, count: 2});
    });

    test("an identical list is an insertion of zero rows", () => {
        expect(insertionOf(["3", "2", "1"], ["3", "2", "1"])).toEqual({at: 3, count: 0});
    });

    test("rows appended past the end of a short list count as the insertion", () => {
        expect(insertionOf(["1", "2"], ["1", "2", "3", "4"])).toEqual({at: 2, count: 2});
    });

    test("an unrelated list or one that lost a row in the middle is not an insertion", () => {
        expect(insertionOf(["3", "2", "1"], ["9", "8", "7"])).toBeNull();
        expect(insertionOf(["3", "2", "1"], ["4", "3", "1"])).toBeNull();
    });
});

describe("replaceList", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
    });

    test("keeps the live bottom row when a new post arrives and an archived row makes the list longer", () => {
        const oldRows = [row(1), row(5, true), row(6), row(7)];
        const bottom = oldRows[3]!;
        const oldList = board(oldRows);
        const newList = board([row(8), row(1), row(6), row(7)]);

        const {added, changed} = replaceList(oldList, newList, poll);

        // The archived row stays in place and the list is one row longer than before; nothing live is cut.
        expect(keys(oldList)).toEqual(["8", "1", "5", "6", "7"]);
        expect(oldList.children[4]).toBe(bottom);
        expect(oldList.children[2]?.classList.contains("refresherDeleted")).toBe(true);
        expect(added.map((entry) => entry.dataset.no)).toEqual(["8"]);
        expect(changed).toBe(true);
    });

    test("on a full page the row pushed off the bottom goes and the live row above it stays", () => {
        const oldRows = [...range(1, 4).map((no) => row(no)), row(5, true), ...range(6, 100).map((no) => row(no))];
        const pushedOff = oldRows[99]!;
        const stays = oldRows[98]!;
        const oldList = board(oldRows);
        const newList = board([row(103), row(102), ...range(1, 4).map((no) => row(no)), ...range(6, 99).map((no) => row(no))]);

        replaceList(oldList, newList, poll);

        expect(keys(oldList)).toEqual(["103", "102", ...range(1, 99).map(String)]);
        expect(stays.isConnected).toBe(true);
        expect(pushedOff.isConnected).toBe(false);
    });

    test("still trims a row pulled up from the next page, then stops at a row the old list had", () => {
        const oldRows = [...range(1, 4).map((no) => row(no)), row(5, true), ...range(6, 100).map((no) => row(no))];
        const bottom = oldRows[99]!;
        const oldList = board(oldRows);
        // Post 10 was deleted and 101 posted: the server fills the page with 201, the first row of page 2.
        const newList = board([row(101), ...range(1, 4).map((no) => row(no)), ...range(6, 9).map((no) => row(no)), ...range(11, 100).map((no) => row(no)), row(201)]);

        replaceList(oldList, newList, poll);

        expect(keys(oldList)).toEqual(["101", ...range(1, 100).map(String)]);
        expect(oldList.children[10]?.classList.contains("refresherDeleted")).toBe(true);
        expect(bottom.isConnected).toBe(true);
    });

    test("a navigated load swaps the whole list and keeps nothing as deleted", () => {
        const oldList = board([row(1), row(2), row(3)]);
        const newList = board([row(4), row(1), row(2)]);

        const {added, changed} = replaceList(oldList, newList, {...poll, navigated: true});

        expect(newList.isConnected).toBe(true);
        expect(oldList.isConnected).toBe(false);
        expect(newList.querySelector(".refresherDeleted")).toBeNull();
        expect(added.map((entry) => entry.dataset.no)).toEqual(["4"]);
        expect(changed).toBe(true);
    });

    test("without the archive a row lost from the middle swaps the whole list", () => {
        const oldList = board([row(1), row(2), row(3)]);
        const newList = board([row(1), row(3)]);

        replaceList(oldList, newList, {...poll, keepDeleted: false});

        expect(newList.isConnected).toBe(true);
        expect(oldList.isConnected).toBe(false);
    });
});
