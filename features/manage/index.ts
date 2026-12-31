import {documentUrl, pageGallery, pagePostNo, postSearchUrl, rowPostNo} from "@/core/http/urls";
import {LIST_ROW_SELECTOR, WRITER_ROW_SELECTOR} from "@/core/list";
import {sendMessage} from "@/core/messaging/protocol";
import {defineModule} from "@/core/module/define";
import {NUMBERED_SOURCE} from "@/core/preview/parser";
import {deletePost} from "@/core/preview/request";
import {notifyManage} from "@/stores/notify";
import {useUiStore} from "@/stores/ui";
import {textWithoutScripts, whenDomReady} from "@/utils/dom";
import {isGalleryManager} from "@/utils/user";

import meta from "./meta";

const ORIGIN_CLASS = "refresherImageOrigin";
const SEARCH_CLASS = "refresherTitleSearch";

const hexBytes = (hex: string): number[] => Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));

/** 디시 이미지 주소의 id는 올린 갤러리 아이디를 MD5("dcinside")와 XOR한 값입니다. 아이디는 16자까지 담기고, 미니 갤러리는 "mi$"가 붙습니다. */
const IMAGE_ID_KEY = hexBytes("4dddb04685b258c60edfb6d576b1445d");

const uploadedGallery = (src: string): string | undefined => {
    const url = URL.parse(src);
    const id = url?.hostname.startsWith("dcimg") ? url.searchParams.get("id") : null;
    return id ? String.fromCharCode(...hexBytes(id).map((byte, index) => byte ^ IMAGE_ID_KEY[index % IMAGE_ID_KEY.length]!)) : undefined;
};

/** 디시에서 받은 이미지의 파일 이름: 갤러리아이디-날짜-시각-번호(-resize).확장자. */
const DOWNLOADED_NAME = /^([a-z0-9_]+)-\d{8}-\d{6}-\d{3}(?:-resize)?\.\w+$/;

/** 다른 갤러리에서 올린 본문 이미지와, 다른 갤러리에서 받은 첨부 파일을 제목 위에 알립니다. */
const showImageOrigin = (head: Element): void => {
    const gallery = pageGallery ?? "";
    const own = new Set([gallery, `mi$${gallery}`].map((id) => id.slice(0, 16)));
    const foreign = new Map<string, string[]>();
    const check = (source: string | undefined, label: string): void => {
        if (source && !own.has(source.slice(0, 16))) foreign.set(source, [...(foreign.get(source) ?? []), label]);
    };

    const media = document.querySelectorAll<HTMLImageElement | HTMLVideoElement>(".write_div :is(img:not(.written_dccon, .og-img), video)");
    // 늦게 불러오는 이미지는 data-original, GIF 영상은 data-src에 주소가 있습니다. 번호는 디시처럼 첨부만 셉니다.
    let number = 0;
    for (const element of media) {
        const source = element.dataset.original ?? element.dataset.src ?? element.src;
        if (NUMBERED_SOURCE.test(source)) check(uploadedGallery(source), `${++number}번`);
    }
    for (const [index, item] of document.querySelectorAll(".appending_file li").entries()) {
        check(DOWNLOADED_NAME.exec(item.textContent?.trim() ?? "")?.[1], `첨부 ${index + 1}번`);
    }
    if (foreign.size === 0) return;

    const text = Array.from(foreign, ([source, labels]) => `${source}(${labels.join(", ")})`).join(", ");
    head.prepend(Object.assign(document.createElement("p"), {className: ORIGIN_CLASS, textContent: `다른 갤러리의 이미지: ${text}`}));
};

/** 제목이 같은 글을 디시 통합검색에서 찾습니다. 검색은 낱말 단위라 제목이 똑같은 글만 추리고, 이 글은 뺍니다. */
const searchSameTitle = async (button: HTMLButtonElement, title: string): Promise<void> => {
    const {showToast} = useUiStore.getState();
    const openResults = {label: "검색 결과 보기", run: () => window.open(postSearchUrl(title), "_blank", "noopener")};
    button.disabled = true;
    try {
        const dom = new DOMParser().parseFromString(await sendMessage("refresher:searchPosts", title), "text/html");
        const galleries = Array.from(dom.querySelectorAll("ul.sch_result_list > li"), (item) => {
            const link = item.querySelector(".tit_txt");
            const params = URL.parse(link?.getAttribute("href") ?? "")?.searchParams;
            const self = params?.get("id") === pageGallery && params?.get("no") === pagePostNo;
            return link?.textContent?.trim() === title && !self ? (item.querySelector(".sub_txt")?.textContent?.trim() ?? "") : null;
        }).filter((gallery) => gallery !== null);

        if (galleries.length === 0) showToast("제목이 같은 글을 찾지 못했습니다.", "info", 5000, openResults);
        else showToast(`제목이 같은 글 ${galleries.length}개: ${[...new Set(galleries)].join(", ")}`, "warning", 10_000, openResults);
    } catch (e) {
        console.error("Title search failed:", e);
        showToast("통합검색을 불러오지 못했습니다.", "error");
    } finally {
        button.disabled = false;
    }
};

const addTitleSearch = (head: Element): void => {
    const title = textWithoutScripts(head.querySelector(".title_subject"));
    const counts = head.querySelector(".gall_writer .fr");
    if (!title || !counts) return;

    const button = Object.assign(document.createElement("button"), {type: "button", className: SEARCH_CLASS, textContent: "같은 제목 찾기"});
    button.addEventListener("click", () => void searchSameTitle(button, title));
    counts.prepend(button);
};

const removeViewTools = (): void => {
    for (const element of document.querySelectorAll(`.${ORIGIN_CLASS}, .${SEARCH_CLASS}`)) element.remove();
};

/** 글 보기 머리(.gallview_head)에 켠 도구를 다시 그립니다. */
const renderViewTools = (show: { imageOrigin: boolean; titleSearch: boolean }): void => {
    removeViewTools();
    const head = document.querySelector(".gallview_head");
    if (!head) return;
    // 개념글은 다른 갤러리의 글을 옮긴 것이라 이미지 출처는 언제나 다릅니다.
    if (show.imageOrigin && pageGallery !== "dcbest") showImageOrigin(head);
    if (show.titleSearch) addTitleSearch(head);
};


/** 체크박스와 작성자 칸이 같이 든 칸. 목록 행에 더해 댓글은 작성자 칸(.cmt_nickbox)입니다. */
const CHECKBOX_ROW = `${WRITER_ROW_SELECTOR}, .cmt_nickbox`;

const GIF_VIDEO = ".gallview_contents video";

/** GIF 조작을 건 영상의 원래 onmousedown(없으면 null). 설정, 모듈을 끌 때 되돌립니다. */
const gifOriginals = new WeakMap<HTMLVideoElement, string | null>();

const enableGifControl = (element: Element): void => {
    if (!(element instanceof HTMLVideoElement) || gifOriginals.has(element)) return;
    if (element.dataset.src?.includes("dcinside.com/dccon.php")) return;

    gifOriginals.set(element, element.getAttribute("onmousedown"));
    element.removeAttribute("onmousedown");
    element.setAttribute("controls", "");
};

const disableGifControl = (): void => {
    for (const video of document.querySelectorAll<HTMLVideoElement>(GIF_VIDEO)) {
        const original = gifOriginals.get(video);
        if (original === undefined) continue;

        gifOriginals.delete(video);
        video.removeAttribute("controls");
        if (original !== null) video.setAttribute("onmousedown", original);
    }
};

export default defineModule(meta, {
    setup(ctx) {
        ctx.onRevoke(() => {
            disableGifControl();
            removeViewTools();
        });

        // 핸들러를 붙인 요소. DOM 속성으로 표시하면 refresh가 체크박스 칸을 복제할 때 표시도 복제돼 새 행에 핸들러가 붙지 않습니다.
        const handled = new WeakSet<Element>();

        // ===== GIF 조작 =====
        ctx.addFilter(GIF_VIDEO, (element) => {
            if (ctx.settings.enableGifControl) enableGifControl(element);
        });

        // ===== 글 보기: 이미지 출처, 같은 제목 찾기 =====
        // 본문, 첨부 목록까지 읽은 뒤에 한 번 그립니다. 필터로 걸면 머리를 읽는 순간 불려 본문이 아직 없습니다.
        whenDomReady(() => renderViewTools(ctx.settings), ctx.signal);
        // 필터는 등록할 때와 요소가 새로 붙을 때만 돌므로, 이미 열린 글의 영상은 설정이 바뀔 때 여기서 바꾸고 되돌립니다.
        ctx.onSettingsChanged((keys) => {
            if (keys.has("imageOrigin") || keys.has("titleSearch")) renderViewTools(ctx.settings);
            if (!keys.has("enableGifControl")) return;
            if (ctx.settings.enableGifControl) {
                for (const video of document.querySelectorAll(GIF_VIDEO)) enableGifControl(video);
            } else {
                disableGifControl();
            }
        });

        // ===== 체크박스 편의 =====
        ctx.addFilter(
            ".article_chkbox",
            (element) => {
                if (!(element instanceof HTMLInputElement) || handled.has(element)) return;
                handled.add(element);

                element.addEventListener("click", (ev) => {
                    // 작성자는 누를 때 읽습니다. 처음 볼 때 읽으면 문서를 읽는 중이라 작성자 칸이 아직 없는 행이 있습니다.
                    const {uid, ip, nick} = element.closest<HTMLElement>(CHECKBOX_ROW)?.querySelector<HTMLElement>(":scope > .ub-writer")?.dataset ?? {};
                    if (ctx.settings.checkAllTargetUser && ev.shiftKey && (uid || ip || nick)) {
                        // 유동은 data-uid=""라 key와 값을 같은 기준으로 고릅니다. 값만 ??로 고르면 [data-ip=""]가 되어 회원 글이 전부 잡힙니다.
                        const [key, value] = uid ? ["uid", uid] : ip ? ["ip", ip] : ["nick", nick!];

                        for (const other of document.querySelectorAll<HTMLElement>(`.ub-writer[data-${key}="${CSS.escape(value)}"]`)) {
                            const otherParent = other.closest<HTMLElement>(CHECKBOX_ROW);
                            for (const box of otherParent?.querySelectorAll<HTMLInputElement>(".article_chkbox") ?? []) box.checked = element.checked;
                        }
                    }

                    if (ctx.settings.checkCommentViaCtrl && ev.ctrlKey) {
                        // 댓글은 li#comment_li_{no}, 대댓글은 그 다음 형제 li 안의 ul#reply_list_{no} > li#reply_li_{no} (comment.js).
                        const commentNo = element.closest<HTMLElement>("li")?.id.match(/^comment_li_(\d+)$/)?.[1];
                        if (!commentNo) return;

                        for (const box of document.getElementById(`reply_list_${commentNo}`)?.querySelectorAll<HTMLInputElement>(".article_chkbox") ?? []) {
                            box.checked = element.checked;
                        }
                    }
                }, {signal: ctx.signal});

                // 왼쪽 버튼을 누른 채 지나간 칸만 체크합니다. 그냥 지나가도 체크하면 Shift+클릭이 도로 풉니다.
                const checkOnDrag = (ev: MouseEvent): void => {
                    if (ctx.settings.checkViaShift && ev.shiftKey && ev.buttons === 1) element.checked = true;
                };
                element.addEventListener("mouseover", checkOnDrag, {signal: ctx.signal});
                element.addEventListener("mouseout", checkOnDrag, {signal: ctx.signal});
            }
        );

        // ===== Ctrl 클릭 삭제 =====
        // 삭제 요청을 보낸 글. 응답 전에 다시 눌러도 요청을 또 보내지 않습니다.
        const deleting = new Set<string>();

        ctx.addFilter(
            LIST_ROW_SELECTOR,
            (element) => {
                if (handled.has(element)) return;
                handled.add(element);

                element.addEventListener("click", (ev) => {
                    // 관리하지 않는 갤러리에선 Ctrl+클릭(새 탭 열기)을 그대로 둡니다. 권한 없는 삭제 요청을 보내지 않습니다.
                    if (!ctx.settings.deleteViaCtrl || !ev.ctrlKey || !isGalleryManager()) return;
                    // 체크박스 칸과 댓글 수(미리보기가 댓글만 엽니다)는 가로채지 않습니다. 제목 Ctrl+클릭은 v5처럼 삭제합니다.
                    if (ev.target instanceof Element && ev.target.closest("td:has(.article_chkbox), .reply_numbox")) return;

                    const postId = rowPostNo(element);
                    if (!postId) return;

                    // 요청 중에 다시 누른 것도 새 탭으로 열리지 않게 막은 뒤 거릅니다.
                    ev.preventDefault();
                    ev.stopPropagation();
                    if (deleting.has(postId)) return;
                    deleting.add(postId);

                    // #gallery_id 입력칸은 없는 페이지가 있어 주소의 id를 갤러리로 씁니다.
                    const gallery = pageGallery ?? "";
                    void notifyManage(
                        deletePost({gallery, id: postId, link: documentUrl.href}),
                        "게시글을 삭제했습니다.",
                        "게시글을 삭제하지 못했습니다. 잠시 후 다시 시도해 주세요."
                    ).then((deleted) => {
                        // 행을 남겨 두면 목록이 새로고침될 때까지(refresh가 꺼져 있으면 계속) 지운 글에 요청을 또 보낼 수 있습니다.
                        if (deleted) element.remove();
                    }).finally(() => deleting.delete(postId));
                }, {signal: ctx.signal});
            }
        );
    }
});
