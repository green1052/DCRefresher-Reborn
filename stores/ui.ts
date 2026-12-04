import {create} from "@/utils/store";

import {needOverlayWhen} from "@/components/overlay/demands";
import type {Ratios} from "@/core/gallog";
import {pageGallery} from "@/core/http/urls";
import type {MemoType} from "@/core/storage/types";
import {eventTarget} from "@/utils/dom";

type ToastLevel = "info" | "error" | "warning";

export interface ToastData {
    content: string;
    type: ToastLevel;
    autoClose: number;
    /** 토스트에 붙는 버튼 (되돌리기 등). 누르면 토스트를 닫고 run을 부른다. */
    action?: { label: string; run: () => void };
}

export interface SelectedUser {
    nick?: string;
    uid?: string;
    ip?: string;
    /** 닉콘 이미지 주소(고정닉/반고정닉). 없으면 유동닉이다. */
    icon?: string;
    /** 우클릭한 디시콘 코드 (dccon.php?no= 값). */
    dccon?: string;
    /** 갤러리 한정 차단, 메모에 쓰는 갤러리. 미리보기 글에서 연 버블은 그 글의 갤러리를 넘긴다 (selectedGallery). */
    gallery?: string;
}

export interface MemoTargetState {
    targets: Partial<Record<MemoType, string>>;
    initialType: MemoType;
    /** 버블에서 넘어온 갤러리 (SelectedUser.gallery). */
    gallery?: string;
}

/**
 * 버블, 메모 창의 갤러리: 연 쪽이 넘긴 것, 없으면 이 문서의 갤러리다.
 * 지금 주소는 '주소창에 게시글 주소 표시'를 켰을 때만 미리보기 글 주소로 바뀌므로 쓰지 않는다.
 */
export const selectedGallery = (gallery: string | undefined): string | null => gallery ?? pageGallery;

/**
 * 글댓비가 1시간 안에 받은 값인지. 지난 값은 미리보기, 버블이 새로 조회하고, userinfo는 그 유저의 새 글이 올라오면 다시 조회한다.
 * 목록 배지는 지난 값도 그대로 보인다. 1시간 뒤 지우면 새 글이 드문 갤러리에선 배지가 거의 남지 않는다.
 */
export const isFresh = <T extends { date: number }>(info?: T): info is T => info !== undefined && Date.now() - info.date <= 3600_000;

interface UiState {
    /** 오버레이가 아직 받지 않은 토스트. 마지막이 가장 최근 것이다. 띄우고 닫는 것은 ToastHost가 맡는다. */
    toasts: ToastData[];
    selected: SelectedUser | null;
    bubble: { x: number; y: number } | null;
    memo: MemoTargetState | null;
    /** 글댓비 캐시와 깡계 기준, 처리 (userinfo). 글댓비 표시를 끄거나 모듈이 꺼져 있으면 null. 지난 값도 있으니 isFresh로 가려 읽는다. */
    ratios: Ratios | null;
    /** 차단 모듈의 '가린 내용 보기' (이 페이지에서만, 저장하지 않는다). 미리보기도 따른다. 모듈이 꺼져 있으면 false다. */
    blockRevealed: boolean;

    showToast: (content: string, type?: ToastLevel, autoClose?: number, action?: ToastData["action"]) => void;
    /** user를 고르고 (x, y)에 유저 버블을 연다. 버블의 메모, 차단은 고른 대상에 건다. */
    openBubble: (user: SelectedUser, x: number, y: number) => void;
    closeBubble: () => void;
    /** 버블에서 고른 대상의 메모 다이얼로그를 연다. */
    openMemo: (user: SelectedUser) => void;
    closeMemo: () => void;
}

export const useUiStore = create<UiState>((set, get) => ({
    toasts: [],
    selected: null,
    bubble: null,
    memo: null,
    ratios: null,
    blockRevealed: false,

    showToast: (content, type = "info", autoClose = 5000, action) => {
        set({toasts: [...get().toasts, {content, type, autoClose, action}]});
    },

    openBubble: (selected, x, y) => set({selected, bubble: {x, y}}),
    closeBubble: () => set({bubble: null}),

    openMemo: (selected) => {
        const targets: Partial<Record<MemoType, string>> = {};
        if (selected.nick) targets.NICK = selected.nick;
        if (selected.uid) targets.UID = selected.uid;
        if (selected.ip) targets.IP = selected.ip;

        set({bubble: null, memo: {targets, initialType: selected.uid ? "UID" : selected.ip ? "IP" : "NICK", gallery: selected.gallery}});
    },

    closeMemo: () => set({memo: null})
}));

/** text를 클립보드에 복사하고 결과를 토스트로 알린다. done은 성공 문구, failed는 실패 문구다. */
export const copyText = (text: string, done: string, failed: string): Promise<void> => {
    const {showToast} = useUiStore.getState();
    return navigator.clipboard.writeText(text).then(
        () => showToast(done),
        () => showToast(failed, "error")
    );
};

/**
 * 페이지의 작성자 칸(.ub-writer)을 우클릭하면 브라우저 메뉴 대신 유저 버블(차단, 메모, 갤로그)을 연다. document의 capture 리스너로 건다.
 * 차단과 유저 정보 모듈이 각자 건다. 메모는 차단 모듈을 꺼도 쓸 수 있어야 한다.
 * 둘 다 켜져 있으면 먼저 받은 쪽이 열고, 나머지는 defaultPrevented를 보고 건너뛴다. Shift+우클릭은 브라우저 메뉴로 남긴다.
 */
export const openWriterBubble = (ev: MouseEvent): void => {
    if (ev.defaultPrevented || ev.shiftKey) return;

    const target = eventTarget(ev);
    const writer = target instanceof Element ? target.closest<HTMLElement>(".ub-writer") : null;
    if (!writer) return;

    const {nick, uid, ip} = writer.dataset;
    if (!nick && !uid && !ip) return;

    ev.preventDefault();
    // 닉콘(고정닉/반고정닉) 주소도 버블 머리에 보여 준다.
    const icon = writer.querySelector(".writer_nikcon img")?.getAttribute("src") ?? undefined;
    useUiStore.getState().openBubble({nick, uid, ip, icon}, ev.clientX, ev.clientY);
};

// 토스트, 유저 버블, 메모 창이 뜨면 오버레이를 띄운다 (components/overlay/demands.ts). 글댓비, 가린 내용 보기처럼 setup이 늘 채우는 값은 넣지 않는다.
needOverlayWhen(useUiStore, ({toasts, bubble, memo}) => Boolean(toasts.length || bubble || memo));
