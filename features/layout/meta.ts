import {defineModuleMeta} from "@/core/module/define";
import type {ModuleContext, SettingSchema, SettingsSchema} from "@/core/module/types";
import {objectKeys} from "@/utils/misc";

/** 체크하면 숨기는 영역. 설정과 <style> 규칙을 모두 여기서 만들므로 새 항목은 여기 한 줄과 labels.ts의 이름, 설명만 추가하면 된다. */
export const HIDE_OPTIONS = {
    hideGalleryView: {selector: ".issue_wrap, #visit_history"},
    hideUselessView: {selector: "section.right_content article"},
    hideGalleryImage: {selector: "#zzbang_div"},
    removeNotice: {selector: "tr:has(em[class*=icon_notice])"},
    removeDCNotice: {
        // 설문, 광고 행은 user_name 칸, 운영자 글은 식별 코드, IP가 빈 운영자 작성자 칸.
        selector: "tr[class*=ub-content]:has(> td[user_name=운영자]), tr.ub-content:has(> .ub-writer[data-nick=운영자][data-uid=\"\"][data-ip=\"\"])"
    },
    removeGamemeca: {
        // 옛 뉴스 행과, 일반 글 행으로 그려지는 게임메카 작성자 행을 둘 다 잡는다.
        selector: "tr[data-type=icon_fnews], tr.ub-content:has(> .ub-writer[data-uid=\"gamemeca\"])"
    },
    removeAi: {selector: "tr[data-type=icon_ai]"}
} satisfies Record<string, { selector: string }>;

export const HIDE_KEYS = objectKeys(HIDE_OPTIONS);

const DEFAULT_FONTS = "Noto Sans CJK KR, NanumGothic";

/** CSS 일반 글꼴군 - 따옴표로 감싸면 키워드가 아니라 그 이름의 폰트로 해석된다. */
const GENERIC_FAMILIES = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "math", "emoji", "fangsong", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded"]);

/** "A, B" → `"A", "B", sans-serif`. 따옴표로 감싸 입력이 CSS로 새어 나가지 않게 한다. */
const toFontFamily = (value: string): string => {
    const fonts = value
        // 제어문자(줄바꿈 등)는 CSS 문자열을 끝내 뒷부분이 규칙으로 읽힌다.
        .replace(/\p{Cc}/gu, "")
        .split(",")
        .map((font) => font.trim())
        .filter(Boolean)
        .map((font) => {
            // 이미 따옴표로 감싼 이름은 한 겹 벗겨 다시 감싼다 (감싼 일반 글꼴군은 이름 그대로).
            const quoted = /^(["'])(.*)\1$/.exec(font)?.[2];
            return quoted === undefined && GENERIC_FAMILIES.has(font.toLowerCase()) ? font : `"${(quoted ?? font).replace(/["\\]/g, "\\$&")}"`;
        });

    if (!GENERIC_FAMILIES.has(fonts.at(-1)?.toLowerCase() ?? "")) fonts.push("sans-serif");
    return fonts.join(", ");
};

/** customFonts 설정값 → font-family. 비어 있으면(끄기) undefined. 디시 페이지(index.ts)와 옵션, 팝업(extensionPageVars)이 같이 쓴다. */
export const fontFamilyOf = (customFonts: string): string | undefined => (customFonts.trim() ? toFontFamily(customFonts) : undefined);

export const settings = {
    activePixel: {
        type: "range",
        default: 900,
        min: 100,
        // 모니터마다 다른 screen.width로 두면 큰 모니터에서 저장한 값이 작은 모니터에서 잘린다.
        max: 3840,
        step: 1,
        unit: "px"
    },
    forceCompact: {type: "check", default: false},
    useCompactModeOnView: {type: "check", default: true},
    ...(Object.fromEntries(HIDE_KEYS.map((key) => [key, {type: "check", default: false}])) as
        Record<(typeof HIDE_KEYS)[number], Extract<SettingSchema, { type: "check" }>>),
    pushToRight: {type: "check", default: false},
    customFonts: {type: "text", default: DEFAULT_FONTS},
    changeDCFont: {type: "check", default: true},
    bodyFontSize: {type: "range", default: 13, min: 5, max: 30, step: 1, unit: "px"}
} satisfies SettingsSchema;

export type Ctx = ModuleContext<typeof settings>;

export default defineModuleMeta({
    id: "layout",
    settings,

    // 옵션, 팝업도 같은 폰트로 (assets/styles/tailwind.css의 --font-sans가 --refresher-font를 쓴다).
    extensionPageVars: ({customFonts}): Record<`--${string}`, string> => {
        const font = fontFamilyOf(customFonts);
        return font ? {"--refresher-font": font} : {};
    }
});
