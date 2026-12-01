import {LIST_ROW_SELECTOR} from "@/core/list";
import {postKey} from "@/core/preview/cache";
import type {GalleryPreData} from "@/core/preview/types";
import {useUiStore} from "@/stores/ui";
import {smoothScroll} from "@/utils/dom";
import {isTyping} from "@/utils/event";

import type {Ctx} from "./meta";
import {buildPreData, isBlurHidden, type ListRow, listRows} from "./rows";
import {usePreviewStore} from "./ui/previewStore";

const SELECTED_CLASS = "refresherSelected";

/**
 * 목록 키보드 이동 (listKeyboard 설정). J/K로 글을 고르고 Enter로 미리보기, O로 글을 연다. Esc는 선택을 푼다.
 * 키는 위치(code)로 본다. 한글 입력 상태면 key가 'ㅓ', 'ㅏ'로 온다. 미리보기가 열려 있으면 미리보기의 키(PageUp/Down 등)에 맡긴다.
 */
export const bindListKeys = (ctx: Ctx, open: (preData: GalleryPreData) => void): void => {
    // 고른 글. 새로고침으로 행이 바뀌어도 같은 글을 다시 표시한다.
    let selected: string | null = null;

    // J/K 연타에 키마다 문서를 다시 훑지 않게 한다. 새 행이 그려지면(filter), 공개 상태가 바뀌면(isBlurHidden), 목록이 통째로 바뀌면(첫 행이 떨어져 나간다) 다시 만든다.
    let cachedRows: ListRow[] | null = null;
    let rowsDirty = false;
    const rows = (): ListRow[] => {
        if (cachedRows && !rowsDirty && cachedRows[0]?.row.isConnected) return cachedRows;
        cachedRows = listRows().filter(({row}) => !isBlurHidden(row));
        rowsDirty = false;
        return cachedRows;
    };

    const select = (entry: ListRow | undefined): void => {
        for (const row of document.querySelectorAll(`.${SELECTED_CLASS}`)) row.classList.remove(SELECTED_CLASS);
        selected = entry ? postKey(entry.pre) : null;
        if (!entry) return;
        entry.row.classList.add(SELECTED_CLASS);
        entry.row.scrollIntoView({block: "nearest", behavior: smoothScroll()});
    };

    const move = (dir: number): void => {
        const list = rows();
        const index = list.findIndex(({pre}) => postKey(pre) === selected);
        // 처음 누르면 화면에 보이는 첫 행을 고른다.
        const next = index < 0 ? list.find(({row}) => row.getBoundingClientRect().top >= 0) ?? list[0] : list[Math.max(0, Math.min(list.length - 1, index + dir))];
        select(next);
    };

    const onKey = (ev: KeyboardEvent): void => {
        // 다른 창(디시 레이어 등)이 이미 쓴 키(Esc 등)는 받지 않는다.
        if (!ctx.settings.listKeyboard || ev.defaultPrevented || ev.ctrlKey || ev.altKey || ev.metaKey || isTyping(ev)) return;
        if (usePreviewStore.getState().visible) return;

        const current = (): ListRow | undefined => rows().find(({pre}) => postKey(pre) === selected);
        // Enter, O, Esc는 고른 글이 있을 때만 받는다. 링크에 포커스가 있으면 Enter는 그 링크 몫이다.
        const idle = document.activeElement === null || document.activeElement === document.body;

        if (ev.code === "KeyJ" || ev.code === "KeyK") {
            move(ev.code === "KeyJ" ? 1 : -1);
        } else if (selected && idle && (ev.code === "Enter" || ev.code === "NumpadEnter" || ev.code === "KeyO") && !ev.repeat) {
            const entry = current();
            if (!entry) return;
            if (ev.code === "KeyO") location.href = entry.pre.link;
            else open(entry.pre);
        } else if (selected && ev.code === "Escape") {
            select(undefined);
        } else {
            return;
        }
        ev.preventDefault();
    };
    window.addEventListener("keydown", onKey, {signal: ctx.signal});

    ctx.addFilter(LIST_ROW_SELECTOR, (row) => {
        rowsDirty = true;
        if (!selected) return;
        const pre = buildPreData(row);
        if (pre && postKey(pre) === selected) row.classList.add(SELECTED_CLASS);
    });

    // '가린 내용 보기'를 누르면 흐린 행이 훑기 결과에 들어온다.
    ctx.addCleanup(useUiStore.subscribe((state, previous) => {
        if (state.blockRevealed !== previous.blockRevealed) rowsDirty = true;
    }));

    // 미리보기에서 PageUp/Down으로 넘긴 뒤 닫으면 마지막으로 본 글을 고른다. 키보드로 고르던 중일 때만.
    ctx.addCleanup(usePreviewStore.subscribe((state, previous) => {
        if (!selected || !previous.visible || state.visible || !previous.preData) return;
        const key = postKey(previous.preData);
        const entry = rows().find(({pre}) => postKey(pre) === key);
        if (entry) select(entry);
    }));
    ctx.addCleanup(() => select(undefined));
    // 끄면 Esc도 막히므로 여기서 선택을 푼다.
    ctx.onSettingsChanged((keys) => {
        if (keys.has("listKeyboard") && !ctx.settings.listKeyboard) select(undefined);
    });
};
