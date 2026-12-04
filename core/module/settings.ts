import {storage} from "wxt/utils/storage";

import {MODULES_KEY, moduleSettingsKey} from "@/core/storage/items";
import {readItems} from "@/core/storage/sync";
import type {SettingValue} from "@/core/storage/types";
import {isRecord} from "@/utils/misc";

import type {ModuleDefinition, SettingSchema} from "./types";

/** 모듈 on/off. 저장값이 boolean이 아니면(가져온 설정의 "false" 문자열 등) defaultEnable을 따른다. 콘텐츠, 배경, 옵션이 모두 이 함수로 판단한다. */
export const isModuleEnabled = (def: Pick<ModuleDefinition, "id" | "defaultEnable">, enables: Record<string, unknown>): boolean => {
    const value = enables[def.id];
    return typeof value === "boolean" ? value : def.defaultEnable ?? true;
};

/** 스키마의 기본값. order는 복사해 돌려주므로 받은 쪽이 고쳐도 스키마는 그대로다. */
export const defaultValue = (schema: SettingSchema): SettingValue => (schema.type === "order" ? [...schema.default] : schema.default);

/**
 * 저장값을 스키마에 맞춘다. 타입이 틀리면 기본값, range는 step 단위로 맞춰 min~max로 자르고(가져온 설정의 소수 등을 바로잡는다), order는 없거나 겹친 항목을 빼고 새 항목을 덧붙인다.
 */
export const normalizeSetting = (schema: SettingSchema, value: unknown): SettingValue => {
    switch (schema.type) {
        case "check":
            return typeof value === "boolean" ? value : schema.default;
        case "text":
            return typeof value === "string" ? value.slice(0, schema.maxLength) : schema.default;
        case "option":
            return typeof value === "string" && Object.hasOwn(schema.items, value) ? value : schema.default;
        case "key":
            return typeof value === "string" && /^[a-z0-9]$/.test(value) ? value : schema.default;
        case "color":
            return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : schema.default;
        case "range":
            return typeof value === "number" && Number.isFinite(value)
                ? Math.min(schema.max, Math.max(schema.min, schema.min + Math.round((value - schema.min) / schema.step) * schema.step))
                : schema.default;
        case "order": {
            const itemKeys = new Set(Object.keys(schema.items));
            // 가져온 값에 같은 항목이 두 번 있으면 배지가 두 번 그려지므로 첫 자리만 남긴다.
            const stored = [...new Set((Array.isArray(value) ? value : schema.default).filter(
                (key): key is string => typeof key === "string" && itemKeys.has(key)
            ))];
            for (const key of schema.default) {
                if (itemKeys.has(key) && !stored.includes(key)) stored.push(key);
            }
            return stored;
        }
    }
};

/** 저장소의 모듈 on/off 값. 없거나 모양이 다르면 빈 객체(모두 defaultEnable). */
export const enablesOf = (stored: unknown): Record<string, unknown> => (isRecord(stored) ? stored : {});

/** 저장된 모듈 on/off 기록. 설정까지 함께 읽을 때는 readModuleStorage. */
export const readEnables = async (): Promise<Record<string, unknown>> => enablesOf(await storage.getItem(MODULES_KEY));

/**
 * 저장소의 모듈 설정을 스키마에 맞춘다. 없거나 모양이 다르면 기본값.
 * 옵션 스토어, 콘텐츠 레지스트리, 배경이 같은 값을 보도록 모두 이 함수를 쓴다.
 */
export const settingsOf = (def: Pick<ModuleDefinition, "settings">, stored: unknown): Record<string, SettingValue> => {
    const values = isRecord(stored) ? stored : {};
    return Object.fromEntries(Object.entries(def.settings ?? {}).map(([key, schema]) => [key, normalizeSetting(schema, values[key])]));
};

/**
 * 모듈 on/off와 주어진 모듈들의 설정을 한 번의 storage.local.get으로 읽는다. 모듈마다 따로 읽으면 왕복이 모듈 수만큼 쌓인다.
 * 항목(defineItem)은 만드는 순간 키마다 한 번 더 읽으므로 키로 읽는다 (core/storage/items.ts). 설정은 저장소 값 그대로다 (settingsOf로 맞춘다).
 * 콘텐츠 레지스트리, 배경 모듈이 같이 쓴다.
 */
export const readModuleStorage = async (ids: readonly string[]): Promise<{ enables: Record<string, unknown>; settings: Map<string, unknown> }> => {
    const items = await readItems([MODULES_KEY, ...ids.map(moduleSettingsKey)]);
    return {enables: enablesOf(items.get(MODULES_KEY)), settings: new Map(ids.map((id) => [id, items.get(moduleSettingsKey(id)) ?? null]))};
};

/** fonts 모듈이 layout으로 합쳐지기 전에 가지고 있던 설정. */
const FONTS_SETTINGS = ["customFonts", "changeDCFont", "bodyFontSize"];

/**
 * 옛 fonts 모듈의 on/off와 설정을 layout으로 옮긴다. 설치 때(배경), 옵션·팝업 첫 그리기, 설정 가져오기 뒤에 부른다.
 * 없어진 모듈의 키를 지우는 pruneStaleSettings(stores/modules.ts)보다 먼저 와야 하고, 호출자가 moduleSettings 잠금을 쥔다. 옮길 게 없으면 쓰지 않는다.
 */
export const migrateFontsSettings = async (): Promise<void> => {
    const fontsKey = moduleSettingsKey("fonts");
    const layoutKey = moduleSettingsKey("layout");
    const items = await readItems([MODULES_KEY, fontsKey, layoutKey]);
    const storedEnables = items.get(MODULES_KEY);
    const enables: Record<string, unknown> = isRecord(storedEnables) ? {...storedEnables} : {};
    const storedLayout = items.get(layoutKey);
    const layout: Record<string, unknown> = isRecord(storedLayout) ? {...storedLayout} : {};
    const fonts = items.get(fontsKey);
    if (!Object.hasOwn(enables, "fonts") && !isRecord(fonts)) return;

    // 둘 중 하나라도 켜져 있으면 layout도 켠다 - 폰트만 쓰던 사람이 폰트를 잃지 않게. layout에 이미 있는 값은 덮지 않는다.
    const on = (id: string): boolean => enables[id] !== false;
    if (!Object.hasOwn(layout, "changeFont")) layout.changeFont = on("fonts");
    if (isRecord(fonts)) {
        for (const key of FONTS_SETTINGS) {
            if (Object.hasOwn(fonts, key) && !Object.hasOwn(layout, key)) layout[key] = fonts[key];
        }
    }

    // layout을 직접 끈 사람에겐 컴팩트 모드가 켜지지 않게 폭 조건을 바닥으로 내린다 (숨기기 항목은 기본이 꺼져 있다).
    if (enables.layout === false && on("fonts")) layout.activePixel = 100;
    enables.layout = on("layout") || on("fonts");
    delete enables.fonts;
    await storage.setItems([{key: MODULES_KEY, value: enables}, {key: layoutKey, value: layout}]);
    if (fonts !== undefined) await storage.removeItems([fontsKey]);
};
