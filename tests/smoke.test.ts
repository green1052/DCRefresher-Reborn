import {expect, test} from "vitest";
import {fakeBrowser} from "wxt/testing/fake-browser";
import {storage} from "wxt/utils/storage";

// 하네스 확인: WXT 저장소 항목이 가짜 브라우저 위에서 돈다.
test("storage item round-trips in the fake browser", async () => {
    fakeBrowser.reset();
    const item = storage.defineItem<number>("local:test:count", {defaultValue: 0});
    expect(await item.getValue()).toBe(0);
    await item.setValue(3);
    expect(await item.getValue()).toBe(3);
    await item.removeValue();
    expect(await item.getValue()).toBe(0);
});
