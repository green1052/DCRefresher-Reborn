import {overlay} from "@/components/overlay/shadow";

/** signal이 abort되면 부르지 않습니다. */
export const whenDomReady = (run: () => void, signal?: AbortSignal): void => {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run, {once: true, signal});
    else run();
};

/** 디시가 제목 칸 등에 넣은 <script>는 실행된 뒤에도 남아 textContent에 소스가 붙으므로, 바로 아래 <script> 글자는 뺍니다. */
export const textWithoutScripts = (element: Element | null | undefined): string =>
    element ? Array.from(element.childNodes, (node) => (node.nodeName === "SCRIPT" ? "" : node.textContent)).join("").trim() : "";

/** bfcache 복귀 탭은 저장소 변경을 못 받았으니 돌아올 때 다시 읽습니다. */
export const onBfcacheRestore = (run: () => Promise<void>, signal?: AbortSignal): void => {
    window.addEventListener("pageshow", (ev) => {
        if (ev.persisted) void run().catch(console.error);
    }, {signal});
};

/** 동작 줄이기(prefers-reduced-motion)를 켰으면 바로 옮깁니다. */
export const smoothScroll = (): ScrollBehavior => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

/** document_start엔 head가 없을 수 있고, 재주입 인스턴스의 style도 이어 씁니다. */
export const writeStyle = (id: string, css: string): (() => void) => {
    const style = document.querySelector<HTMLStyleElement>(`style#${id}`)
        ?? document.documentElement.appendChild(Object.assign(document.createElement("style"), {id}));
    style.textContent = css;
    return () => style.remove();
};

/** document/window 리스너에서는 shadow DOM 안 요소가 shadow host로 재지정되므로 composedPath로 되찾습니다. */
export const eventTarget = (ev: Event): EventTarget | null => ev.composedPath()[0] ?? ev.target;

/** 조합키는 브라우저 몫이라 가로채지 않습니다. */
export const hasModifier = (ev: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "metaKey" | "shiftKey">): boolean =>
    ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey;

/** 한글 입력 상태에선 ev.key가 'ㅇ'가 되어 영문·숫자는 code로 읽습니다. */
export const pressedKey = (ev: Pick<KeyboardEvent, "code" | "key">): string =>
    (/^(?:Key|Digit)([A-Z\d])$/.exec(ev.code)?.[1] ?? ev.key).toLowerCase();

/** 모달 다이얼로그(components/dialogs.tsx, ImageViewer.tsx)의 배경. 떠 있으면 그 창이 키를 받습니다. */
const MODAL_OVERLAY_SELECTOR = "[data-slot=dialog-overlay]";

/** 단축키를 무시할지. */
export const isTyping = (ev: Event): boolean => {
    // 미리보기 창(비모달 div)은 저마다 키를 받으므로 세지 않습니다. 이미지 크게 보기는 모달 dialog-overlay라 잡힙니다.
    if (overlay.portal?.querySelector(MODAL_OVERLAY_SELECTOR)) return true;
    // native 모달(dialogs.tsx)은 overlay.portal 밖 shadow 트리에도 열리므로 이벤트 경로로도 찾습니다.
    if (ev.composedPath().some((node) => node instanceof HTMLDialogElement && node.open)) return true;

    const target = eventTarget(ev);
    return target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
};

/** Tailwind dark: 변형은 조상의 dark 클래스를 봅니다. daisyUI 테마(data-theme=light/black)와 color-scheme도 여기서 정합니다. */
const setAppearance = (root: HTMLElement, dark: boolean): void => {
    root.classList.toggle("dark", dark);
    root.dataset.theme = dark ? "black" : "light";
    root.style.colorScheme = dark ? "dark" : "light";
};

/** 시스템 다크 모드를 따라갑니다 (옵션, 팝업). 첫 렌더 전에 불러 밝은 화면이 비치지 않게 합니다. */
export const followSystemAppearance = (): void => {
    const root = document.documentElement;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    setAppearance(root, query.matches);
    query.addEventListener("change", (ev) => setAppearance(root, ev.matches));
};

/** 디시 다크모드(#css-darkmode 스타일시트)를 따라갑니다 (오버레이). 감시를 멈추는 함수를 돌려줍니다. */
export const followDcAppearance = (root: HTMLElement): (() => void) => {
    const apply = (): void => setAppearance(root, document.getElementById("css-darkmode") !== null);
    apply();
    const observer = new MutationObserver(apply);
    // 글쓰기 페이지에서는 디시가 새로고침 없이 링크를 body에 붙였다 뗍니다 (_js__common.js darkmode()).
    for (const target of [document.head, document.body]) {
        if (target) observer.observe(target, {childList: true});
    }
    return () => observer.disconnect();
};
