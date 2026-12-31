import {describe, expect, test} from "vitest";
import {fontFamilyOf, toFontFamily} from "@/features/layout/meta";

describe("toFontFamily", () => {
    test.each([
        ["Pretendard", '"Pretendard", sans-serif'],
        ["Noto Sans KR, Malgun Gothic", '"Noto Sans KR", "Malgun Gothic", sans-serif'],
        ["  Pretendard  , , Malgun,\t", '"Pretendard", "Malgun", sans-serif'],
        ["Pretendard, serif", '"Pretendard", serif'],
        ["Pretendard, SANS-SERIF", '"Pretendard", SANS-SERIF'],
        ["monospace, Pretendard", 'monospace, "Pretendard", sans-serif'],
        ["sans-serif", "sans-serif"],
        // A name that is already quoted is unwrapped and quoted again; a quoted generic family is a font of that name.
        ["'Noto Sans KR', monospace", '"Noto Sans KR", monospace'],
        ['"serif"', '"serif", sans-serif'],
        // Nothing left to use: the fallback alone.
        ["", "sans-serif"],
        ["   ", "sans-serif"],
        [",", "sans-serif"],
        ["\n\t", "sans-serif"],
        // A control character would end the CSS string and turn the rest into rules, so they are dropped first.
        ["Foo\nbar", '"Foobar", sans-serif'],
        ["Foo\u0000Bar\u007F", '"FooBar", sans-serif'],
        ["Pretendard\n} body { background: url(evil) }", '"Pretendard} body { background: url(evil) }", sans-serif']
    ] as const)("toFontFamily(%j) is %j", (value, expected) => {
        expect(toFontFamily(value)).toBe(expected);
    });

    test("toFontFamily escapes quotes and backslashes, so no name can close its CSS string early", () => {
        expect(toFontFamily('My "Font"')).toBe('"My \\"Font\\"", sans-serif');
        expect(toFontFamily("C:\\Fonts\\")).toBe('"C:\\\\Fonts\\\\", sans-serif');
        // Quotes that do not wrap the whole name are not unwrapped, only escaped.
        expect(toFontFamily('"Pretendard')).toBe('"\\"Pretendard", sans-serif');
        expect(toFontFamily("'Pretendard\"")).toBe('"\'Pretendard\\"", sans-serif');
        // A backslash inside an already quoted name cannot escape the closing quote.
        expect(toFontFamily('"a\\"')).toBe('"a\\\\", sans-serif');
    });
});

test("fontFamilyOf is undefined while the setting is blank (the font change is off), and the font family otherwise", () => {
    expect(fontFamilyOf("")).toBeUndefined();
    expect(fontFamilyOf(" \n ")).toBeUndefined();
    expect(fontFamilyOf("Pretendard")).toBe('"Pretendard", sans-serif');
});
