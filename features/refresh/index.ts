import {BLURRED_ROW_SELECTOR} from "@/core/block";
import {http} from "@/core/http/client";
import {isViewPage, listUrl, mergeParamURL, pageGallery, pagePostNo, queryString, rowPostNo, writerFilter} from "@/core/http/urls";
import {checkboxFiller, highlightSearchResults, LIST_SELECTOR, notifyListReplaced, PAGING_SELECTOR, writerSelector} from "@/core/list";
import {defineModule} from "@/core/module/define";
import {getModuleApi} from "@/core/module/registry";
import {ownPreviewEntry} from "@/core/preview/history";
import {useUiStore} from "@/stores/ui";
import {hasModifier, isTyping, smoothScroll, whenDomReady} from "@/utils/dom";
import {hash53, sha256} from "@/utils/misc";
import meta, {type Ctx} from "./meta";

/** 목록 요청 하나의 제한 (머리 제한 15초 + 본문 수신 시간). */
const LIST_TIMEOUT = 30_000;
/** 같은 요청을 다시 보내지 않는 최소 간격. */
const MINIMUM_REFRESH_INTERVAL = 2000;

/** 스케줄러와 로더가 함께 읽고 쓰는 상태. */
interface RefreshState {
    paused: boolean;
    lastRefresh: number;
    /** 새 글 없이 끝난 자동 새로고침 수. 주기를 배수까지 늘리고 사용자 활동이 0으로 되돌린다. */
    quiet: number;
    /** 페이지를 넘긴 주소. 그 목록으로 갈아끼운 직후 목록 위로 스크롤한다. */
    scrollAfter: string | null;
    /** 글 보기 페이지에서 목록이 화면 밖인지. */
    offscreen: boolean;
    /** 목록이 화면 밖이라 건너뛴 자동 새로고침이 있는지. 다시 보이면 곧바로 받는다. */
    missed: boolean;
}

type UnseenCounter = ReturnType<typeof createUnseenCounter>;

const createListLoader = (ctx: Ctx, state: RefreshState, unseen: UnseenCounter, gallery: string) => {
    let originalLocation = location.href;
    let loading = false;
    let timerRerun = false;
    /** 연달아 실패한 목록 요청 수. 실패할 때마다 자동 새로고침 주기가 두 배가 된다. */
    let failures = 0;
    /** 진행 중인 목록 요청. 주소가 바뀌면 끊는다. */
    let inflight: AbortController | null = null;
    /** 지난번 목록 tbody의 SHA-256. 같으면 파싱·교체를 건너뛴다 (HTML을 들고 있으면 탭마다 150KB를 붙잡는다). */
    let lastListHash = "";

    // 목록을 갈아끼우면 안 되는 때. 응답을 기다리는 동안 생길 수 있어 응답을 받은 뒤에도 본다.
    const holdList = (customURL?: string, force?: boolean): boolean => {
        // 커서, :focus-visible이 목록 위에 있으면 건너뛴다. 숨은 탭엔 옛 :hover가 남아 보지 않는다.
        if (!force) {
            const list = ctx.settings.pauseOnHover && !document.hidden ? document.querySelector(LIST_SELECTOR) : null;
            if (list && (list.matches(":hover") || list.querySelector(":focus-visible"))) return true;
        }

        // 목록 표 안의 체크박스, 유저 메뉴가 열려 있으면 갈아끼우지 않는다.
        const held = !customURL && document.querySelector(".gall_list:not([id]) :is(.article_chkbox:checked, .user_data.add)") !== null;
        // 강제 로드(Alt+R, 미리보기 관리 동작 뒤)는 다시 시도하지 않아 말없이 버리면 지운 글이 목록에 남은 채 아무 반응이 없다.
        if (held && force) useUiStore.getState().showToast("고른 글이나 열린 유저 메뉴가 있어 글 목록을 새로고침하지 않았습니다.", "warning");
        return held;
    };

    const load = async (customURL?: string, force?: boolean): Promise<boolean> => {
        // 먼저 바꿔 다음 새로고침부터 새 주소를 받게 한다. 진행 중인 응답은 지난 주소라 끊는다.
        if (customURL && customURL !== originalLocation) {
            originalLocation = customURL;
            inflight?.abort();
        }

        // 모듈을 끈 뒤 남은 타이머, 재시도가 부른 것. 겹치는 요청은 자동은 버리고 강제는 끝난 뒤 다시 받는다.
        if (loading && force) timerRerun = true;
        if (ctx.signal.aborted || loading) return false;
        // 강제 로드는 숨은 탭에서도 받고, 일시정지·최소 간격을 넘긴다. 미룬 것(rerun)을 버리면 옛 목록이 그대로 남는다.
        if (!force && (document.hidden && !ctx.settings.backgroundRefresh
            || Date.now() - state.lastRefresh < MINIMUM_REFRESH_INTERVAL || state.paused)) return false;
        // 새 글은 1페이지에만 들어온다. 뒤 페이지는 갈아끼워 봐야 행이 밀려 읽던 글이 다음 페이지로 사라질 뿐이다.
        if (!force) {
            const page = new URL(originalLocation).searchParams.get("page");
            if (page && page !== "1") return false;

            // 미리보기 창이 목록을 덮고 있는 동안 받아 봐야 볼 사람이 없다. 창을 닫으면 catchUp이 곧바로 받는다.
            if (state.offscreen || getModuleApi("preview")?.isOpen()) {
                state.missed = true;
                return false;
            }
        }

        if (holdList(customURL, force)) return false;

        loading = true;
        // 기다리는 동안 뒤로 가기, 페이지 이동으로 originalLocation이 바뀔 수 있어 요청한 주소를 고정한다.
        const target = originalLocation;
        const controller = new AbortController();
        inflight = controller;

        const fail = (): false => {
            failures++;
            // 사용자가 한 이동, 새로고침이 실패하면 주소만 바뀌고 목록은 그대로라 알린다.
            if (force) useUiStore.getState().showToast("글 목록을 불러오지 못했습니다.", "error");
            return false;
        };

        try {
            state.lastRefresh = Date.now();

            // ky 재시도는 Retry-After를 기다려 요청이 묶이므로 자동 새로고침은 retry 없이 armNext가 주기를 늘린다.
            const response = await http.get(listUrl(target), {
                signal: controller.signal,
                totalTimeout: LIST_TIMEOUT,
                ...(force ? {} : {retry: 0})
            }).text();

            // 목록이 그대로면 파싱, 교체를 건너뛴다. 응답 전체는 요청마다 바뀌는 값(s_key)이 있어 목록 표의 tbody만 비교한다.
            const table = response.indexOf(LIST_TABLE);
            // 표를 못 찾으면 -1로 둔다. indexOf(..., -1)은 처음부터 찾아 다른 tbody를 목록으로 잡는다.
            const start = table === -1 ? -1 : response.indexOf("<tbody", table);
            const end = start === -1 ? -1 : response.indexOf("</tbody>", start);
            // 표가 없거나 잘린 응답(</tbody> 없음)은 문서 전체를 파싱한다.
            const listHtml = end === -1 ? "" : response.slice(start, end);
            const listHash = listHtml && await sha256(new TextEncoder().encode(listHtml));
            // 그사이 주소가 바뀌었거나 모듈을 껐으면 지난 주소의 목록이라 버린다.
            if (target !== originalLocation || ctx.signal.aborted) return false;
            if (!customURL && listHash && listHash === lastListHash) {
                failures = 0;
                state.quiet = force ? 0 : state.quiet + 1;
                unseen.count([]);
                return true;
            }
            // 응답을 기다리는 동안 커서를 올리거나 체크했으면 버린다. lastListHash를 아직 바꾸지 않아야 다음 주기에 이 목록이 들어간다.
            if (holdList(customURL, force)) return false;

            // 자동 새로고침은 목록 표만 파싱하고, 검색·거르기·이동·실패 뒤엔 문서 전체를 파싱해 페이징도 맞춘다.
            const filter = writerFilter(target);
            const writer = filter !== null;
            const partial = !force && failures === 0 && !queryString("s_keyword") && !writer && listHtml;
            const dom = new DOMParser().parseFromString(partial ? `<table class="gall_list">${listHtml}` : response, "text/html");

            const oldList = document.querySelector<HTMLElement>(LIST_SELECTOR);
            const newList = dom.querySelector<HTMLElement>(LIST_SELECTOR);

            syncPaging(dom);

            // 목록 없는 응답(오류, 차단 안내 페이지)도 실패로 쳐서 주기를 늘린다.
            if (!oldList || !newList) return fail();
            failures = 0;

            const {added: newPostList, changed} = replaceList(oldList, newList, {
                navigated: Boolean(customURL),
                // 작성자 거르기도 검색처럼 통째로 바꾼다. 제자리에서 고치면 검색 모듈이 이어 붙인 행이 어긋난다.
                search: queryString("s_keyword") ? document.querySelector<HTMLInputElement>("#sch_q")?.value ?? "" : writer ? "" : undefined,
                searchType: new URL(target).searchParams.get("s_type"),
                fadeIn: ctx.settings.fadeIn,
                // 삭제된 글 보존은 미리보기 archiveArticle 설정을 따르고, 빠진 글이 지워진 글인 목록에서만 한다.
                keepDeleted: getModuleApi("preview")?.archiveArticle() === true && isWholeFirstPage(target)
            });
            lastListHash = listHash;
            // 수만 고쳤으면 차단, 메모 표시를 다시 걸 행이 없으니 알리지 않는다. 알리면 주기마다 배경 왕복, 페이지 주입이 생긴다.
            if (changed) {
                notifyListReplaced(gallery);
                unseen.showMark();
            }

            if (target === state.scrollAfter) {
                state.scrollAfter = null;
                document.querySelector(isViewPage ? ".view_bottom_btnbox" : ".page_head")?.scrollIntoView({behavior: smoothScroll(), block: "start"});
            }

            state.quiet = force || newPostList.length > 0 ? 0 : state.quiet + 1;

            // 페이지를 넘긴 목록은 모두 새 글로 잡히므로 알리지 않고, 거르기 중에는 이 작성자의 행만 조회한다.
            const checked = filter ? newPostList.filter((row) => row.querySelector(writerSelector(filter))) : newPostList;
            if (!customURL && checked.length > 0) getModuleApi("userinfo")?.checkNewPosts(checked);
            unseen.count(customURL ? [] : newPostList);

            return true;
        } catch (e) {
            // 주소가 바뀌어 끊은 요청은 실패가 아니다. 파이어폭스에선 오류 종류로 가리기 어려워 신호로 본다.
            if (controller.signal.aborted) return false;
            console.error("Refresh failed:", e);
            return fail();
        } finally {
            loading = false;
            inflight = null;
            // 넘긴 페이지의 로드가 실패했거나 건너뛰었으면 스크롤 예약을 버린다. 남기면 한참 뒤 자동 새로고침이 목록 위로 끌어올린다.
            if (target === state.scrollAfter) state.scrollAfter = null;
            if (!ctx.signal.aborted && (target !== originalLocation || timerRerun)) {
                timerRerun = false;
                // 주소가 바뀐 것은 사용자의 이동이라 그 주소를 넘겨 체크박스 가드를 건너뛴다.
                void load(target !== originalLocation ? originalLocation : undefined, true);
            }
        }
    };

    return {load, failures: (): number => failures, currentUrl: (): string => originalLocation, abort: (): void => inflight?.abort()};
};


/** 새 글 없는 자동 새로고침이 이어질 때 늘리는 주기의 상한 (배수). */
const MAXIMUM_QUIET_FACTOR = 4;
const MAXIMUM_BACKOFF_INTERVAL = 60_000;

interface RefreshApi {
    refreshLists(): Promise<void>;

    togglePause(): void;

    isPaused(): boolean;

    reload(): Promise<void>;

    catchUp(): void;
}

const applyDoNotColorVisited = (ctx: Ctx): void => {
    document.documentElement.classList.toggle("refresherDoNotColorVisited", ctx.settings.doNotColorVisited);
};

export default defineModule(meta, {
    setup(ctx) {
        ctx.onRevoke(() => {
            // 탭 제목의 새 글 수와 '여기까지 읽음' 선은 title.ts의 정리 함수(clearTitle, clearMark)가 뗀다.
            document.documentElement.classList.remove("refresherDoNotColorVisited");
            // 남긴 삭제된 글 행은 서버 목록에 없다. 모듈을 끄면 목록을 다시 받는 쪽이 없어 페이지를 새로고침할 때까지 남는다.
            for (const row of document.querySelectorAll(".refresherDeleted")) row.remove();
            for (const row of document.querySelectorAll<HTMLElement>(".refresherNewPost")) clearNewPost(row);
        });

        // 아이디, IP 검색(작성자 거르기)도 검색이다. 다시 이을 때마다 다음 쪽들을 새로 받으므로(features/search) 주기마다 돌면 요청이 몰린다.
        const searching = (): boolean => Boolean(queryString("s_keyword") || writerFilter());
        const unseen = createUnseenCounter(ctx);
        const gallery = pageGallery ?? "";
        // 스케줄러와 로더가 함께 읽고 쓰는 상태.
        const state: RefreshState = {
            paused: searching() && ctx.settings.noRefreshOnSearch,
            lastRefresh: 0,
            quiet: 0,
            scrollAfter: null,
            offscreen: false,
            missed: false
        };
        const {load, failures, currentUrl, abort} = createListLoader(ctx, state, unseen, gallery);
        let timer = 0;

        let button: HTMLButtonElement | null = null;
        const label = (): string => (state.paused ? "자동 새로고침: 꺼짐" : "자동 새로고침: 켜짐");
        const setPaused = (next: boolean): void => {
            state.paused = next;
            if (button) button.textContent = label();
        };

        // 문서를 다 읽은 뒤 넣는다. 읽는 중엔 파서가 필터를 다시 불러 목록 페이지가 늦게 열린다.
        whenDomReady(() => ctx.addFilter(
            ".page_head > .gall_issuebox",
            (element) => {
                // 이 실행의 버튼이면 둔다. 재주입 전 인스턴스가 남긴 버튼은 죽어 있어 갈아끼운다.
                if (button && element.contains(button)) return;
                element.querySelector("button[data-refresher-refresh]")?.remove();

                button = Object.assign(document.createElement("button"), {type: "button", textContent: label()});
                button.dataset.refresherRefresh = "true";
                button.addEventListener("click", () => setPaused(!state.paused));
                element.append(button);
            }
        ), ctx.signal);
        // 문서에 넣은 DOM은 onRevoke로 뗀다. addCleanup은 stopAll(확장 업데이트)에서도 도는데 그때는 페이지를 그대로 둬야 한다.
        ctx.onRevoke(() => button?.remove());

        applyDoNotColorVisited(ctx);

        // ===== 스케줄링: 주기+지터 재귀 =====
        // 첫 요청도 한 주기 뒤에 보낸다. 파싱 중인 목록을 곧바로 다시 받지 않는다.
        const armNext = (): void => {
            window.clearTimeout(timer);
            // 모듈을 껐거나 숨은 탭이면(숨은 탭 새로고침이 꺼져 있을 때) 멈춘다. 다시 보이면 onVisibilityChange가 잇는다.
            if (ctx.signal.aborted || (document.hidden && !ctx.settings.backgroundRefresh)) return;

            const rate = document.hidden ? ctx.settings.backgroundRefreshRate : ctx.settings.refreshRate;
            // 실패로 늘린 주기와 새 글이 없어 늘린 주기 중 긴 쪽을 쓴다.
            const interval = Math.max(
                rate * Math.min(1 + state.quiet / 2, MAXIMUM_QUIET_FACTOR),
                Math.min(rate * 2 ** failures(), Math.max(rate, MAXIMUM_BACKOFF_INTERVAL))
            );
            // 응답을 받은 뒤 다음 주기를 잡아야 방금 실패가 바로 반영된다.
            timer = window.setTimeout(() => void loadNow(), interval + 500 + Math.random() * 1500);
        };

        // 잡힌 주기를 버리고 곧바로 받은 뒤 다음 주기를 잡는다. load는 실패해도 false를 돌려줄 뿐 던지지 않는다.
        const loadNow = (customURL?: string, force?: boolean): Promise<boolean> => {
            window.clearTimeout(timer);
            return load(customURL, force).finally(armNext);
        };

        armNext();

        const catchUp = (): void => {
            if (!state.missed) return;
            state.missed = false;
            void loadNow();
        };

        if (isViewPage) whenDomReady(() => {
            // tbody는 새로고침마다 갈아끼우므로 그대로 남는 표를 지켜본다.
            const table = document.querySelector(LIST_SELECTOR)?.closest("table");
            if (!table) return;
            // 한 번에 여러 변화가 오면 마지막이 지금 상태다.
            const observer = new IntersectionObserver((entries) => {
                state.offscreen = entries.at(-1)?.isIntersecting === false;
                if (!state.offscreen) catchUp();
            });
            observer.observe(table);
            ctx.addCleanup(() => observer.disconnect());
        }, ctx.signal);

        ctx.onSettingsChanged((keys) => {
            if (keys.has("doNotColorVisited")) applyDoNotColorVisited(ctx);
            if (keys.has("titleCount") && !ctx.settings.titleCount) unseen.clearTitle();
            if (keys.has("readMark") && !ctx.settings.readMark) unseen.clearMark();
            // 주기 설정은 옵션 탭에서 바꾸므로 이미 잡힌 주기가 끝나기를 기다리지 않고 새 값으로 다시 잡는다.
            if (keys.has("refreshRate") || keys.has("backgroundRefresh") || keys.has("backgroundRefreshRate")) armNext();
            if (keys.has("noRefreshOnSearch") && searching()) setPaused(ctx.settings.noRefreshOnSearch);
        });

        const onVisibilityChange = (): void => {
            if (document.hidden) {
                armNext();
                return;
            }

            state.quiet = 0;
            // 실패로 주기가 늘어난 동안은 바로 받지 않는다. 탭을 오갈 때마다 요청하면 늘린 주기가 소용없다.
            if (failures() === 0) void loadNow();
            else armNext();
        };

        // 뒤로/앞으로 가기: 쌓인 주소의 목록으로 되돌린다. 미리보기 기록은 같은 목록이라 건너뛴다.
        const onPopState = (): void => {
            // 미리보기 기록은 history.state로 가린다. 행 링크는 목록 주소의 기본값 쿼리(sort_type=N, 빈 search_pos 등)를 빼서 listUrl로는 가릴 수 없다.
            if (ownPreviewEntry(history.state)) return;
            if (listUrl(location.href) === listUrl(currentUrl())) return;

            void loadNow(location.href, true);
        };

        const {signal} = ctx;
        document.addEventListener("visibilitychange", onVisibilityChange, {signal});

        // 목록 위 활동은 늘린 주기를 되돌린다. 댓글 입력은 세지 않는다 (타이핑마다 다시 잡게 된다).
        const onActivity = (ev: Event): void => {
            if (state.quiet === 0 || (ev.type === "pointerover" ? !(ev.target instanceof Element && ev.target.closest(".gall_list")) : isTyping(ev))) return;
            state.quiet = 0;
            armNext();
        };
        document.addEventListener("pointerover", onActivity, {signal, passive: true});
        document.addEventListener("keydown", onActivity, {signal, passive: true});
        window.addEventListener("popstate", onPopState, {signal});

        ctx.addCleanup(() => window.clearTimeout(timer));
        // 모듈을 끄면 받는 중인 목록도 버린다. 응답이 와서 목록을 갈아끼우지 않게 한다.
        ctx.addCleanup(abort);

        // ===== 페이지 이동 시 목록만 교체 =====
        // 문서에 리스너 하나만 위임한다. 앵커마다 붙이며 표시 속성을 남기면 페이징 박스 비교가 늘 어긋나 매번 갈아끼운다.
        const onPagingClick = (ev: MouseEvent): void => {
            // 수정키 클릭은 새 탭/창으로 열려는 것이라 가로채지 않는다.
            if (ev.button !== 0 || hasModifier(ev)) return;
            if (!ctx.settings.useBetterBrowse) return;

            const anchor = ev.target instanceof Element ? ev.target.closest<HTMLAnchorElement>(`${PAGING_SELECTOR} a`) : null;
            if (!anchor || anchor.getAttribute("href")?.startsWith("javascript:")) return;

            ev.preventDefault();

            const newUrl = new URL(isViewPage ? mergeParamURL(location.href, anchor.href) : anchor.href, location.href).href;
            // 지금 페이지를 다시 누르면 기록을 쌓지 않는다. 쌓기가 실패해도 기본 동작을 이미 막았으니 목록은 받는다.
            try {
                if (newUrl !== location.href) history.pushState(null, document.title, newUrl);
            } catch (e) {
                console.error("페이지 이동 기록 쌓기 실패:", e);
            }

            state.scrollAfter = newUrl;
            void loadNow(newUrl, true);
        };

        document.addEventListener("click", onPagingClick, {signal});

        const api: RefreshApi = {
            refreshLists: async () => {
                if (Date.now() - state.lastRefresh < MINIMUM_REFRESH_INTERVAL) {
                    useUiStore.getState().showToast("잠시 후 다시 새로고침해 주세요.");
                    return;
                }

                // 명시적인 요청이라 일시정지(검색 중 기본값 포함)여도 받는다.
                await load(undefined, true);
            },

            togglePause: () => {
                setPaused(!state.paused);

                useUiStore.getState().showToast(state.paused ? "이 페이지의 자동 새로고침을 멈췄습니다." : "이 페이지의 자동 새로고침을 다시 켰습니다.");
            },

            isPaused: () => state.paused,

            reload: async () => {
                await loadNow(undefined, true);
            },

            catchUp
        };

        return api;
    },

    shortcuts: {
        refreshLists: (api) => void api.refreshLists(),
        refreshPause: (api) => api.togglePause()
    },

    pageToggles: {
        pause: {
            desc: "이 페이지의 자동 새로고침을 멈춥니다",
            isOn: (api) => api.isPaused(),
            toggle: (api) => api.togglePause()
        }
    }
});


/** 받아온 목록 응답에서 찾는 디시 마크업. 바뀌면 조용히 빗나간다. */

/** 목록 표의 여는 태그 앞부분. 응답에서 이 뒤의 첫 tbody를 목록으로 자른다. */
const LIST_TABLE = "<table class=\"gall_list";

/** 공지 행의 아이콘. 공지는 새 글, 맨 위 글로 세지 않는다. */
const NOTICE_ICON = "em[class*=icon_notice]";

/** 조회수, 추천수, 댓글 수 칸. 폴링마다 위쪽 행 여럿에서 바뀐다. */
const COUNT_CELLS = ".gall_count, .gall_recommend, .reply_num";

/** 행의 원래 HTML에서 수 칸(COUNT_CELLS)의 여는 태그와 그 뒤 글자. 글자를 비워 수만 바뀐 행을 가린다. */
const COUNT_TEXT = /(class="(?:gall_count|gall_recommend|reply_num)"[^>]*>)[^<]*/g;


// 받아온 목록을 지금 목록 자리에 넣는 일. 요청, 주기와 상관없이 DOM만 다룬다.

const clearNewPost = (row: HTMLElement): void => {
    row.classList.remove("refresherNewPost");
    row.style.removeProperty("animation-delay");
};

/** 새 글 판정용 행 키. 번호 없는 행(설문, AD, 다른 갤러리 공지)은 번호 칸 글자로 구분한다. */
const rowKey = (row: HTMLElement): string => rowPostNo(row) ?? row.querySelector(".gall_num")?.textContent ?? "";

/** 수 칸을 비운 행 HTML의 해시. 틀이 같으면 갈아끼우지 않고 수만 고친다. */
const rowFrames = new WeakMap<Element, number>();
const frameOf = (html: string): number => hash53(html.replace(COUNT_TEXT, "$1"));

const syncCounts = (target: Element, source: Element): void => {
    const sources = source.querySelectorAll(COUNT_CELLS);
    for (const [index, cell] of target.querySelectorAll(COUNT_CELLS).entries()) {
        const text = sources[index]?.textContent ?? "";
        // 같으면 두어 DOM 변경(필터 감시)을 만들지 않는다.
        if (cell.textContent !== text) cell.textContent = text;
    }
};

/** 새 목록에 빠진 글 행을 붉게 제자리에 남긴다. 새 글 n개가 들어오면 맨 아래 n개는 밀려난 것이니 남기지 않는다. */
const keepDeletedRows = (oldRows: HTMLTableRowElement[], newKeys: Set<string>, newList: HTMLElement, newPostCount: number, first: Element | null): void => {
    const newRows = new Map(Array.from(newList.querySelectorAll<HTMLTableRowElement>(":scope > tr"), (row) => [rowKey(row), row]));
    // 받은 행 수. 한 페이지가 안 차는 갤러리는 목록이 길어지므로, 옛 행 수가 아니라 남긴 행 수만큼만 뺀다.
    const received = newList.children.length;

    // 옛 목록에서 바로 아래에 있던 행 앞에 끼운다. 위 행 뒤에 끼우면 공지 아래 글이 새 글보다 위에 붙박인다.
    let next = first;
    for (let index = oldRows.length - 1; index >= 0; index--) {
        const row = oldRows[index]!;
        const no = rowPostNo(row);
        // 번호 없는 행(설문, AD)과 공지는 늘 새로 받는다. 공지에서 내린 글은 지워진 것이 아니다.
        if (!no || row.querySelector(NOTICE_ICON) || newKeys.has(no) || index >= oldRows.length - newPostCount) {
            next = newRows.get(rowKey(row)) ?? next;
            continue;
        }

        // 떼었다 붙인 요소는 애니메이션이 다시 돈다. 새 글 등장 효과를 떼어 새로고침마다 다시 나타나지 않게 한다.
        clearNewPost(row);
        row.classList.add("refresherDeleted");
        const copy = row.cloneNode(true) as HTMLTableRowElement;
        const frame = rowFrames.get(row);
        if (frame !== undefined) rowFrames.set(copy, frame);
        newList.insertBefore(copy, next);
        next = copy;
    }

    while (newList.children.length > Math.max(oldRows.length, received)) newList.lastElementChild?.remove();
};

/** 새 목록이 옛 목록의 한 자리에 count개 끼어들고 아래가 그만큼 잘렸으면 그 자리와 개수, 아니면 null. */
const insertionOf = (oldKeys: string[], newKeys: string[]): { at: number; count: number } | null => {
    let at = 0;
    while (at < oldKeys.length && at < newKeys.length && oldKeys[at] === newKeys[at]) at++;
    const count = at === oldKeys.length || at === newKeys.length ? Math.max(newKeys.length - oldKeys.length, 0) : newKeys.indexOf(oldKeys[at]!, at + 1) - at;
    if (count < 0) return null;
    for (let index = at + count; index < newKeys.length; index++) {
        if (newKeys[index] !== oldKeys[index - count]) return null;
    }
    return {at, count};
};

/** 페이징 박스를 받아온 것으로 맞춘다. 같을 땐 건드리지 않아야 누르던 페이지 링크가 교체로 사라지지 않는다. */
const syncPaging = (dom: Document): void => {
    const paging = dom.querySelector<HTMLElement>(PAGING_SELECTOR);
    const currentPaging = document.querySelector<HTMLElement>(PAGING_SELECTOR);
    if (paging && currentPaging && paging.innerHTML !== currentPaging.innerHTML) currentPaging.innerHTML = paging.innerHTML;
};

interface ReplaceOptions {
    /** 주소를 바꾼 로드(페이지 넘김, 뒤로 가기)다. 다른 목록이라 새 글 효과, 삭제된 글 보존을 하지 않는다. */
    navigated: boolean;
    /** 검색 결과 목록이면 검색어 (강조할 값). */
    search: string | undefined;
    /** 검색 종류 (s_type). */
    searchType: string | null;
    fadeIn: boolean;
    /** 빠진 글을 삭제된 글로 남긴다 (미리보기의 archiveArticle). */
    keepDeleted: boolean;
}

/** 새 글이 들어오고 빠진 글이 지워진 글인, 거르기 없는 1페이지인지. 작성자 거르기는 다음 쪽을 이어 붙인다. */
const isWholeFirstPage = (url: string): boolean => {
    const params = new URL(url).searchParams;
    return (params.get("page") ?? "1") === "1" && !params.has("exception_mode") && !params.has("search_head") && !writerFilter(url);
};

/** 제목·작성자로 같은 행인지 본다. 수 칸 개수도 같아야 syncCounts가 밀리지 않는다. */
const sameRow = (a: Element, b: Element): boolean => {
    const title = (row: Element) => row.querySelector(".gall_tit > a")?.textContent;
    const writer = (row: Element) => {
        const cell = row.querySelector<HTMLElement>(".ub-writer");
        return cell && `${cell.dataset.nick}|${cell.dataset.uid}|${cell.dataset.ip}`;
    };
    const counts = (row: Element) => row.querySelectorAll(COUNT_CELLS).length;
    return title(a) === title(b) && writer(a) === writer(b) && counts(a) === counts(b);
};

/** 받아온 목록을 지금 목록 자리에 넣고 새 글 행(added)과 행을 고쳤는지(changed)를 돌려준다. */
const replaceList = (oldList: HTMLElement, newList: HTMLElement, {navigated, search, searchType, fadeIn, keepDeleted}: ReplaceOptions): { added: HTMLTableRowElement[]; changed: boolean } => {
    const oldRows = Array.from(oldList.querySelectorAll<HTMLTableRowElement>(":scope > tr"));
    const oldKeys = oldRows.map(rowKey);
    const oldCacheSet = new Set(oldKeys);

    const newRows = Array.from(newList.querySelectorAll<HTMLTableRowElement>(":scope > tr"));
    const newKeys = newRows.map(rowKey);
    const newPostList: HTMLTableRowElement[] = [];
    // 남아 있던 마지막 글보다 아래의 새 행은 지워진 글이 올라온 것이니 새 글이 아니다.
    const lastKept = newKeys.findLastIndex((key) => oldCacheSet.has(key));

    const commentSearch = searchType === "search_comment";
    const fillCheckbox = checkboxFiller(oldList, commentSearch);

    for (const [index, element] of newRows.entries()) {
        const no = newKeys[index]!;
        rowFrames.set(element, frameOf(element.outerHTML));
        fillCheckbox(element);
        // 받아온 목록의 썸네일은 즉시 받기라, 글 보기 아래 목록(디시는 lazy)을 갈아끼우면 화면 밖 썸네일까지 한꺼번에 받는다.
        for (const img of element.querySelectorAll("img")) img.loading = "lazy";

        if (isViewPage && no === pagePostNo) {
            element.classList.add("crt");
            const gallNum = element.querySelector<HTMLElement>(".gall_num");
            if (gallNum) gallNum.innerHTML = "<span class=\"sp_img crt_icon\"> </span>";
            continue;
        }

        if (!oldCacheSet.has(no) && (lastKept === -1 || index < lastKept)) newPostList.push(element);
    }

    // 받아온 HTML엔 검색어 강조가 없으니 페이지 전환뿐 아니라 받아온 목록마다 칠한다.
    if (search !== undefined) highlightSearchResults(newList, search, commentSearch);

    if (!navigated && fadeIn) {
        for (const [index, element] of newPostList.entries()) {
            element.classList.add("refresherNewPost");
            // 새 행이 많아도 마지막 행이 한참 뒤에 나타나지 않게 지연에 상한을 둔다.
            element.style.animationDelay = `${Math.min(newPostList.length - index, 10) * 50}ms`;
        }
    }

    // 같은 목록을 다시 받을 때만 한다. 페이지를 넘겼거나 검색 결과면 빠진 글이 지워진 것이 아니다.
    if (keepDeleted && !navigated && search === undefined) {
        keepDeletedRows(oldRows, new Set(newKeys), newList, newPostList.length, newRows[lastKept + 1] ?? null);
    }

    // 순서가 같거나 한 자리에 새 글이 끼어든 것뿐이면 제자리에서 고친다 (hover·리스너 유지). 검색 결과는 통째로 바꾼다.
    const rows = keepDeleted ? Array.from(newList.querySelectorAll<HTMLTableRowElement>(":scope > tr")) : newRows;
    const shift = !navigated && search === undefined ? insertionOf(oldKeys, rows.map(rowKey)) : null;
    if (shift) {
        const {at, count} = shift;
        const removed = oldRows.slice(rows.length - count);
        for (const row of removed) row.remove();
        const anchor = at < rows.length - count ? oldRows[at]! : null;
        for (const row of rows.slice(at, at + count)) oldList.insertBefore(row, anchor);
        let changed = count > 0 || removed.length > 0;
        for (const [index, row] of rows.entries()) {
            if (index >= at && index < at + count) continue;
            const old = oldRows[index < at ? index : index - count]!;
            // 페이지가 처음 그린 행은 틀이 없다(다른 모듈이 이미 고쳐 원래 HTML을 모른다). 제목, 작성자가 같으면 받아온 행의 틀을 물려준다.
            if (!rowFrames.has(old) && sameRow(old, row)) rowFrames.set(old, rowFrames.get(row) ?? -1);
            if (rowFrames.get(old) === rowFrames.get(row)) {
                // 남긴 행은 원래 행과 틀이 같아 그대로 둔다. 지웠던 글이 다시 받아지면 붉은 표시를 받아온 행에 맞춰 뗀다.
                old.classList.toggle("refresherDeleted", row.classList.contains("refresherDeleted"));
                syncCounts(old, row);
                continue;
            }
            old.replaceWith(row);
            changed = true;
        }
        return {added: newPostList, changed};
    }

    oldList.replaceWith(newList);
    return {added: newPostList, changed: true};
};


/** 탭 제목 앞의 새 글 수 "(3) ". */
const TITLE_COUNT = /^\(\d+\) /;

/** 수를 붙였다는 문서 표시. 파이어폭스 재주입 시 새 인스턴스가 옛 인스턴스의 수를 뗄 수 있게 문서에 둔다. */
const COUNTED_ATTRIBUTE = "data-refresher-title-count";

/** 탭 제목 앞에 새 글 수를 붙인다. 0이면 붙여 둔 수를 뗀다. 미리보기가 제목을 바꿔도 앞에 붙은 수만 갈아 쓴다. */
const setTitleCount = (count: number): void => {
    const root = document.documentElement;
    const titleCounted = root.hasAttribute(COUNTED_ATTRIBUTE);
    if (count === 0 && !titleCounted) return;
    const title = titleCounted ? document.title.replace(TITLE_COUNT, "") : document.title;
    root.toggleAttribute(COUNTED_ATTRIBUTE, count > 0);
    const next = count > 0 ? `(${count}) ${title}` : title;
    if (next !== document.title) document.title = next;
};

/** '여기까지 읽음' 구분선을 그을 행. 탭을 떠날 때 맨 위에 있던 글이다. */
const READ_MARK_CLASS = "refresherReadMark";

/** 목록 맨 위의 보이는 글(공지, 설문, AD 빼고) 번호. */
const topPostNo = (): string | undefined => {
    for (const row of document.querySelectorAll<HTMLElement>(`${LIST_SELECTOR} > tr`)) {
        const no = rowPostNo(row);
        if (no && !row.querySelector(NOTICE_ICON) && row.checkVisibility()) return no;
    }
    return undefined;
};

/** 사용자가 이 탭을 보고 있는지. 다른 창을 보는 동안(창은 보이지만 포커스가 없다)도 안 보는 것으로 친다. */
const isWatching = (): boolean => !document.hidden && document.hasFocus();

/** 떠나 있는 동안 들어온 새 글을 세어 제목에 붙이고, 돌아오면 지우고 읽음 선을 긋는다. 가린 글은 세지 않는다. */
const createUnseenCounter = (ctx: Ctx) => {
    let unseen = 0;
    // 탭을 떠나 있는지와 떠날 때 맨 위에 있던 글 번호. 창을 옮긴 뒤 탭을 숨기면 두 번 떠나므로 처음 것만 둔다.
    let away = false;
    let leftAt: string | undefined;
    // 숨은 탭에서 돌아온 뒤 첫 로드에 선을 그을 때 쓸 leftAt. 숨은 탭은 돌아온 뒤에야 글이 오는데 그때는 세지 않는다.
    let hiddenAway = false;
    let returnedFrom: string | undefined;
    // 구분선을 그은 글 번호.
    let readMark: string | undefined;

    /** 구분선을 readMark 행에 맞춘다. 목록을 갈아끼우면 행이 바뀌므로 다시 부른다. 같은 상태면 class를 건드리지 않는다. */
    const showMark = (): void => {
        for (const row of document.querySelectorAll<HTMLElement>(`${LIST_SELECTOR} > tr`)) {
            row.classList.toggle(READ_MARK_CLASS, readMark !== undefined && rowPostNo(row) === readMark);
        }
    };

    /** 목록을 받을 때마다 새로 들어온 행으로 부른다. 받은 목록이 그대로였거나 페이지를 넘겼으면 빈 배열이다. */
    const count = (rows: HTMLElement[]): void => {
        const mark = returnedFrom;
        returnedFrom = undefined;
        if (rows.length === 0) return;
        window.setTimeout(() => {
            // 선도 떠난 동안 센 수로 긋는지 정하므로 둘 중 하나만 켜져 있어도 센다.
            if (ctx.signal.aborted || (!ctx.settings.titleCount && !ctx.settings.readMark)) return;
            const added = rows.filter((row) => row.isConnected && row.checkVisibility() && !row.closest(BLURRED_ROW_SELECTOR)).length;
            if (!isWatching()) {
                unseen += added;
                if (ctx.settings.titleCount) setTitleCount(unseen);
            } else if (ctx.settings.readMark && mark !== undefined && added > 0) {
                readMark = mark;
                showMark();
            }
        });
    };

    const clearTitle = (): void => setTitleCount(0);

    const clearMark = (): void => {
        readMark = undefined;
        returnedFrom = undefined;
        showMark();
    };

    const onFocusChange = (): void => {
        if (!isWatching()) {
            if (!away) leftAt = topPostNo();
            away = true;
            hiddenAway ||= document.hidden;
            return;
        }

        // 돌아오면 focus와 visibilitychange가 함께 온다(페이지 안 iframe으로 포커스가 옮겨도 blur가 온다). 떠났다 돌아온 첫 번만 선을 고친다.
        if (away) readMark = ctx.settings.readMark && unseen > 0 ? leftAt : undefined;
        if (hiddenAway) returnedFrom = leftAt;
        away = false;
        hiddenAway = false;
        unseen = 0;
        setTitleCount(0);
        showMark();
    };
    window.addEventListener("focus", onFocusChange, {signal: ctx.signal});
    window.addEventListener("blur", onFocusChange, {signal: ctx.signal});
    document.addEventListener("visibilitychange", onFocusChange, {signal: ctx.signal});
    // 문서 상태를 바꾼 것이므로 onRevoke(모듈을 끈 때)에만 되돌린다. stopAll에서 되돌리면 새 인스턴스의 수와 구분할 표시가 필요해진다.
    ctx.onRevoke(() => {
        clearTitle();
        clearMark();
    });

    return {count, clearTitle, clearMark, showMark};
};


