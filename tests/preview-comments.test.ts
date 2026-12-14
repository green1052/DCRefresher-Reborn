// @vitest-environment happy-dom
// @/core/http/urls reads location when it loads, which the node environment lacks.
import {afterEach, beforeEach, describe, expect, test, vi} from "vitest";
import {fetchComments} from "@/core/preview/request";
import type {DcinsideComment, GalleryPreData, PostInfo} from "@/core/preview/types";

// Only the network is replaced (formBody stays, it builds the request): post(url, {body, signal}) answers with json(), as ky does.
type Post = (url: string, options: {body: URLSearchParams; signal: AbortSignal}) => {json: () => Promise<unknown>};
const {post} = vi.hoisted(() => ({post: vi.fn<Post>()}));
vi.mock("@/core/http/client", async (importOriginal) => ({...(await importOriginal<typeof import("@/core/http/client")>()), ajax: {post}}));

const preData = (commentCount: number): GalleryPreData => ({gallery: "comedy", id: "1234", link: "https://gall.dcinside.com/comedy", notice: false, recommend: false, type: "", commentCount});
const postInfo: Pick<PostInfo, "commentId" | "commentNo" | "esno"> = {esno: "token"};
const signal = (): AbortSignal => new AbortController().signal;
const comment = (no: string): DcinsideComment => ({no, c_no: "0", depth: 0, user_id: "", name: "nick", ip: "", memo: `comment ${no}`, is_delete: "0", date_time: "2026.01.01 00:00:00"});
/** One comment page as dcinside returns it. */
const page = (comments: unknown[], pagination: string | null = null, allowReply = true): Record<string, unknown> => ({comments, pagination, allow_reply: allowReply ? "1" : "0"});
/** dcinside's page links: fetchComments reads the last page number from viewComments(n, ...). */
const pagination = (last: number): string => Array.from({length: last}, (_, index) => `<a onclick="viewComments(${index + 1}, 'comedy', '1234')">${index + 1}</a>`).join("");
/** 1 up to count. */
const numbers = (count: number): number[] => Array.from({length: count}, (_, index) => index + 1);

/** What each comment_page gets. */
const pages = new Map<number, unknown>();
const answer = (_url: string, {body}: {body: URLSearchParams}): {json: () => Promise<unknown>} => ({json: () => Promise.resolve(pages.get(Number(body.get("comment_page"))))});
/** The comment_page of every request, in the order they were sent. */
const requestedPages = (): number[] => post.mock.calls.map(([, {body}]) => Number(body.get("comment_page")));

beforeEach(() => {
    pages.clear();
    post.mockReset();
    post.mockImplementation(answer);
    // dcBody reads the CSRF cookie; there is none.
    vi.stubGlobal("cookieStore", {get: async () => undefined});
});
afterEach(() => vi.unstubAllGlobals());

describe("fetchComments", () => {
    test("merges the pages into one list: one comment per number, in number order", async () => {
        pages.set(1, page([comment("3"), comment("10")], pagination(3)));
        pages.set(2, page([comment("2"), comment("10"), comment("9")]));
        pages.set(3, page([comment("100"), comment("1")]));

        const {list} = await fetchComments(preData(250), postInfo, signal());

        expect(list.map(({no}) => no)).toEqual(["1", "2", "3", "9", "10", "100"]);
        expect(requestedPages()).toEqual([1, 2, 3]);
    });

    test("takes allowReply from the first page, and lets replies when the page does not say", async () => {
        pages.set(1, page([comment("2")], null, false));
        pages.set(2, page([comment("1")], null, true));

        expect((await fetchComments(preData(150), postInfo, signal())).allowReply).toBe(false);

        pages.set(1, {comments: [comment("1")]});
        expect((await fetchComments(preData(150), postInfo, signal())).allowReply).toBe(true);
    });

    test.each([[null, false], [1, false], [10, false], [11, true]] as const)("requests at most 10 pages, and marks the list truncated only when the pagination goes past page 10 (last page %j)", async (last, truncated) => {
        pages.set(1, page([comment("1")], last === null ? null : pagination(last)));
        const requested = numbers(last === null ? 1 : Math.min(10, last));
        for (const no of requested.slice(1)) pages.set(no, page([comment(String(no))]));

        const result = await fetchComments(preData(50), postInfo, signal());

        expect(result.truncated).toBe(truncated);
        expect(result.list.map(({no}) => no)).toEqual(requested.map(String));
        expect(requestedPages()).toEqual(requested);
    });

    test("requests page 1 and the pages guessed from the comment count together, then only the pages the pagination shows beyond them", async () => {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        post.mockImplementation((_url, {body}) => {
            const no = Number(body.get("comment_page"));
            // Page 1 waits: the guessed pages must be on their way before it arrives.
            const json = () => (no === 1 ? gate.then(() => page([comment("1")], pagination(5))) : Promise.resolve(page([comment(String(no))])));
            return {json};
        });

        const pulling = fetchComments(preData(250), postInfo, signal());
        await vi.waitFor(() => expect(requestedPages()).toEqual([1, 2, 3]));
        release();
        await pulling;
        expect(requestedPages()).toEqual([1, 2, 3, 4, 5]);

        // A guess above the pagination's last page adds nothing: those pages were already requested (and come back empty).
        post.mockImplementation(answer);
        pages.set(1, page([comment("1")], pagination(2)));
        pages.set(2, page([comment("2")]));
        for (const no of numbers(10).slice(2)) pages.set(no, page([]));
        await fetchComments(preData(950), postInfo, signal());
        expect(requestedPages().slice(5)).toEqual(numbers(10));
    });

    test("keeps only entries whose no is a string, and takes a null comments list as empty", async () => {
        pages.set(1, page([comment("2"), {no: 2}, {memo: "no number"}, null], null, false));

        const {list, allowReply} = await fetchComments(preData(0), postInfo, signal());
        expect(list).toEqual([comment("2")]);
        expect(allowReply).toBe(false);

        pages.set(1, {comments: null, allow_reply: "1"});
        expect(await fetchComments(preData(0), postInfo, signal())).toEqual({list: [], allowReply: true, truncated: false});
    });

    test.each([
        ["an HTML error page", "<html><body>갱신 차단</body></html>"],
        ["a text", "false"],
        ["a comments field that is not a list", {comments: "no"}],
        ["a list", []]
    ] as const)("fails with '댓글 목록이 아닙니다' when a page is %s", async (_, body) => {
        pages.set(1, body);

        await expect(fetchComments(preData(0), postInfo, signal())).rejects.toThrow("댓글 목록이 아닙니다");
    });

    test("fails with the failure of the page that failed, and aborts the pages sent with it", async () => {
        pages.set(1, page([comment("1")], pagination(3)));
        let aborted = false;
        post.mockImplementation((url, {body, signal: pageSignal}) => {
            const no = Number(body.get("comment_page"));
            if (no === 2) return {json: () => Promise.reject(new Error("Too Many Requests"))};
            if (no === 3) return {json: () => new Promise<unknown>((_, reject) => pageSignal.addEventListener("abort", () => {
                aborted = true;
                reject(new DOMException("Aborted", "AbortError"));
            }))};
            return answer(url, {body});
        });

        await expect(fetchComments(preData(300), postInfo, signal())).rejects.toThrow("Too Many Requests");
        expect(aborted).toBe(true);
    });

    test("asks in the post's own comment gallery and number when it has them, else in the gallery and post itself", async () => {
        pages.set(1, page([comment("1")]));

        await fetchComments(preData(0), {commentId: "mini", commentNo: "99", esno: "token"}, signal());
        await fetchComments({...preData(0), link: "https://gall.dcinside.com/mgallery/comedy"}, postInfo, signal());

        expect(post.mock.calls.map(([, {body}]) => Object.fromEntries(body))).toEqual([
            {ci_t: "", _GALLTYPE_: "G", id: "comedy", no: "1234", cmt_id: "mini", cmt_no: "99", e_s_n_o: "token", comment_page: "1"},
            {ci_t: "", _GALLTYPE_: "M", id: "comedy", no: "1234", cmt_id: "comedy", cmt_no: "1234", e_s_n_o: "token", comment_page: "1"}
        ]);
    });

    test("returns undefined after page 1 alone when the newest comment is not newer than skipIfUnchangedFrom", async () => {
        pages.set(1, page([comment("12"), comment("7")], pagination(3)));

        expect(await fetchComments(preData(0), postInfo, signal(), "12")).toBeUndefined();
        expect(await fetchComments(preData(0), postInfo, signal(), "15")).toBeUndefined();
        expect(requestedPages()).toEqual([1, 1]);
    });

    test("fetches the other pages and returns the whole list when page 1 has a newer comment", async () => {
        pages.set(1, page([comment("13"), comment("12")], pagination(2)));
        pages.set(2, page([comment("11")]));

        const fresh = await fetchComments(preData(0), postInfo, signal(), "12");

        expect(fresh?.list.map(({no}) => no)).toEqual(["11", "12", "13"]);
        expect(requestedPages()).toEqual([1, 2]);
    });

    test("counts an empty page 1 (every comment deleted) as a change: an empty list, not undefined", async () => {
        pages.set(1, page([], null, false));

        expect(await fetchComments(preData(0), postInfo, signal(), "12")).toEqual({list: [], allowReply: false, truncated: false});
        expect(requestedPages()).toEqual([1]);
    });
});
