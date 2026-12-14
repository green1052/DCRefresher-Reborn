import pLimit from "p-limit";
import QuickLRU from "quick-lru";
import {storage} from "wxt/utils/storage";

import {badgeViewOf, type BadgeView, DEFAULT_BADGE_VIEW, showsUid} from "@/core/badges";
import {banReasonsOf, initDatabase, ipInfoOf, onDatabaseChange, passesIpFilter} from "@/core/database";
import {defineModule} from "@/core/module/define";
import {type GallogActivity, getGallogActivityUnlessBusy, isLowActivity, onGallogActivity, type RatioData, type RatioInfo, trimRatios} from "@/core/gallog";
import {ROWS_HIDDEN_EVENT} from "@/core/block";
import {FILTER_SKIP_ATTR} from "@/core/filtering";
import {pageGallery} from "@/core/http/urls";
import {WRITER_ROW_SELECTOR} from "@/core/list";
import {moduleDataKey} from "@/core/storage/items";
import {watchStorage} from "@/core/storage/sync";
import {onBfcacheRestore} from "@/utils/dom";
import {findMemo, useMemosStore} from "@/stores/memos";
import {isFresh, openWriterBubble, useUiStore} from "@/stores/ui";
import {objectFromEntries, objectKeys} from "@/utils/misc";

import meta, {BADGE_COLORS, type BadgeColor, type Ctx} from "./meta";

type BadgeColors = Partial<Record<BadgeColor, string>>;

const colorsOf = (ctx: Ctx): BadgeColors =>
    objectFromEntries(objectKeys(BADGE_COLORS).map((key) => [key, ctx.settings[`${key}Color`]] as const));

/** 한 번의 실행(setup)이 그리는 데 쓰는 값. 모듈을 다시 켜면 새로 만듭니다. */
interface BadgeState {
    /** 배지 색, 표시 조건. 칸마다 다시 만들지 않고 설정이 바뀔 때 한 번 만듭니다. */
    colors: BadgeColors;
    view: BadgeView;
    ratios: Record<string, RatioInfo>;
}

/** 배지를 붙이는 작성자 칸. user_name이 붙은 칸은 디시가 이미 처리한 자리라 건너뜁니다. */
const WRITER_SELECTOR = ".ub-writer:not([user_name])";
/** 작성자 칸 하나에 붙이는 배지 묶음. FILTER_SKIP_ATTR을 붙여 core/filtering이 훑지 않게 합니다. */
const BADGES_CLASS = "refresher-user-badges";

const buildBadgeSpan = (text: string, color?: string, title?: string, className = "refresherUserData"): HTMLElement => {
    const span = Object.assign(document.createElement("span"), {className, textContent: text});
    if (color) span.style.color = color;
    if (title) span.title = title;
    return span;
};

/** 작성자 영역의 닉콘/IP 바로 뒤에 배지 묶음을 넣습니다. */
const insertBadges = (element: HTMLElement, badges: HTMLElement): void => {
    const container = element.querySelector<HTMLElement>(".addbox") ?? element.querySelector<HTMLElement>(".fl > span") ?? element;
    const anchor = container.querySelector<HTMLElement>(".writer_nikcon, .ip");

    if (anchor) anchor.after(badges);
    else container.append(badges);
};

const LOW_ACTIVITY_CLASSES = {blur: "refresherLowActivityBlur", hide: "refresherLowActivityHide"} as const;
const LOW_ACTIVITY_CLASS_LIST = Object.values(LOW_ACTIVITY_CLASSES);
const LOW_ACTIVITY_SELECTOR = LOW_ACTIVITY_CLASS_LIST.map((name) => `.${name}`).join(",");

/** 깡계 숨김 변화를 알려 차단 모듈이 다시 접게 합니다. 작성자마다 불리므로 모아 보냅니다. */
let notifyQueued = false;
const notifyRowsHidden = (): void => {
    if (notifyQueued) return;
    notifyQueued = true;
    queueMicrotask(() => {
        notifyQueued = false;
        document.dispatchEvent(new Event(ROWS_HIDDEN_EVENT));
    });
};

/** 깡계 흐림, 숨김을 모두 뗍니다. 뗀 것이 있었는지 돌려줍니다. */
const clearLowActivity = (): boolean => {
    const marked = document.querySelectorAll(LOW_ACTIVITY_SELECTOR);
    for (const element of marked) element.classList.remove(...LOW_ACTIVITY_CLASS_LIST);
    return marked.length > 0;
};

const process = (ctx: Ctx, {colors, view, ratios}: BadgeState, element: HTMLElement): void => {
    // 완료 표시 없이 매번 다시 그립니다. 파싱 중인 작성자 칸(닉콘, IP 전)에서 먼저 불려도, 칸이 다 읽혀 다시 불릴 때 배지가 제자리를 찾습니다.
    element.querySelector(`.${BADGES_CLASS}`)?.remove();

    const {nick, uid, ip} = element.dataset;
    // 묶음 요소는 붙일 배지가 있을 때만 만듭니다. 배지가 없는 작성자 칸이 대부분입니다.
    const badges: HTMLElement[] = [];
    let lowActivity = false;

    const appendIdentity = (): void => {
        if (uid) {
            if (showsUid(view, element.querySelector<HTMLImageElement>("img")?.src)) badges.push(buildBadgeSpan(`(${uid})`, colors.uid, uid, "ip refresherUserData"));
            return;
        }

        const info = ip ? ipInfoOf(ip) : undefined;
        if (info && passesIpFilter(info, view.ipFilter)) badges.push(buildBadgeSpan(`[${info.label}]`, colors[info.category], info.title, "refresherUserData refresherIpInfo"));
    };

    for (const key of view.order) {
        if (key === "UID") appendIdentity();

        if (key === "MEMO") {
            const memo = findMemo({uid, ip, nick}, pageGallery);
            if (memo) badges.push(buildBadgeSpan(`[${memo.text}]`, memo.color || undefined, memo.text));
        }

        if (key === "RATIO" && uid && ctx.settings.checkRatio) {
            const cached = Object.hasOwn(ratios, uid) ? ratios[uid] : undefined;
            if (cached) {
                const text = `${cached.article}/${cached.comment}`;
                lowActivity = isLowActivity(cached, ctx.settings.alarmRatio);
                badges.push(buildBadgeSpan(`[${text}]`, lowActivity ? colors.ratioAlarm : colors.ratio, text, "ip refresherUserData"));
            }
        }

        if (key === "PERMBAN" && uid && ctx.settings.checkPermBan) {
            const reasons = banReasonsOf(uid);
            if (reasons) badges.push(buildBadgeSpan(`[${reasons}]`, colors.permBan, reasons, "ip refresherUserData"));
        }
    }

    // 깡계는 글댓비를 받아 둔 유저만 판정합니다. 목록 전체를 조회하면 갤로그 요청이 너무 많습니다.
    const action = ctx.settings.lowActivityAction;
    if (lowActivity && action === "tag") badges.push(buildBadgeSpan("[깡계]", colors.ratioAlarm, `글댓합 ${ctx.settings.alarmRatio}개 이하`));
    // 글 보기 머리는 가리지 않습니다. 머리만 가리면 본문은 그대로 보입니다 (배지 색으로만 알립니다).
    if (lowActivity && (action === "blur" || action === "hide") && !element.closest(".gallview_head")) {
        const row = element.closest<HTMLElement>(WRITER_ROW_SELECTOR) ?? element;
        const css = LOW_ACTIVITY_CLASSES[action];
        // 새로 가린 줄만 알립니다 - 알림마다 차단 모듈이 댓글 목록 전체를 다시 접습니다.
        if (!row.classList.contains(css)) notifyRowsHidden();
        row.classList.add(css);
    }

    if (badges.length > 0) {
        const group = Object.assign(document.createElement("span"), {className: BADGES_CLASS});
        group.setAttribute(FILTER_SKIP_ATTR, "");
        group.append(...badges);
        insertBadges(element, group);
    }
};

/** 설정에서 배지 색, 표시 조건을 만듭니다. 미리보기 작성자 표시(UserCard)는 같은 설정을 바로 읽어 같은 badgeViewOf로 만듭니다. */
const readBadgeSettings = (ctx: Ctx, state: BadgeState): void => {
    state.colors = colorsOf(ctx);
    state.view = badgeViewOf(ctx.settings);
};

/** 미리보기도 같은 글댓비를 쓰도록 ui 스토어에 올립니다. 지난 값은 미리보기, 버블이 읽을 때 isFresh로 걸러 새로 조회합니다. */
const publishRatios = (ctx: Ctx, {ratios}: BadgeState): void => {
    useUiStore.setState({ratios: ctx.settings.checkRatio ? {cache: ratios, alarm: ctx.settings.alarmRatio, action: ctx.settings.lowActivityAction} : null});
};

// 숨김이 다시 붙으면 process가 알립니다. 여기서는 뗀 것이 있을 때만 알려 차단 모듈이 같은 댓글 접기를 괜히 다시 하지 않게 합니다.
const rebuildAll = (ctx: Ctx, state: BadgeState): void => {
    const cleared = clearLowActivity();
    // 배지가 없던 작성자도 돕니다. 설정을 켜서 새로 생기는 배지가 있습니다 (필터 선택자와 같은 대상).
    for (const element of document.querySelectorAll<HTMLElement>(WRITER_SELECTOR)) process(ctx, state, element);
    if (cleared) notifyRowsHidden();
};

/** 몇몇 유저의 작성자 칸만 다시 그립니다. 깡계 흐림, 숨김은 process가 더하기만 하므로 먼저 뗍니다. */
const rebuildUsers = (ctx: Ctx, state: BadgeState, uids: string[]): void => {
    // 작성자 칸을 한 번만 훑습니다. 다른 탭이 글댓비를 쓸 때마다(새 글마다 최대 10명) 유저 수만큼 문서를 다시 찾지 않습니다.
    const changed = new Set(uids);
    let cleared = false;
    for (const element of document.querySelectorAll<HTMLElement>(WRITER_SELECTOR)) {
        if (!changed.has(element.dataset.uid ?? "")) continue;
        const row = element.closest<HTMLElement>(WRITER_ROW_SELECTOR) ?? element;
        cleared ||= row.matches(LOW_ACTIVITY_SELECTOR);
        row.classList.remove(...LOW_ACTIVITY_CLASS_LIST);
        process(ctx, state, element);
    }
    if (cleared) notifyRowsHidden();
};

export default defineModule(meta, {
    async setup(ctx) {
        // 배지 자리를 내는 페이지 스타일을 켭니다 (page.css). 끄면 디시 작성자 칸이 원래대로 돌아갑니다.
        document.documentElement.classList.add("refresherUserInfo");
        ctx.onRevoke(() => {
            document.documentElement.classList.remove("refresherUserInfo");
            useUiStore.setState({ratios: null});
            // 드러난 깡계 댓글도 같은 댓글 접기에 다시 세게 알립니다.
            if (clearLowActivity()) notifyRowsHidden();
            for (const element of document.querySelectorAll(`.${BADGES_CLASS}`)) element.remove();
        });

        const state: BadgeState = {colors: {}, view: DEFAULT_BADGE_VIEW, ratios: {}};
        readBadgeSettings(ctx, state);
        /** 글댓비를 받지 못한 유저 (임시 차단 포함). 디시가 막거나 실패하는 동안 새 목록마다 다시 묻지 않게 5분 동안 건너뜁니다. */
        const failedRatios = new QuickLRU<string, true>({maxSize: 500, maxAge: 5 * 60_000});
        // IP 정보·갱차 표시가 없으면 수백 KB DB를 읽지 않습니다 (버블은 열 때 따로 읽습니다).
        const needsDatabase = (): boolean => state.view.ipFilter !== "none" || ctx.settings.checkPermBan;
        ctx.onSettingsChanged(() => {
            readBadgeSettings(ctx, state);
            publishRatios(ctx, state);
            rebuildAll(ctx, state);
            // 읽고 나면 번호가 올라 아래 onDatabaseChange가 다시 그립니다.
            if (needsDatabase()) void initDatabase().catch(console.error);
        });

        // await 뒤마다 확인해, 그사이 모듈이 꺼졌으면 onRevoke가 지운 배지, 글댓비를 다시 그리지 않습니다.
        const {signal} = ctx;

        // 글댓비 캐시. moduleDataStorage 키라 백업·내보내기에서 빠집니다. 저장은 배경이 유일하게 하니 읽기만 합니다.
        const ratioKey = moduleDataKey("userinfo");

        // 작성자 우클릭으로 유저 버블(메모, 차단, 갤로그)을 엽니다. 메모는 이 모듈의 기능이라 차단 모듈이 꺼져 있어도 열려야 합니다.
        document.addEventListener("contextmenu", openWriterBubble, {capture: true, signal});

        // 저장소 글댓비를 합칩니다. 배경의 저장과 bfcache 복원이 여기로 오니, 바뀐 유저의 칸만 다시 그립니다.
        const applyStored = (next: RatioData | null): void => {
            const before = state.ratios;
            const ratios = trimRatios({...next?.ratio});
            state.ratios = ratios;
            const changed = [...new Set([...Object.keys(before), ...Object.keys(ratios)])]
                .filter((uid) => before[uid]?.date !== ratios[uid]?.date || before[uid]?.article !== ratios[uid]?.article || before[uid]?.comment !== ratios[uid]?.comment);
            if (changed.length === 0) return;

            publishRatios(ctx, state);
            rebuildUsers(ctx, state, changed);
        };

        // 감시는 읽기 전에 겁니다. 읽는 사이 온 값은 모아 뒀다가 읽은 값 대신 씁니다.
        let loading = true;
        let early: RatioData | null | undefined;
        watchStorage<RatioData>(ratioKey, (next) => {
            if (loading) early = next;
            else applyStored(next);
        }, signal);
        // bfcache에 있는 동안 받은 저장은 감시로 오지 않습니다. 돌아올 때 다시 읽습니다.
        onBfcacheRestore(async () => applyStored(await storage.getItem<RatioData>(ratioKey)), signal);

        // IP/밴 DB는 모듈 설정을 읽은 뒤 여기서 처음 읽습니다. 읽기가 끝난 뒤 필터를 걸어야 첫 배지부터 IP 정보가 붙습니다.
        const [stored] = await Promise.all([storage.getItem<RatioData>(ratioKey), needsDatabase() ? initDatabase() : null]);
        if (signal.aborted) return;
        loading = false;
        state.ratios = (early === undefined ? stored : early)?.ratio ?? {};
        publishRatios(ctx, state);

        ctx.addFilter(
            WRITER_SELECTOR,
            (element) => process(ctx, state, element)
        );

        ctx.addCleanup(useMemosStore.subscribe((current, previous) => {
            if (current.memos !== previous.memos) rebuildAll(ctx, state);
        }));

        // IP DB가 갱신되거나 갱차 목록을 다 읽으면 다시 그립니다.
        ctx.addCleanup(onDatabaseChange(() => rebuildAll(ctx, state)));

        // 받은 글댓비를 이 탭에는 바로 그립니다. 저장은 배경이 결과를 받아 합니다.
        const storeRatios = (entries: (readonly [string, GallogActivity])[]): void => {
            const now = Date.now();
            const received = Object.fromEntries(entries.map(([uid, info]) => [uid, {...info, date: now}]));
            state.ratios = trimRatios({...state.ratios, ...received});
            publishRatios(ctx, state);
            rebuildUsers(ctx, state, Object.keys(received));
        };

        // 미리보기, 버블, 새 글 조회가 받은 값을 모두 저장합니다. 새 글 조회는 uid마다 불리므로 모아 한 번만 합니다.
        let incoming: (readonly [string, GallogActivity])[] = [];
        ctx.addCleanup(onGallogActivity((uid, activity) => {
            if (!ctx.settings.checkRatio || incoming.push([uid, activity]) > 1) return;
            queueMicrotask(() => {
                const batch = incoming;
                incoming = [];
                if (!signal.aborted) storeRatios(batch);
            });
        }));

        // 조회 중인 uid. 응답이 새로고침 주기보다 늦어도 다음 새로고침이 같은 요청을 또 보내지 않게 합니다.
        const pending = new Set<string>();
        const lookups = pLimit(3);

        // 새 글 작성자의 글댓비를 조회합니다 (1시간 캐시, 앞 10개만). 새로고침 모듈이 목록에 새 글을 넣을 때 부릅니다.
        const checkNewPosts = (elements: HTMLElement[]): void => {
            if (!ctx.settings.checkRatio) return;

            const stale = [...new Set(elements.slice(0, 10).flatMap((post) => post.querySelector<HTMLElement>(".ub-writer")?.dataset.uid || []))]
                .filter((uid) => !isFresh(state.ratios[uid]) && !failedRatios.has(uid) && !pending.has(uid));
            if (stale.length === 0) return;
            for (const uid of stale) pending.add(uid);

            // 실패(undefined)는 uid마다 흡수해 나머지는 저장합니다. 다른 탭이 받는 중(null)이면 다음 주기에 공유 캐시로 받습니다(버블·미리보기가 받은 값도 같이 씁니다).
            // 한 번에 3개까지 - 새 글 10개를 한꺼번에 보내면 디시가 요청을 거립니다.
            void Promise.all(stale.map(async (uid) => [uid, await lookups(() => getGallogActivityUnlessBusy(uid))] as const)).then(async (results) => {
                for (const [uid, info] of results) {
                    if (info === undefined) failedRatios.set(uid, true);
                }
                // 새로 받은 값은 위 onGallogActivity가 이미 넣었습니다. 남은 것은 이 모듈이나 글댓비 표시가 꺼져 있을 때 받아 갤로그 캐시에만 있던 값입니다.
                const fresh = results.filter((entry): entry is [string, GallogActivity] => Boolean(entry[1]) && !isFresh(state.ratios[entry[0]]));
                if (fresh.length === 0 || signal.aborted) return;
                storeRatios(fresh);
            }).catch(console.error).finally(() => {
                for (const uid of stale) pending.delete(uid);
            });
        };

        return {checkNewPosts};
    }
});
