import {defineModule} from "@/core/module/define";
import {isViewPage, queryString} from "@/core/http/urls";
import {writeStyle} from "@/utils/dom";

import meta, {type Ctx, HIDE_KEYS, HIDE_OPTIONS, fontFamilyOf} from "./meta";

const COMPACT_KEYS = new Set<keyof Ctx["settings"]>(["forceCompact", "useCompactModeOnView"]);
const PUSH_CLASS = "refresherPushToRight";
/** <html>에 단다 - page.css의 모듈 규칙(스크롤바)이 모듈이 켜졌을 때만 적용되게 한다. */
const ROOT_CLASS = "refresherLayout";
const HIDE_STYLE_ID = "refresher-layout-hide";
const HIDE_SET = new Set<string>([...HIDE_KEYS, "pushToRight"]);
const FONT_STYLE_ID = "refresher-fonts";
const FONT_KEYS = new Set<keyof Ctx["settings"]>(["customFonts", "changeDCFont", "bodyFontSize"]);

// changeDCFont가 켜졌을 때 폰트를 바꿀 디시 요소. :root 접두사로 명시도를 올려 디시 규칙을 이긴다.
const DC_FONT_TARGETS = ["body", "button", "input", "textarea", "select", ".gall_list", ".view_content_wrap", ".view_comment div", ".btn_cmt_open", ".btn_cmt_close"]
    .map((selector) => `:root ${selector}`)
    .join(", ");

// 디시콘 샵은 본문 영역이 .right_content라서 컴팩트 규칙이 사이드바로 판단해 숨긴다.
const isDcconShop = location.hostname === "dccon.dcinside.com";

/** narrow: 창 폭이 기준(activePixel)보다 좁은지. */
const applyCompact = (ctx: Ctx, narrow: boolean): void => {
    const compact = narrow || ctx.settings.forceCompact;
    const useCompact = compact && !isDcconShop && (!isViewPage || ctx.settings.useCompactModeOnView);

    document.documentElement.classList.toggle("refresherCompact", useCompact);
};

/** 쓴 <style>을 떼는 정리 함수를 돌려준다 (writeStyle이 같은 요소를 이어 쓰므로 몇 번을 불러도 같다). */
const applyHide = (ctx: Ctx): (() => void) => {
    // 공지 모아보기(?exception_mode=notice)에서는 공지를 숨기지 않는다 (디시 공지도).
    const noticePage = queryString("exception_mode") === "notice";

    // 선택자마다 규칙을 따로 둔다. 하나로 합치면 :has 등을 모르는 브라우저가 규칙 전체를 버린다.
    const removeHideStyle = writeStyle(HIDE_STYLE_ID, HIDE_KEYS
        .filter((key) => ctx.settings[key] && !(noticePage && (key === "removeNotice" || key === "removeDCNotice")))
        .map((key) => `${HIDE_OPTIONS[key].selector} { display: none !important; }`)
        .join("\n"));

    // 본문 확장은 잡다 링크가 숨겨졌을 때만 (page.css의 폭 조정).
    document.documentElement.classList.toggle(PUSH_CLASS, ctx.settings.pushToRight && ctx.settings.hideUselessView);
    return removeHideStyle;
};

const fontCss = (ctx: Ctx, fonts: string): string => {
    const size = ctx.settings.bodyFontSize;

    // 확장 UI(shadow DOM)엔 선택자가 닿지 않으므로 상속되는 커스텀 속성으로 넘긴다 (assets/styles/tailwind.css, features/preview/overlay.css).
    const css = [`:root { --refresher-font: ${fonts}; --refresher-preview-font-size: ${size + 2}px; }`];

    if (ctx.settings.changeDCFont) {
        css.push(`${DC_FONT_TARGETS} { font-family: ${fonts}; }`, `:root .write_div { font-size: ${size}px; }`);
    }

    return css.join("\n");
};

/** 폰트 이름이 비어 있으면(끄기) 쓰지 않는다. 쓴 <style>을 떼는 정리 함수를 돌려준다. */
const applyFont = (ctx: Ctx): (() => void) | undefined => {
    const fonts = fontFamilyOf(ctx.settings.customFonts);
    return fonts ? writeStyle(FONT_STYLE_ID, fontCss(ctx, fonts)) : undefined;
};

export default defineModule(meta, {
    setup(ctx) {
        let removeHideStyle: (() => void) | undefined;
        let removeFontStyle: (() => void) | undefined;
        ctx.onRevoke(() => {
            // 폭 감시는 모듈을 멈출 때 ctx.signal로 이미 풀렸다 (watchWidth).
            removeHideStyle?.();
            removeFontStyle?.();

            document.documentElement.classList.remove("refresherCompact", PUSH_CLASS, ROOT_CLASS);
        });

        // 창 폭 감시. 기준이 바뀌면 새로 건다.
        let width: { query: MediaQueryList; watch: AbortController } | undefined;
        const compact = (): void => applyCompact(ctx, width?.query.matches === true);
        /** 창 폭이 기준(activePixel)을 넘나들 때만 다시 맞춘다 - resize는 창 크기를 바꾸는 동안 수십 번 온다. */
        const watchWidth = (): void => {
            width?.watch.abort();
            width = {query: window.matchMedia(`(max-width: ${ctx.settings.activePixel}px)`), watch: new AbortController()};
            width.query.addEventListener("change", compact, {signal: AbortSignal.any([ctx.signal, width.watch.signal])});
            compact();
        };

        watchWidth();
        removeHideStyle = applyHide(ctx);
        removeFontStyle = applyFont(ctx);
        document.documentElement.classList.add(ROOT_CLASS);
        ctx.onSettingsChanged((keys) => {
            if (keys.has("activePixel")) watchWidth();
            if (!keys.isDisjointFrom(COMPACT_KEYS)) compact();
            if ([...keys].some((key) => HIDE_SET.has(key))) removeHideStyle = applyHide(ctx);
            if (!keys.isDisjointFrom(FONT_KEYS)) {
                removeFontStyle?.();
                removeFontStyle = applyFont(ctx);
            }
        });
    }
});
