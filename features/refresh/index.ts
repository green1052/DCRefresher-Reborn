import {BLURRED_ROW_SELECTOR} from "@/core/block";
import {http} from "@/core/http/client";
import {isViewPage, listUrl, mergeParamURL, pageGallery, queryString, rowPostNo, writerFilter} from "@/core/http/urls";
import {LIST_SELECTOR, notifyListReplaced, PAGING_SELECTOR, writerSelector} from "@/core/list";
import {defineModule} from "@/core/module/define";
import {getModuleApi} from "@/core/module/registry";
import {ownPreviewEntry} from "@/core/preview/history";
import {useUiStore} from "@/stores/ui";
import {hasModifier, isTyping, smoothScroll, whenDomReady} from "@/utils/dom";
import {sha256} from "@/utils/misc";
import meta, {type Ctx} from "./meta";
import {clearNewPost, isWholeFirstPage, LIST_TABLE, NOTICE_ICON, replaceList, syncPaging} from "./list";

/** 목록 요청 하나의 제한 (머리 제한 15초 + 본문 수신 시간). */
const LIST_TIMEOUT = 30_000;
/** 같은 요청을 다시 보내지 않는 최소 간격. */
const MINIMUM_REFRESH_INTERVAL = 2000;

/** 스케줄러와 로더가 함께 읽고 쓰는 상태. */
interface RefreshState {
    paused: boolean;
    lastRefresh: number;
    /** 새 글 없이 끝난 자동 새로고침 수. 주기를 배수까지 늘리고 사용자 활동이 0으로 되돌립니다. */
    quiet: number;
    /** 페이지를 넘긴 주소. 그 목록으로 갈아끼운 직후 목록 위로 스크롤합니다. */
    scrollAfter: string | null;
    /** 글 보기 페이지에서 목록이 화면 밖인지. */
    offscreen: boolean;
    /** 목록이 화면 밖이라 건너뛴 자동 새로고침이 있는지. 다시 보이면 곧바로 받습니다. */
    missed: boolean;
}

type UnseenCounter = ReturnType<typeof createUnseenCounter>;

const createListLoader = (ctx: Ctx, state: RefreshState, unseen: UnseenCounter, gallery: string) => {
    let originalLocation = location.href;
    let loading = false;
    let timerRerun = false;
    /** 연달아 실패한 목록 요청 수. 실패할 때마다 자동 새로고침 주기가 두 배가 됩니다. */
    let failures = 0;
    /** 진행 중인 목록 요청. 주소가 바뀌면 끊습니다. */
    let inflight: AbortController | null = null;
    /** 지난번 목록 tbody의 SHA-256. 같으면 파싱·교체를 건너뜁니다 (HTML을 들고 있으면 탭마다 150KB를 붙잡습니다). */
    let lastListHash = "";

    // 목록을 갈아끼우면 안 되는 때. 응답을 기다리는 동안 생길 수 있어 응답을 받은 뒤에도 봅니다.
    const holdList = (customURL?: string, force?: boolean): boolean => {
        // 커서, :focus-visible이 목록 위에 있으면 건너뜁니다. 숨은 탭엔 옛 :hover가 남아 보지 않습니다.
        if (!force) {
            const list = ctx.settings.pauseOnHover && !document.hidden ? document.querySelector(LIST_SELECTOR) : null;
            if (list && (list.matches(":hover") || list.querySelector(":focus-visible"))) return true;
        }

        // 목록 표 안의 체크박스, 유저 메뉴가 열려 있으면 갈아끼우지 않습니다.
        const held = !customURL && document.querySelector(".gall_list:not([id]) :is(.article_chkbox:checked, .user_data.add)") !== null;
        // 강제 로드(Alt+R, 미리보기 관리 동작 뒤)는 다시 시도하지 않아 말없이 버리면 지운 글이 목록에 남은 채 아무 반응이 없습니다.
        if (held && force) useUiStore.getState().showToast("고른 글이나 열린 유저 메뉴가 있어 글 목록을 새로고침하지 않았습니다.", "warning");
        return held;
    };

    const load = async (customURL?: string, force?: boolean): Promise<boolean> => {
        // 먼저 바꿔 다음 새로고침부터 새 주소를 받게 합니다. 진행 중인 응답은 지난 주소라 끊습니다.
        if (customURL && customURL !== originalLocation) {
            originalLocation = customURL;
            inflight?.abort();
        }

        // 모듈을 끈 뒤 남은 타이머, 재시도가 부른 것. 겹치는 요청은 자동은 버리고 강제는 끝난 뒤 다시 받습니다.
        if (loading && force) timerRerun = true;
        if (ctx.signal.aborted || loading) return false;
        // 강제 로드는 숨은 탭에서도 받고, 일시정지·최소 간격을 넘깁니다. 미룬 것(rerun)을 버리면 옛 목록이 그대로 남습니다.
        if (!force && (document.hidden && !ctx.settings.backgroundRefresh
            || Date.now() - state.lastRefresh < MINIMUM_REFRESH_INTERVAL || state.paused)) return false;
        // 새 글은 1페이지에만 들어옵니다. 뒤 페이지는 갈아끼워 봐야 행이 밀려 읽던 글이 다음 페이지로 사라질 뿐입니다.
        if (!force) {
            const page = new URL(originalLocation).searchParams.get("page");
            if (page && page !== "1") return false;

            // 미리보기 창이 목록을 덮고 있는 동안 받아 봐야 볼 사람이 없습니다. 창을 닫으면 catchUp이 곧바로 받습니다.
            if (state.offscreen || getModuleApi("preview")?.isOpen()) {
                state.missed = true;
                return false;
            }
        }

        if (holdList(customURL, force)) return false;

        loading = true;
        // 기다리는 동안 뒤로 가기, 페이지 이동으로 originalLocation이 바뀔 수 있어 요청한 주소를 고정합니다.
        const target = originalLocation;
        const controller = new AbortController();
        inflight = controller;

        const fail = (): false => {
            failures++;
            // 사용자가 한 이동, 새로고침이 실패하면 주소만 바뀌고 목록은 그대로라 알립니다.
            if (force) useUiStore.getState().showToast("글 목록을 불러오지 못했습니다.", "error");
            return false;
        };

        try {
            state.lastRefresh = Date.now();

            // ky 재시도는 Retry-After를 기다려 요청이 묶이므로 자동 새로고침은 retry 없이 armNext가 주기를 늘립니다. 수동 새로고침은 한 번 다시 시도합니다.
            const response = await http.get(listUrl(target), {
                signal: controller.signal,
                totalTimeout: LIST_TIMEOUT,
                retry: force ? 1 : 0
            }).text();

            // 목록이 그대로면 파싱, 교체를 건너뜁니다 - 응답 전체는 요청마다 바뀌는 값(s_key)이 있어 목록 표의 tbody만 비교합니다.
            const table = response.indexOf(LIST_TABLE);
            // 표를 못 찾으면 -1로 둡니다. indexOf(..., -1)은 처음부터 찾아 다른 tbody를 목록으로 잡습니다.
            const start = table === -1 ? -1 : response.indexOf("<tbody", table);
            const end = start === -1 ? -1 : response.indexOf("</tbody>", start);
            // 표가 없거나 잘린 응답(</tbody> 없음)은 문서 전체를 파싱합니다.
            const listHtml = end === -1 ? "" : response.slice(start, end);
            const listHash = listHtml && await sha256(new TextEncoder().encode(listHtml));
            // 그사이 주소가 바뀌었거나 모듈을 껐으면 지난 주소의 목록이라 버립니다.
            if (target !== originalLocation || ctx.signal.aborted) return false;
            if (!customURL && listHash && listHash === lastListHash) {
                failures = 0;
                state.quiet = force ? 0 : state.quiet + 1;
                unseen.count([]);
                return true;
            }
            // 응답을 기다리는 동안 커서를 올리거나 체크했으면 버립니다. lastListHash를 아직 바꾸지 않아야 다음 주기에 이 목록이 들어갑니다.
            if (holdList(customURL, force)) return false;

            // 자동 새로고침은 목록 표만 파싱하고, 검색·거르기·이동·실패 뒤엔 문서 전체를 파싱해 페이징도 맞춥니다.
            const filter = writerFilter(target);
            const writer = filter !== null;
            const partial = !force && failures === 0 && !queryString("s_keyword") && !writer && listHtml;
            const dom = new DOMParser().parseFromString(partial ? `<table class="gall_list">${listHtml}` : response, "text/html");

            const oldList = document.querySelector<HTMLElement>(LIST_SELECTOR);
            const newList = dom.querySelector<HTMLElement>(LIST_SELECTOR);

            syncPaging(dom);

            // 목록 없는 응답(오류, 차단 안내 페이지)도 실패로 쳐서 주기를 늘립니다.
            if (!oldList || !newList) return fail();
            failures = 0;

            const {added: newPostList, changed} = replaceList(oldList, newList, {
                navigated: Boolean(customURL),
                // 작성자 거르기도 검색처럼 통째로 바꿉니다. 제자리에서 고치면 검색 모듈이 이어 붙인 행이 어긋납니다.
                search: queryString("s_keyword") ? document.querySelector<HTMLInputElement>("#sch_q")?.value ?? "" : writer ? "" : undefined,
                searchType: new URL(target).searchParams.get("s_type"),
                fadeIn: ctx.settings.fadeIn,
                // 삭제된 글 보존은 미리보기 archiveArticle 설정을 따르고, 빠진 글이 지워진 글인 목록에서만 합니다.
                keepDeleted: getModuleApi("preview")?.archiveArticle() === true && isWholeFirstPage(target)
            });
            lastListHash = listHash;
            // 수만 고쳤으면 차단, 메모 표시를 다시 걸 행이 없으니 알리지 않습니다. 알리면 주기마다 배경 왕복, 페이지 주입이 생깁니다.
            if (changed) {
                notifyListReplaced(gallery);
                unseen.showMark();
            }

            if (target === state.scrollAfter) {
                state.scrollAfter = null;
                document.querySelector(isViewPage ? ".view_bottom_btnbox" : ".page_head")?.scrollIntoView({behavior: smoothScroll(), block: "start"});
            }

            state.quiet = force || newPostList.length > 0 ? 0 : state.quiet + 1;

            // 페이지를 넘긴 목록은 모두 새 글로 잡히므로 알리지 않고, 거르기 중에는 이 작성자의 행만 조회합니다.
            const checked = filter ? newPostList.filter((row) => row.querySelector(writerSelector(filter))) : newPostList;
            if (!customURL && checked.length > 0) getModuleApi("userinfo")?.checkNewPosts(checked);
            unseen.count(customURL ? [] : newPostList);

            return true;
        } catch (e) {
            // 주소가 바뀌어 끊은 요청은 실패가 아닙니다. 파이어폭스에선 오류 종류로 가리기 어려워 신호로 봅니다.
            if (controller.signal.aborted) return false;
            console.error("Refresh failed:", e);
            return fail();
        } finally {
            loading = false;
            inflight = null;
            // 넘긴 페이지의 로드가 실패했거나 건너뛰었으면 스크롤 예약을 버립니다. 남기면 한참 뒤 자동 새로고침이 목록 위로 끌어올립니다.
            if (target === state.scrollAfter) state.scrollAfter = null;
            if (!ctx.signal.aborted && (target !== originalLocation || timerRerun)) {
                timerRerun = false;
                // 주소가 바뀐 것은 사용자의 이동이라 그 주소를 넘겨 체크박스 가드를 건너뜁니다.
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
            // 탭 제목의 새 글 수와 '여기까지 읽음' 선은 clearTitle, clearMark가 뗍니다.
            document.documentElement.classList.remove("refresherDoNotColorVisited");
            // 남긴 삭제된 글 행은 서버 목록에 없습니다. 모듈을 끄면 목록을 다시 받는 쪽이 없어 페이지를 새로고침할 때까지 남습니다.
            for (const row of document.querySelectorAll(".refresherDeleted")) row.remove();
            for (const row of document.querySelectorAll<HTMLElement>(".refresherNewPost")) clearNewPost(row);
        });

        // 아이디, IP 검색(작성자 거르기)도 검색입니다. 다시 이을 때마다 다음 쪽들을 새로 받으므로(features/search) 주기마다 돌면 요청이 몰립니다.
        const searching = (): boolean => Boolean(queryString("s_keyword") || writerFilter());
        const unseen = createUnseenCounter(ctx);
        const gallery = pageGallery ?? "";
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

        // 문서를 다 읽은 뒤 넣습니다. 읽는 중엔 파서가 필터를 다시 불러 목록 페이지가 늦게 열립니다.
        whenDomReady(() => ctx.addFilter(
            ".page_head > .gall_issuebox",
            (element) => {
                // 이 실행의 버튼이면 둡니다. 재주입 전 인스턴스가 남긴 버튼은 죽어 있어 갈아끼웁니다.
                if (button && element.contains(button)) return;
                element.querySelector("button[data-refresher-refresh]")?.remove();

                button = Object.assign(document.createElement("button"), {type: "button", textContent: label()});
                button.dataset.refresherRefresh = "true";
                button.addEventListener("click", () => setPaused(!state.paused));
                element.append(button);
            }
        ), ctx.signal);
        // 문서에 넣은 DOM은 onRevoke로 뗍니다. addCleanup은 stopAll(확장 업데이트)에서도 도는데 그때는 페이지를 그대로 둬야 합니다.
        ctx.onRevoke(() => button?.remove());

        applyDoNotColorVisited(ctx);

        // ===== 스케줄링: 주기+지터 재귀 =====
        // 첫 요청도 한 주기 뒤에 보냅니다. 파싱 중인 목록을 곧바로 다시 받지 않습니다.
        const armNext = (): void => {
            window.clearTimeout(timer);
            // 모듈을 껐거나 숨은 탭이면(숨은 탭 새로고침이 꺼져 있을 때) 멈춥니다. 다시 보이면 onVisibilityChange가 잇습니다.
            if (ctx.signal.aborted || (document.hidden && !ctx.settings.backgroundRefresh)) return;

            const rate = document.hidden ? ctx.settings.backgroundRefreshRate : ctx.settings.refreshRate;
            // 실패로 늘린 주기와 새 글이 없어 늘린 주기 중 긴 쪽을 씁니다.
            const interval = Math.max(
                rate * Math.min(1 + state.quiet / 2, MAXIMUM_QUIET_FACTOR),
                Math.min(rate * 2 ** failures(), Math.max(rate, MAXIMUM_BACKOFF_INTERVAL))
            );
            // 응답을 받은 뒤 다음 주기를 잡아야 방금 실패가 바로 반영됩니다.
            timer = window.setTimeout(() => void loadNow(), interval + 500 + Math.random() * 1500);
        };

        // 잡힌 주기를 버리고 곧바로 받은 뒤 다음 주기를 잡습니다. load는 실패해도 false를 돌려줄 뿐 던지지 않습니다.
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
            // tbody는 새로고침마다 갈아끼우므로 그대로 남는 표를 지켜봅니다.
            const table = document.querySelector(LIST_SELECTOR)?.closest("table");
            if (!table) return;
            // 한 번에 여러 변화가 오면 마지막이 지금 상태입니다.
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
            // 주기 설정은 옵션 탭에서 바꾸므로 이미 잡힌 주기가 끝나기를 기다리지 않고 새 값으로 다시 잡습니다.
            if (keys.has("refreshRate") || keys.has("backgroundRefresh") || keys.has("backgroundRefreshRate")) armNext();
            if (keys.has("noRefreshOnSearch") && searching()) setPaused(ctx.settings.noRefreshOnSearch);
        });

        const onVisibilityChange = (): void => {
            if (document.hidden) {
                armNext();
                return;
            }

            state.quiet = 0;
            // 실패로 주기가 늘어난 동안은 바로 받지 않습니다. 탭을 오갈 때마다 요청하면 늘린 주기가 소용없습니다.
            if (failures() === 0) void loadNow();
            else armNext();
        };

        // 뒤로/앞으로 가기: 쌓인 주소의 목록으로 되돌립니다.
        const onPopState = (): void => {
            // 미리보기 기록은 history.state로 가립니다. 행 링크는 목록 주소의 기본값 쿼리(sort_type=N, 빈 search_pos 등)를 빼서 listUrl로는 가릴 수 없습니다.
            if (ownPreviewEntry(history.state)) return;
            if (listUrl(location.href) === listUrl(currentUrl())) return;

            void loadNow(location.href, true);
        };

        const {signal} = ctx;
        document.addEventListener("visibilitychange", onVisibilityChange, {signal});

        // 목록 위 활동은 늘린 주기를 되돌립니다. 댓글 입력은 세지 않습니다 (타이핑마다 다시 잡게 됩니다).
        const onActivity = (ev: Event): void => {
            if (state.quiet === 0 || (ev.type === "pointerover" ? !(ev.target instanceof Element && ev.target.closest(".gall_list")) : isTyping(ev))) return;
            state.quiet = 0;
            armNext();
        };
        document.addEventListener("pointerover", onActivity, {signal, passive: true});
        document.addEventListener("keydown", onActivity, {signal, passive: true});
        window.addEventListener("popstate", onPopState, {signal});

        ctx.addCleanup(() => window.clearTimeout(timer));
        // 모듈을 끄면 받는 중인 목록도 버립니다. 응답이 와서 목록을 갈아끼우지 않게 합니다.
        ctx.addCleanup(abort);

        // ===== 페이지 이동 시 목록만 교체 =====
        // 문서에 리스너 하나만 위임합니다. 앵커마다 붙이며 표시 속성을 남기면 페이징 박스 비교가 늘 어긋나 매번 갈아끼웁니다.
        const onPagingClick = (ev: MouseEvent): void => {
            // 수정키 클릭은 새 탭/창으로 열려는 것이라 가로채지 않습니다.
            if (ev.button !== 0 || hasModifier(ev)) return;
            if (!ctx.settings.useBetterBrowse) return;

            const anchor = ev.target instanceof Element ? ev.target.closest<HTMLAnchorElement>(`${PAGING_SELECTOR} a`) : null;
            if (!anchor || anchor.getAttribute("href")?.startsWith("javascript:")) return;

            ev.preventDefault();

            const newUrl = new URL(isViewPage ? mergeParamURL(location.href, anchor.href) : anchor.href, location.href).href;
            // 지금 페이지를 다시 누르면 기록을 쌓지 않습니다. 쌓기가 실패해도 기본 동작을 이미 막았으니 목록은 받습니다.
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

                // 명시적인 요청이라 일시정지(검색 중 기본값 포함)여도 받습니다.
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

/** 탭 제목 앞의 새 글 수 "(3) ". */
const TITLE_COUNT = /^\(\d+\) /;

/** 수를 붙였다는 문서 표시. 파이어폭스 재주입 시 새 인스턴스가 옛 인스턴스의 수를 뗄 수 있게 문서에 둡니다. */
const COUNTED_ATTRIBUTE = "data-refresher-title-count";

/** 탭 제목 앞에 새 글 수를 붙입니다. 0이면 붙여 둔 수를 뗍니다. 미리보기가 제목을 바꿔도 앞에 붙은 수만 갈아 씁니다. */
const setTitleCount = (count: number): void => {
    const root = document.documentElement;
    const titleCounted = root.hasAttribute(COUNTED_ATTRIBUTE);
    if (count === 0 && !titleCounted) return;
    const title = titleCounted ? document.title.replace(TITLE_COUNT, "") : document.title;
    root.toggleAttribute(COUNTED_ATTRIBUTE, count > 0);
    const next = count > 0 ? `(${count}) ${title}` : title;
    if (next !== document.title) document.title = next;
};

/** '여기까지 읽음' 구분선을 그을 행. 탭을 떠날 때 맨 위에 있던 글입니다. */
const READ_MARK_CLASS = "refresherReadMark";

/** 목록 맨 위의 보이는 글(공지, 설문, AD 빼고) 번호. */
const topPostNo = (): string | undefined => {
    for (const row of document.querySelectorAll<HTMLElement>(`${LIST_SELECTOR} > tr`)) {
        const no = rowPostNo(row);
        if (no && !row.querySelector(NOTICE_ICON) && row.checkVisibility()) return no;
    }
    return undefined;
};

/** 사용자가 이 탭을 보고 있는지. 다른 창을 보는 동안(창은 보이지만 포커스가 없을 때)도 안 보는 것으로 칩니다. */
const isWatching = (): boolean => !document.hidden && document.hasFocus();

/** 떠나 있는 동안 들어온 새 글을 세어 제목에 붙이고, 돌아오면 지우고 읽음 선을 긋습니다. 가린 글은 세지 않습니다. */
const createUnseenCounter = (ctx: Ctx) => {
    let unseen = 0;
    // 탭을 떠나 있는지와 떠날 때 맨 위에 있던 글 번호. 창을 옮긴 뒤 탭을 숨기면 두 번 떠나므로 처음 것만 둡니다.
    let away = false;
    let leftAt: string | undefined;
    // 숨은 탭에서 돌아온 뒤 첫 로드에 선을 그을 때 쓸 leftAt. 숨은 탭은 돌아온 뒤에야 글이 오는데 그때는 세지 않습니다.
    let hiddenAway = false;
    let returnedFrom: string | undefined;
    // 구분선을 그은 글 번호.
    let readMark: string | undefined;

    /** 구분선을 readMark 행에 맞춥니다. 목록을 갈아끼우면 행이 바뀌므로 다시 부릅니다. 같은 상태면 class를 건드리지 않습니다. */
    const showMark = (): void => {
        for (const row of document.querySelectorAll<HTMLElement>(`${LIST_SELECTOR} > tr`)) {
            row.classList.toggle(READ_MARK_CLASS, readMark !== undefined && rowPostNo(row) === readMark);
        }
    };

    /** 목록을 받을 때마다 새로 들어온 행으로 부릅니다. 받은 목록이 그대로였거나 페이지를 넘겼으면 빈 배열입니다. */
    const count = (rows: HTMLElement[]): void => {
        const mark = returnedFrom;
        returnedFrom = undefined;
        if (rows.length === 0) return;
        window.setTimeout(() => {
            // 선도 떠난 동안 센 수로 긋는지 정하므로 둘 중 하나만 켜져 있어도 셉니다.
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

        // 돌아오면 focus와 visibilitychange가 함께 옵니다(페이지 안 iframe으로 포커스가 옮겨도 blur가 옵니다). 떠났다 돌아온 첫 번만 선을 고칩니다.
        // 새 글이 없으면 선을 그대로 둡니다 - 잠깐 나갔다 오는 것만으로 지워지지 않습니다.
        if (away && unseen > 0) readMark = ctx.settings.readMark ? leftAt : undefined;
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
    // 문서 상태를 바꾼 것이므로 onRevoke(모듈을 끈 때)에만 되돌립니다. stopAll에서 되돌리면 새 인스턴스의 수와 구분할 표시가 필요해집니다.
    ctx.onRevoke(() => {
        clearTitle();
        clearMark();
    });

    return {count, clearTitle, clearMark, showMark};
};


