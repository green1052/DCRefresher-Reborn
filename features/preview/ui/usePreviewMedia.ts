import { useEffect } from "preact/hooks";
import { type RefObject } from "preact";

import {blockMode, dcconCode, isBlocked} from "@/core/block";
import type {ModuleSettings} from "@/core/module/types";
import {useRunningModuleSettings} from "@/core/module/useModuleSettings";
import {useBlocksStore} from "@/stores/blocks";

import {watchGifVideos} from "./gifVideos";

/**
 * 디시 투표 iframe(pollFrame)은 페이지 스크립트가 안쪽 본문 높이로 맞춥니다(frame.height = body.offsetHeight).
 * 미리보기는 shadow DOM 안이라 그 스크립트가 없어 속성 크기(459×437) 그대로입니다. 안쪽 내용을 재서 대신 맞춥니다.
 * 다른 출처 iframe은 안을 읽을 수 없어 그대로 둡니다.
 */
const fitPolls = (root: HTMLElement): (() => void) => {
    const observers = new Map<HTMLIFrameElement, ResizeObserver>();
    const listeners = new AbortController();

    for (const frame of root.querySelectorAll<HTMLIFrameElement>('iframe[name="pollFrame"]')) {
        const fit = (): void => {
            // 프레임당 옵저버는 하나입니다. 다시 로드되면 떠난 문서를 보던 옵저버를 끊습니다.
            observers.get(frame)?.disconnect();

            const doc = frame.contentDocument;
            // 투표(poll/vote)는 body가 <script>로, 결과(poll/vote_result)는 숨은 input으로 시작해 그것을 재면 0×0으로 접히므로 높이가 있는 첫 요소를 잽니다.
            const container = doc && Array.from(doc.body.children).find((element): element is HTMLElement => element.getBoundingClientRect().height > 0);
            if (!doc || !container) return;

            // 글꼴, 배율에 따라 1px만 넘쳐도 안쪽에 스크롤바가 생겨 내용을 가리므로 끕니다.
            doc.documentElement.style.overflow = "hidden";

            const observer = new ResizeObserver(() => {
                // 다시 로드되는 중(load 전)엔 떠난 문서의 요소가 0으로 재어져 프레임이 접히므로 무시합니다.
                if (frame.contentDocument !== doc) return;
                // 컨테이너 크기만 주면 잘립니다. 안쪽 body 여백(양쪽 대칭)을 더하고 소수점은 올립니다.
                const {width, height} = container.getBoundingClientRect();
                frame.style.width = `${Math.ceil(width + container.offsetLeft * 2)}px`;
                frame.style.height = `${Math.ceil(height + container.offsetTop * 2)}px`;
            });
            observer.observe(container);
            observers.set(frame, observer);
        };

        if (frame.contentDocument?.readyState === "complete" && frame.contentDocument.URL !== "about:blank") fit();
        // 다시 로드되면(새로고침 등) 안쪽 문서가 바뀌므로 load마다 다시 맞춥니다.
        frame.addEventListener("load", fit, {signal: listeners.signal});
    }

    return () => {
        listeners.abort();
        for (const observer of observers.values()) observer.disconnect();
    };
};

/** 차단 디시콘에 data-blocked를 답니다. */
const markBlockedDccons = (root: HTMLElement, gallery: string | undefined, block: ModuleSettings["block"] | undefined, hideOnly: boolean): void => {
    const mode = block && (hideOnly ? "hide" : blockMode(block));

    for (const dccon of root.querySelectorAll<HTMLElement>(".written_dccon")) {
        const code = dcconCode(dccon);
        if (mode && code && isBlocked(useBlocksStore.getState(), "DCCON", code, gallery)) dccon.dataset.blocked = mode;
        else delete dccon.dataset.blocked;
    }
};

/**
 * 미리보기 본문(Frame.tsx의 PostContents, Mini.tsx)에 넣은 HTML을 손봅니다. html이 바뀌면 다시 봅니다.
 * 디시 투표 iframe 크기를 맞추고, 깨진 움짤, 디시콘 mp4는 디시처럼 gif로 바꾸고, 차단 디시콘은 페이지 글 보기처럼 그것만 가립니다.
 * 차단은 차단 목록이나 설정이 바뀌어도 다시 봅니다. hideOnly면 흐리게 처리여도 숨깁니다.
 */
export const usePreviewMedia = (ref: RefObject<HTMLElement | null>, html: string | undefined, gallery: string | undefined, hideOnly = false): void => {
    const block = useRunningModuleSettings("block");
    const blockEntries = useBlocksStore((s) => s.entries);
    const blockDefaults = useBlocksStore((s) => s.defaults);

    useEffect(() => (ref.current ? fitPolls(ref.current) : undefined), [html]);
    useEffect(() => (ref.current ? watchGifVideos(ref.current) : undefined), [html]);
    useEffect(() => {
        if (ref.current) markBlockedDccons(ref.current, gallery, block, hideOnly);
    }, [html, gallery, block, blockEntries, blockDefaults, hideOnly]);
};
