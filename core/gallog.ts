import QuickLRU from "quick-lru";

import {ajax} from "@/core/http/client";
import {csrfBody} from "@/core/http/cookie";
import {sendMessage} from "@/core/messaging/protocol";
import type {ModuleSettings} from "@/core/module/types";

const GALLOG_API = "https://gall.dcinside.com/api/gallog_user_layer/gallog_content_reple";

export interface GallogActivity {
    article: number;
    comment: number;
}

/** 글댓비 캐시(userinfo)의 한 사람 값. date는 받은 시각입니다. */
export interface RatioInfo extends GallogActivity {
    date: number;
}

export interface RatioData {
    ratio?: Record<string, RatioInfo>;
}

/** 글댓비 저장 상한. 최근에 받은 사람부터 이만큼만 남깁니다. */
const MAX_RATIOS = 500;

export const trimRatios = (all: Record<string, RatioInfo>): Record<string, RatioInfo> =>
    Object.fromEntries(Object.entries(all).sort(([, a], [, b]) => b.date - a.date).slice(0, MAX_RATIOS));

/** 깡계인지: 글댓합이 기준(alarm) 이하입니다. 기준이 0이면 끈 것입니다. 페이지(userinfo)와 미리보기가 같은 판정을 씁니다. */
export const isLowActivity = (ratio: GallogActivity, alarm: number): boolean => alarm > 0 && ratio.article + ratio.comment <= alarm;

/** 미리보기도 쓰는 userinfo의 글댓비 캐시와 깡계 설정. action은 깡계 처리(태그, 흐리게, 숨기기)입니다. */
export interface Ratios {
    cache: Record<string, RatioInfo>;
    alarm: number;
    action: ModuleSettings["userinfo"]["lowActivityAction"];
}

/** 이 아이디의 글, 댓글을 깡계로 가리는 방식 (흐리게, 숨기기). 가리지 않으면 undefined입니다. 미리보기 댓글이 씁니다.
 * 페이지(userinfo)처럼 글댓비를 받아 둔 유저만 판정합니다. hasOwn은 아이디가 constructor 같은 프로토타입 키일 때 캐시로 잘못 잡히지 않게 합니다. */
export const lowActivityOf = (ratios: Ratios | null, uid: string | undefined): "blur" | "hide" | undefined => {
    if (!ratios || !uid || (ratios.action !== "blur" && ratios.action !== "hide") || !Object.hasOwn(ratios.cache, uid)) return;
    const ratio = ratios.cache[uid];
    return ratio && isLowActivity(ratio, ratios.alarm) ? ratios.action : undefined;
};

/** 갤로그의 글/댓글 수 ("글,댓글" 텍스트 응답). */
const fetchGallogActivity = async (uid: string): Promise<GallogActivity | undefined> => {
    const text = await ajax.post(GALLOG_API, {
        body: await csrfBody({user_id: uid})
    }).text();

    const [article = NaN, comment = NaN] = text.split(",").map(Number);
    if (!Number.isFinite(article) || !Number.isFinite(comment)) return undefined;

    return {article, comment};
};

/** uid별 요청. 1시간 캐시하고, 받는 중인 요청은 같이 기다립니다. */
const activityCache = new QuickLRU<string, Promise<GallogActivity | undefined>>({maxSize: 500, maxAge: 3_600_000});

type ActivityListener = (uid: string, activity: GallogActivity) => void;
const listeners = new Set<ActivityListener>();

/** 새로 받은 값을 이 탭에 알립니다. 기다리던 쪽보다 먼저 불리고, 듣는 쪽이 던져도 무시합니다. */
const deliver = (uid: string, activity: GallogActivity): void => {
    for (const listener of listeners) {
        try {
            listener(uid, activity);
        } catch (e) {
            console.error(e);
        }
    }
};

/**
 * 갤로그에서 새로 받은 글/댓글 수만 알립니다(캐시값은 알리지 않습니다). 글댓비(userinfo)가 미리보기, 버블이 받은 값도 저장합니다.
 */
export const onGallogActivity = (listener: ActivityListener): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

/** 실패(undefined)는 캐시에 남지 않게 지웁니다. 그사이 같은 uid가 새 요청으로 바뀌었으면 그것은 건드리지 않습니다. */
const remember = (uid: string, request: Promise<GallogActivity | undefined>): Promise<GallogActivity | undefined> => {
    activityCache.set(uid, request);
    void request.then((activity) => {
        if (!activity && activityCache.get(uid) === request) activityCache.delete(uid);
    });
    return request;
};

/** 배경의 탭 공유 캐시와 조회권. 통신이 안 되면 이 탭이 받습니다. */
const sharedActivity = async (uid: string): Promise<{mine: boolean; cached?: GallogActivity}> => {
    try {
        return await sendMessage("refresher:gallogClaim", uid);
    } catch {
        return {mine: true};
    }
};

/** 받아 이 탭에 알리고 배경 공유 캐시에도 넣습니다. */
const fetchAndShare = async (uid: string): Promise<GallogActivity | undefined> => {
    const activity = await fetchGallogActivity(uid).catch(() => undefined);
    void sendMessage("refresher:gallogResult", {uid, activity}).catch(() => {});
    if (activity) deliver(uid, activity);
    return activity;
};

/**
 * 캐시를 거친 갤로그 글/댓글 수. 실패하면 undefined입니다.
 * 유저 버블, 미리보기(useGallogActivity)와 글댓비(userinfo)가 같이 써서 같은 사람을 두 번 묻지 않습니다.
 * 다른 탭이 이미 받아 둔 값이면 배경 공유 캐시로 바로 주고, 아니면 이 탭이 받아 나눠줍니다.
 */
export const getGallogActivity = (uid: string): Promise<GallogActivity | undefined> => {
    const known = activityCache.get(uid);
    if (known) return known;
    return remember(uid, (async () => {
        const {cached} = await sharedActivity(uid);
        if (cached) {
            deliver(uid, cached);
            return cached;
        }
        return fetchAndShare(uid);
    })());
};

/**
 * 자동 조회(새 글 폴링)용. 다른 탭이 받는 중이면 요청하지 않고 null - 다음 주기에 공유 캐시로 받습니다.
 */
export const getGallogActivityUnlessBusy = (uid: string): Promise<GallogActivity | null | undefined> => {
    const known = activityCache.get(uid);
    if (known) return known;
    return (async () => {
        const {mine, cached} = await sharedActivity(uid);
        if (cached) {
            // 알림을 받는 쪽이 같은 uid를 다시 묻는 사이 아직 캐시가 비어 있으니 먼저 기억시킵니다.
            const request = remember(uid, Promise.resolve(cached));
            deliver(uid, cached);
            return request;
        }
        if (!mine) return null;
        return remember(uid, fetchAndShare(uid));
    })();
};
