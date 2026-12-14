import QuickLRU from "quick-lru";

import {http} from "@/core/http/client";
import {
    documentUrl,
    listUrl,
    pageGallery,
    queryString,
    WRITER_PARAMS,
    writerFilter,
    type WriterFilter,
    type WriterKind,
} from "@/core/http/urls";
import {checkboxFiller, highlightSearchResults, LIST_SELECTOR, notifyListReplaced, PAGING_SELECTOR, writerSelector} from "@/core/list";
import {sendMessage} from "@/core/messaging/protocol";
import {defineModule} from "@/core/module/define";
import {LIST_PAGE} from "@/core/pages";
import {ownPreviewEntry} from "@/core/preview/history";
import {reportFailure} from "@/stores/notify";
import {type SelectedUser, useUiStore} from "@/stores/ui";
import {whenDomReady, writeStyle} from "@/utils/dom";

import meta from "./meta";

// 디시 글쓴이 검색은 닉네임만 찾으므로 목록 주소에 아이디·IP를 얹고 다른 행을 숨겨 찾습니다.

const withFilter = (href: string, filter: WriterFilter): string => {
    const url = new URL(href);
    url.searchParams.set(WRITER_PARAMS[filter.kind], filter.value);
    return url.href;
};

/** 글쓴이 검색어 - 디시 검색창(search_keyword_encode)처럼 "."을 .2E로 가리고 나머지 글자는 .XX 꼴로 보냅니다. 서버가 "."을 "%"로 읽어 그냥 보내면 결과가 비는 닉네임이 있습니다. */
const nameKeyword = (nick: string): string => encodeURIComponent(nick).replace(/\./g, "%2E").replace(/%/g, ".");

/** 그 작성자의 글을 찾는 주소. nick이 있으면 글쓴이 검색으로, filter가 null이면 거르지 않습니다. */
const writerSearchUrl = (filter: WriterFilter | null, nick?: string): string => {
    const url = new URL(listUrl(location.href));
    for (const key of ["page", "s_type", "s_keyword", "search_pos", "search_head", "exception_mode", ...Object.values(WRITER_PARAMS)]) url.searchParams.delete(key);
    const base = filter ? withFilter(url.href, filter) : url.href;
    // 검색어는 searchParams가 다시 인코딩하면 디시와 다른 글자가 되어 결과가 비니 디시 인코딩 그대로 맨 뒤에 붙입니다.
    return nick ? `${base}&s_type=search_name&s_keyword=${nameKeyword(nick)}` : base;
};

/** 페이징 링크에도 작성자 거르기를 얹습니다. 디시가 만든 링크에는 없어 다음 쪽에서 풀립니다. */
const keepWriterFilter = (paging: Element, filter: WriterFilter): void => {
    for (const anchor of paging.querySelectorAll<HTMLAnchorElement>("a[href]")) {
        // 디시 링크는 상대 주소입니다. href는 절대 주소로 풀린 값이고, javascript: 링크는 건드리지 않습니다.
        if (anchor.href.startsWith("http")) anchor.href = withFilter(anchor.href, filter);
    }
};

const TYPE_NAMES: Record<WriterKind, string> = {uid: "아이디", ip: "IP"};
const ADDED_TYPE = "refresherWriterType";

/** 검색창 종류에 아이디, IP를 더합니다. 고르고 검색하면 디시 검색 대신 search를 부릅니다. */
const addWriterTypes = (filter: WriterFilter | null, search: (filter: WriterFilter) => void, signal: AbortSignal): void => {
    const layer = document.querySelector<HTMLElement>("#searchTypeLayer");
    const label = document.querySelector("#search_type_txt");
    const input = document.querySelector<HTMLInputElement>(".bottom_search input[name='search_keyword']");
    const button = document.querySelector(".bottom_search .bnt_search");
    if (!layer || !label || !input || !button) return;

    // 파이어폭스 재주입 전 인스턴스가 더한 종류는 리스너가 죽어 있습니다. 갈아끼웁니다.
    removeWriterTypes();
    for (const kind of ["uid", "ip"] as const) {
        const item = Object.assign(document.createElement("li"), {textContent: TYPE_NAMES[kind], className: ADDED_TYPE});
        item.dataset.kind = kind;
        layer.append(item);
    }

    let chosen = filter?.kind ?? null;
    if (filter) {
        label.textContent = TYPE_NAMES[filter.kind];
        input.value = filter.value;
    }

    // 디시 종류를 고르면 디시 검색으로 돌아갑니다. 디시 쪽 처리기(searchTypeSel)가 이름을 바꿉니다.
    layer.addEventListener("click", (ev) => {
        const item = ev.target instanceof Element ? ev.target.closest("li") : null;
        if (!item) return;
        const kind = item.dataset.kind;
        chosen = kind === "uid" || kind === "ip" ? kind : null;
        if (!chosen) return;
        label.textContent = TYPE_NAMES[chosen];
        layer.style.display = "none";
    }, {signal});

    // 디시의 검색 버튼, 입력칸 처리기보다 먼저 받아 막습니다.
    const submit = (ev: Event): void => {
        if (!chosen) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        search({kind: chosen, value: input.value.trim()});
    };
    button.addEventListener("click", submit, {capture: true, signal});
    input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.isComposing) submit(ev);
    }, {capture: true, signal});
};

/** 검색창에 더한 종류를 뺍니다 (모듈을 끌 때). */
const removeWriterTypes = (): void => {
    for (const item of document.querySelectorAll(`.${ADDED_TYPE}`)) item.remove();
    // 고른 종류가 빠지면 검색창 라벨을 디시 기본값으로 돌립니다.
    const label = document.querySelector("#search_type_txt");
    if (label && (label.textContent === TYPE_NAMES.uid || label.textContent === TYPE_NAMES.ip)) label.textContent = "제목+내용";
};


/** 검색 결과 행: 글(data-no)과 그 아래 댓글 행(data-cmt). 설문, AD는 뺍니다. */
const RESULT_ROW = ":scope > tr:is([data-no], [data-cmt])";
/** 이어 붙인 행. 모듈을 끄면 뺍니다. */
const ADDED_ROW = "refresherSearchAdded";
/** 작성자 거르기 중에 다른 작성자의 행을 숨기는 스타일. */
const WRITER_STYLE_ID = "refresher-search-writer";

/** 아이디, IP 검색. 아이디는 갤로그에서 닉네임을 읽어 글쓴이 검색으로 찾고, IP는 닉네임을 몰라 목록을 넘기며 거릅니다. */
const searchWriter = async (filter: WriterFilter): Promise<void> => {
    const {showToast} = useUiStore.getState();
    if (filter.kind === "ip") {
        // 디시는 유동 IP를 앞 두 자리만 보입니다.
        if (!/^\d{1,3}\.\d{1,3}$/.test(filter.value)) return showToast("IP는 123.45처럼 앞 두 자리를 입력해 주세요.", "warning");
        location.href = writerSearchUrl(filter);
        return;
    }
    if (!/^[\w.-]+$/.test(filter.value)) return showToast("아이디를 입력해 주세요.", "warning");
    try {
        const html = await sendMessage("refresher:gallogPage", filter.value);
        // 없는 아이디면 갤로그가 404를 줘 null이 옵니다.
        const nick = html === null ? undefined : new DOMParser().parseFromString(html, "text/html").querySelector(".nick_name")?.textContent?.trim();
        if (!nick) return showToast("갤로그에서 그 아이디를 찾지 못했습니다.", "warning");
        location.href = writerSearchUrl(filter, nick);
    } catch (e) {
        console.error("Gallog lookup failed:", e);
        showToast("갤로그를 불러오지 못했습니다.", "error");
    }
};

/** by가 "nick"이면 닉네임으로만 찾고, "identity"면 아이디나 IP로 거릅니다. */
const searchUserPosts = (user: SelectedUser, by: "nick" | "identity"): void => {
    if (by === "nick") {
        if (user.nick) location.href = writerSearchUrl(null, user.nick);
        return;
    }
    const filter: WriterFilter | null = user.uid ? {kind: "uid", value: user.uid} : user.ip ? {kind: "ip", value: user.ip} : null;
    if (filter) location.href = writerSearchUrl(filter, user.nick);
};

/** 작성자 거르기 목록에서 이어 붙인 행을 다시 받지 않고 다시 쓰는 시간 (ms). 그사이 다음 쪽에서 지워지거나 고쳐진 글은 이만큼 늦게 반영됩니다. */
const REUSE_TTL = 60_000;

/** 이 검색 구간(search_pos)의 마지막 페이지인지. 현재 페이지(em) 뒤에 페이지 링크가 없으면 마지막입니다. */
const isLastPage = (paging: Element): boolean => {
    const next = paging.querySelector("em")?.nextElementSibling;
    return !next || next.classList.contains("search_next");
};

export default defineModule(meta, {
    setup(ctx) {
        let removeWriterStyle: (() => void) | undefined;
        ctx.onRevoke(() => {
            removeWriterStyle?.();
            removeWriterTypes();
            // 모듈을 끄면 목록을 다시 받는 쪽이 없어 이어 붙인 다른 구간 행과 페이징이 새로고침할 때까지 남습니다.
            for (const row of document.querySelectorAll(`.${ADDED_ROW}`)) row.remove();
            for (const table of document.querySelectorAll<HTMLElement>("[data-refresher-search-empty]")) {
                table.classList.add("empty");
                delete table.dataset.refresherSearchEmpty;
            }
            const paging = document.querySelector<HTMLElement>(PAGING_SELECTOR);
            const original = paging?.dataset.refresherSearchPaging;
            if (!paging || original === undefined) return;
            paging.innerHTML = original;
            delete paging.dataset.refresherSearchPaging;
        });

        const api = {searchUserPosts};
        const filter = writerFilter();
        whenDomReady(() => addWriterTypes(filter, (next) => void searchWriter(next), ctx.signal), ctx.signal);
        if (filter) removeWriterStyle = writeStyle(WRITER_STYLE_ID, `${LIST_SELECTOR} > tr:not(:has(${writerSelector(filter)})) { display: none !important; }`);

        // 이어 붙이기는 목록 페이지의 검색 결과나 작성자 거르기에서만. 거르기만 있으면 검색이 아니라 목록 다음 쪽을 잇습니다.
        const searching = Boolean(queryString("s_keyword"));
        if (!LIST_PAGE.test(documentUrl.pathname) || (!searching && !filter)) return api;
        // 거르면 이 작성자의 글만 셉니다. 다른 작성자의 행은 숨겨 있으니 그만큼 더 이어야 쪽이 찹니다.
        const counted = (row: HTMLElement): boolean => Boolean(row.dataset.no) && (!filter || row.querySelector(writerSelector(filter)) !== null);

        const gallery = pageGallery ?? "";
        // 받은 검색 페이지(결과 행, 페이징). 새로고침 모듈이 목록을 갈아끼워 다시 이을 때 요청을 건너뜁니다.
        const pages = new QuickLRU<string, { rows: HTMLTableRowElement[]; paging: string }>({maxSize: ctx.settings.maxSearches});
        ctx.onSettingsChanged(() => pages.resize(ctx.settings.maxSearches));
        // 행을 붙이면 같은 tbody로 필터가 다시 불리므로 한 번만 채웁니다.
        const filled = new WeakSet<HTMLElement>();
        let running: AbortController | null = null;
        // 거르기만 하는 목록에서 이어 붙인 행과 그때의 1쪽. 1쪽이 그대로면 REUSE_TTL 동안은 다시 받지 않고 옮겨 옵니다.
        let lastFill: { key: string; rows: HTMLTableRowElement[]; paging: string; at: number } | null = null;

        const fill = async (list: HTMLElement): Promise<void> => {
            if (filled.has(list)) return;
            filled.add(list);
            // 파이어폭스 재주입 전 인스턴스가 이미 이어 붙인 목록입니다.
            if (list.querySelector(`.${ADDED_ROW}`)) return;

            running?.abort();
            running = null;

            // 구간의 마지막 페이지에서만 잇습니다. 중간 페이지에서 이으면 그 뒤 페이지를 건너뜁니다.
            const paging = document.querySelector<HTMLElement>(PAGING_SELECTOR);
            if (!paging) return;
            // 모듈을 끄면 되돌릴 이 목록의 페이징. 앞 목록에서 둔 것은 새로고침 모듈이 페이징을 맞추면서 낡았으니 덮습니다.
            paging.dataset.refresherSearchPaging = paging.innerHTML;
            if (filter) keepWriterFilter(paging, filter);
            if (searching && !isLastPage(paging)) return;

            const target = Number(document.querySelector<HTMLInputElement>("#list_num")?.value) || 50;
            const own = Array.from(list.querySelectorAll<HTMLElement>(":scope > tr")).filter(counted);
            // 이미 있는 글 번호. 행마다 querySelector로 찾으면 행 수의 제곱만큼 돕니다.
            const present = new Set(Array.from(list.querySelectorAll<HTMLElement>(":scope > tr[data-no]"), (row) => row.dataset.no));
            // 제목·제목+내용 검색 결과는 디시가 표 밖(#kakao_seach_list)에 그려 표가 비어 있습니다. 이을 행이 없으면 다음 검색 구간을 받지 않습니다.
            // shortcut: 제목 검색 결과는 잇지 않습니다. 디시가 결과를 표 안에 다시 그리면 이 가드를 뗍니다.
            if (searching && own.length === 0) return;
            let count = own.length;
            if (count >= target) return;

            // 미리보기가 열려 있으면 주소창은 글 주소입니다. 연 앞의 목록 주소(back)로 봐야 닫은 뒤에도 키가 맞습니다.
            const here = ownPreviewEntry(history.state)?.back?.url ?? location.href;
            const key = `${here}|${own.map((row) => row.dataset.no).join(",")}`;
            if (!searching && lastFill?.key === key && Date.now() - lastFill.at < REUSE_TTL) {
                // 1쪽에 올라온 다른 사람 글은 이미 이 목록에 있습니다.
                const rows = lastFill.rows.filter((row) => !present.has(row.dataset.no));
                list.append(...rows);
                paging.innerHTML = lastFill.paging;
                if (filter) keepWriterFilter(paging, filter);
                lastFill.rows = rows;
                if (rows.length > 0) notifyListReplaced(gallery);
                return;
            }
            lastFill = null;

            const keyword = document.querySelector<HTMLInputElement>("#sch_q")?.value ?? "";
            const commentSearch = queryString("s_type") === "search_comment";
            const fillCheckbox = checkboxFiller(list, commentSearch);

            const max = ctx.settings.maxSearches;
            const status = Object.assign(document.createElement("p"), {className: "refresherSearchStatus"});
            paging.after(status);
            let added = 0;
            // 거르기만 하는 목록의 다음 쪽은 새 글에 밀리므로 받아 둔 옛 쪽을 버리고 다시 받습니다.
            if (!searching) pages.clear();

            // 받으러 가기 직전에 만듭니다. 위 가드에서 돌아갈 때 ctx.signal에 합성 signal을 남기지 않습니다.
            const controller = new AbortController();
            running = controller;
            const signal = AbortSignal.any([ctx.signal, controller.signal]);

            try {
                for (let step = 1; step <= max && count < target; step++) {
                    // 검색은 다음 검색 구간, 거르기만 하는 목록은 다음 쪽입니다.
                    const next = paging.querySelector<HTMLAnchorElement>(searching ? "a.search_next" : "em + a");
                    if (!next) break;

                    status.textContent = `${searching ? "다음 검색" : "다음 쪽 확인"} 중... (${step}/${max})`;
                    let page = pages.get(next.href);
                    if (!page) {
                        const dom = new DOMParser().parseFromString(await http.get(next.href, {signal}).text(), "text/html");
                        const newList = dom.querySelector<HTMLElement>(LIST_SELECTOR);
                        const newPaging = dom.querySelector<HTMLElement>(PAGING_SELECTOR);
                        // 알림 페이지 같은 것은 캐시에 두지 않습니다. 두면 다시 채울 때마다 같은 오류가 납니다.
                        if (!newList || !newPaging) throw new Error("검색 결과 페이지에 목록이 없습니다.");

                        highlightSearchResults(newList, keyword, commentSearch);
                        // 행은 이 문서로 옮겨 담습니다. 받은 문서의 노드를 잡고 있으면 그 문서 전체가 남습니다.
                        const rows = Array.from(newList.querySelectorAll<HTMLTableRowElement>(RESULT_ROW), (row) => document.adoptNode(row));
                        page = {rows, paging: newPaging.innerHTML};
                        pages.set(next.href, page);
                    }

                    // 붙이면 노드가 옮겨 가므로 복제해 붙입니다. 캐시의 행은 다른 모듈이 고치지 않은 채로 다시 이을 때 씁니다.
                    for (const cached of page.rows) {
                        // 목록 쪽은 그새 새 글이 올라와 앞 쪽의 행이 다음 쪽에 다시 옵니다. 이어 붙인 행도 적어 둡니다.
                        if (!searching && cached.dataset.no) {
                            if (present.has(cached.dataset.no)) continue;
                            present.add(cached.dataset.no);
                        }
                        const row = document.importNode(cached, true);
                        // 결과가 없는 구간의 표는 디시가 empty를 붙여 칸을 250px로 키웁니다. 그대로 두면 이어 붙인 행마다 그 높이가 됩니다.
                        const empty = list.closest<HTMLElement>("table.empty");
                        if (empty) {
                            empty.classList.remove("empty");
                            empty.dataset.refresherSearchEmpty = "";
                        }
                        row.classList.add(ADDED_ROW);
                        fillCheckbox(row);
                        list.append(row);
                        if (counted(row)) count++;
                        added++;
                    }

                    // 페이징은 마지막으로 받은 구간 것으로 바꿉니다. 다음 검색, 페이지 링크가 거기서 이어집니다.
                    paging.innerHTML = page.paging;
                    if (filter) keepWriterFilter(paging, filter);
                    if (searching && !isLastPage(paging)) break;
                }
                if (!searching) lastFill = {key, rows: Array.from(list.querySelectorAll<HTMLTableRowElement>(`:scope > .${ADDED_ROW}`)), paging: paging.innerHTML, at: Date.now()};
            } catch (e) {
                if (!signal.aborted) reportFailure(e, "Search continuation failed:", "다음 검색 결과를 불러오지 못했습니다.");
            } finally {
                if (running === controller) running = null;
                status.remove();
                if (added > 0) notifyListReplaced(gallery);
            }
        };

        // 처음 목록은 페이징까지 읽은 뒤에, 그 뒤로는 새로고침 모듈이 갈아끼운 목록마다.
        whenDomReady(() => ctx.addFilter(LIST_SELECTOR, (list) => void fill(list)), ctx.signal);
        return api;
    }
});
