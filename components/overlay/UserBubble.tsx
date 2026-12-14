import {cn} from "cn";
import {Ban, ExternalLink, NotebookPen, Search} from "lucide-preact";
import {type ComponentProps, createPortal} from "preact";
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from "preact/hooks";
import {DialogActions, DialogDescription, DialogHeader, DialogTitle, firstFocusable, ModalDialog} from "@/components/dialogs";
import {useGallogActivity} from "@/components/overlay/gallogActivity";
import {useReturnFocus} from "@/components/useReturnFocus";
import {blockingEntries} from "@/core/block";
import {banReasonsOf, databaseVersion, ipInfoOf, onDatabaseChange, subscribeDatabase} from "@/core/database";
import {urls} from "@/core/http/urls";
import {getModuleApi, runningModuleSettings} from "@/core/module/registry";
import {useRunningModuleSettings} from "@/core/module/useModuleSettings";
import {dcconPackages, getDcconPackage} from "@/core/preview/request";
import {TYPE_NAMES} from "@/core/storage/items";
import type {BlockEntry, BlockType, DetectMode} from "@/core/storage/types";
import {blockLabel, useBlocksStore} from "@/stores/blocks";
import {useUserMemo} from "@/stores/memos";
import {reportFailure} from "@/stores/notify";
import {copyText, selectedGallery, type SelectedUser, useUiStore} from "@/stores/ui";
import {SAVE_FAILED} from "@/utils/error";
import {useSyncExternalStore} from "@/utils/store";
import {overlay} from "./shadow";

const MENU_ITEM = "btn btn-ghost btn-sm w-full cursor-pointer justify-start font-normal [&_svg:not([class*='size-'])]:size-4";

const MenuItem = ({danger, className, ...props}: ComponentProps<"button"> & { danger?: boolean }) => (
    <button type="button"
            className={cn(MENU_ITEM, danger && "text-error hover:bg-error/10 hover:text-error", className)}
            {...props}/>
);

const Separator = () => <div className="divider m-0"/>;

// 디시콘 하나의 이름은 뜻이 없는 경우가 많아 패키지 정보를 씁니다 - 정보 창과 같은 캐시(dcconPackages)를 공유해 다시 받지 않습니다.
const DcconSummary = ({code, onOpen}: { code: string; onOpen: () => void }) => {
    const [dccon, setDccon] = useState(() => dcconPackages.get(code) ?? null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        if (dccon) return;
        const controller = new AbortController();
        void getDcconPackage(code, controller.signal).then((result) => {
            if (!controller.signal.aborted) setDccon(result);
        }, () => !controller.signal.aborted && setFailed(true));
        return () => controller.abort();
    }, [code]);

    return (
        <MenuItem title="디시콘 정보 보기" className="h-auto items-start gap-2 py-1.5 whitespace-normal" onClick={onOpen}>
            {dccon ? (
                <>
                    <img src={urls.dccon.image + dccon.info.main_img_path} alt="" className="size-10 flex-none rounded-sm object-contain"/>
                    <span className="flex min-w-0 flex-col items-start gap-0.5">
                        <strong>{dccon.info.title}</strong>
                        {dccon.info.description && <span className="line-clamp-2 text-left text-xs text-base-content/60">{dccon.info.description}</span>}
                    </span>
                </>
            ) : failed ? (
                <span>디시콘 정보</span>
            ) : (
                <>
                    <span className="size-10 flex-none skeleton"/>
                    <span className="flex flex-col gap-1">
                        <span className="h-4 w-24 skeleton"/>
                        <span className="h-3 w-40 skeleton"/>
                    </span>
                </>
            )}
        </MenuItem>
    );
};

const CopyRow = ({label, value, onCopy, onSearch, color, valueClassName}: {
    label: string;
    value: string;
    onCopy: (value: string) => void;
    onSearch?: () => void;
    color?: string;
    valueClassName?: string;
}) => (
    <div className="flex items-center">
        <MenuItem className="h-auto min-h-8 min-w-0 flex-1 py-1.5 whitespace-normal" title="클릭하면 복사됩니다." onClick={() => onCopy(value)}>
            <span className="w-18 shrink-0 text-left text-base-content/60">{label}</span>{" "}
            <strong className={cn("min-w-0 text-left break-keep wrap-anywhere", valueClassName)} style={{color}}>{value}</strong>
        </MenuItem>
        {onSearch && (
            <button type="button" className="btn btn-ghost btn-square btn-sm shrink-0 cursor-pointer text-base-content/60"
                    title={`${label}(으)로 글 검색`}
                    onClick={onSearch}>
                <Search className="size-4"/>
            </button>
        )}
    </div>
);

const identityValue = ({uid, ip}: { uid?: string; ip?: string }): string | undefined => (uid && ip ? `${uid} (${ip})` : uid || ip);

/** 차단 규칙 하나를 해제합니다. 토스트의 되돌리기 버튼으로 다시 걸 수 있습니다. */
const unblock = async (type: BlockType, {id, ...fields}: BlockEntry): Promise<void> => {
    const {showToast} = useUiStore.getState();
    const saveFailed = (): void => showToast(SAVE_FAILED, "error");
    try {
        await useBlocksStore.getState().removeEntry(type, id);
    } catch {
        saveFailed();
        return;
    }
    // 정규식은 한 규칙이 여러 대상을 막습니다.
    const others = fields.isRegex ? " 같은 규칙에 걸린 다른 대상도 풀렸습니다." : "";
    showToast(`차단을 해제했습니다.${others}`, "info", 5000, {
        label: "되돌리기",
        run: () => void useBlocksStore.getState().addEntry(type, fields).catch(saveFailed)
    });
};

type BlockRule = { type: BlockType; entry: BlockEntry };

// 허용 목록은 이 대상이 어느 항목에도 맞지 않아 막힌 것이라 항목을 지워도 안 풀려 해제를 두지 않습니다.
const BlockRules = ({rules, defaults}: { rules: BlockRule[]; defaults: Record<BlockType, DetectMode> }) => {
    const isAllowList = ({type, entry}: BlockRule): boolean => (entry.mode ?? defaults[type]).startsWith("NOT_");
    const hits = rules.filter((rule) => !isAllowList(rule));
    const allowLists = Map.groupBy(rules.filter(isAllowList), ({type}) => type);
    return (
        <>
            <Separator/>
            <p className="text-xs text-base-content/60">걸린 차단 규칙</p>
            <div className="flex flex-col gap-1">
                {hits.map(({type, entry}) => {
                    const name = blockLabel(entry);
                    return (
                        <div key={entry.id} className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs" title={entry.isRegex ? "정규식 - 풀면 이 규칙에 걸린 다른 대상도 함께 풀립니다." : undefined}>
                                <span className="text-base-content/60">{TYPE_NAMES[type]}</span> {name}
                                {entry.isRegex && <span className="text-base-content/60"> (정규식)</span>}
                                {entry.gallery && <span className="text-base-content/60"> (이 갤러리만)</span>}
                            </span>
                            <button type="button" className="btn btn-ghost btn-xs shrink-0 cursor-pointer text-error"
                                    onClick={() => void unblock(type, entry)}>해제</button>
                        </div>
                    );
                })}
                {Array.from(allowLists, ([type, entries]) => (
                    <span key={type} className="text-xs">
                        <span className="text-base-content/60">{TYPE_NAMES[type]}</span> 허용 목록({entries.length}개)에 없음
                    </span>
                ))}
            </div>
        </>
    );
};

export const DcconPackageDialog = ({target, onClose}: { target: SelectedUser; onClose: () => void }) => {
    const choose = (dcconPackage: "bundle" | "each"): void => {
        onClose();
        void handleBlockRequest({target: "dccon", dcconPackage}, target);
    };

    return (
        <ModalDialog onClose={onClose} className="sm:max-w-100">
            <DialogHeader>
                <DialogTitle>디시콘 패키지를 어떻게 차단할까요?</DialogTitle>
                <DialogDescription>
                    묶어서 차단하면 차단 목록에 한 항목으로 들어갑니다. 하나씩 차단하면 디시콘마다 항목이 생겨 따로 풀 수 있습니다.
                </DialogDescription>
            </DialogHeader>
            <DialogActions>
                <button type="button" className="btn" onClick={() => choose("each")}>하나씩 차단</button>
                <button type="button" className="btn btn-primary" onClick={() => choose("bundle")}>묶어서 차단</button>
            </DialogActions>
        </ModalDialog>
    );
};

/** 버블이 여는 창. 창은 버블 밖(ContentRoot)에 그려 버블이 닫혀도 남습니다. */
interface BubbleActions {
    onBlockPackage: (target: SelectedUser) => void;
    onDcconInfo: (code: string) => void;
}

interface BubbleProps extends BubbleActions {
    bubble: { x: number; y: number };
    selected: SelectedUser;
}

/** 버블이 보여 줄 데이터 - 스토어 구독과 파생값을 모읍니다. */
const useBubbleData = (selected: SelectedUser) => {
    const activityState = useGallogActivity(selected.dccon ? undefined : selected.uid);
    const gallery = selectedGallery(selected.gallery);
    const memo = useUserMemo(selected, gallery);
    // 구독한 목록으로 찾아야 해제했을 때 바로 다시 계산됩니다.
    const entries = useBlocksStore((s) => s.entries);
    const defaults = useBlocksStore((s) => s.defaults);
    // 창이 다시 그려져도(스크롤 위치 보정 등) 차단 규칙은 같은 대상이면 다시 만들지 않습니다.
    const rules = useMemo(
        () => blockingEntries({entries, defaults}, selected.dccon ? {DCCON: selected.dccon} : {NICK: selected.nick, ID: selected.uid, IP: selected.ip}, gallery ?? undefined),
        [selected.dccon, selected.nick, selected.uid, selected.ip, gallery, entries, defaults]
    );
    // DB를 읽을 때마다 오르는 번호를 구독해 다시 그립니다 (0이면 아직 읽지 않아 IP, 밴을 찾지 않습니다).
    const dbVersion = useSyncExternalStore(selected.dccon ? onDatabaseChange : subscribeDatabase, databaseVersion);
    const ipInfo = dbVersion > 0 && selected.ip ? ipInfoOf(selected.ip) : undefined;
    // 배지와 같은 색. 유저 정보 모듈이 꺼져 있거나 색을 비웠으면 미리보기(features/preview/ui/UserCard.tsx)처럼 파랑입니다.
    const userinfo = useRunningModuleSettings("userinfo");
    const ipColor = ipInfo ? userinfo?.[`${ipInfo.category}Color`] : undefined;
    const bans = dbVersion > 0 && selected.uid ? banReasonsOf(selected.uid) : undefined;
    return {gallery, defaults, rules, memo, ipInfo, ipColor, bans, activity: activityState};
};

const Bubble = ({bubble, selected, onBlockPackage, onDcconInfo}: BubbleProps) => {
    const popup = useRef<HTMLDivElement>(null);
    const focus = useReturnFocus(popup);
    const {gallery, defaults, rules, memo, ipInfo, ipColor, bans, activity} = useBubbleData(selected);

    // 창을 우클릭한 자리 아래에 놓고, 화면을 넘으면 안으로 접습니다. 그리기 전에 계산해 첫 프레임부터 제자리에 둡니다.
    useLayoutEffect(() => {
        const el = popup.current;
        if (!el) return;
        const left = Math.min(Math.max(8, bubble.x), window.innerWidth - el.offsetWidth - 8);
        const below = bubble.y + 4;
        const top = below + el.offsetHeight > window.innerHeight - 8 ? Math.max(8, bubble.y - 4 - el.offsetHeight) : below;
        el.style.left = `${left}px`;
        el.style.top = `${top}px`;
    });

    useLayoutEffect(() => {
        if (focus.keyboard) firstFocusable(popup.current!)?.focus();
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const options = {capture: true, signal: controller.signal};
        // 창은 화면 좌표에 붙어 있어 스크롤을 따라가지 못하므로 스크롤하면 닫습니다 - 미리보기 스크롤은 shadow 밖으로 이벤트가 안 나가 루트에서도 잡습니다.
        const onScroll = (): void => useUiStore.getState().closeBubble();
        window.addEventListener("scroll", onScroll, options);
        overlay.portal?.getRootNode().addEventListener("scroll", onScroll, options);
        // 닫는 도중 남은 클릭, Esc은 지금 버블이 아니면 무시합니다 (다시 연 버블을 그 클릭으로 닫지 않게).
        const stillCurrent = (): boolean => useUiStore.getState().bubble === bubble;
        const onKeyDown = (ev: KeyboardEvent): void => {
            if (ev.key !== "Escape") return;
            const tree = overlay.portal?.getRootNode();
            const dialog = tree instanceof ShadowRoot ? tree.querySelector("dialog[open]") : null;
            // 모달 창이 열려 있으면 그 창이 Esc를 받습니다(native dialog의 cancel). 버블이 그 창 안에 있을 때는 버블이 먼저 닫힙니다.
            if (dialog && !dialog.contains(popup.current!)) return;
            if (!stillCurrent()) return;
            // keydown의 기본 동작(모달 창의 cancel)까지 막습니다.
            ev.preventDefault();
            ev.stopPropagation();
            useUiStore.getState().closeBubble();
        };
        window.addEventListener("keydown", onKeyDown, options);
        // 창 밖을 누르면 닫습니다. 다른 대상을 우클릭하면 버블이 이미 바뀌어 있어 그냥 둡니다.
        const onPointerDown = (ev: PointerEvent): void => {
            // 창 밖 리스너(window)에는 shadow root 안을 눌러도 대상이 호스트(refresher-root)로 바뀌어 오므로 composedPath로 안팎을 가립니다.
            if (ev.composedPath().includes(popup.current!)) return;
            if (!stillCurrent()) return;
            useUiStore.getState().closeBubble();
        };
        window.addEventListener("pointerdown", onPointerDown, options);
        return () => controller.abort();
    }, [bubble]);

    const close = (): void => useUiStore.getState().closeBubble();
    const copy = (value: string): void => {
        close();
        void copyText(value, "복사했습니다.", "복사하지 못했습니다.");
    };
    // 이벤트로 보내면 차단 모듈이 꺼져 있을 때 받는 쪽이 없어 조용히 무시되므로 직접 부릅니다.
    const requestBlock = (options: BlockRequestOptions): void => {
        void handleBlockRequest(options, selected);
        close();
    };

    const identity = identityValue(selected);
    // 머리 표시에는 식별 하나만 괄호에 넣습니다 - 아이디와 IP가 다 있으면 괄호가 겹칩니다.
    const idOrIp = selected.uid || selected.ip;
    // 검색 모듈이 이 페이지에서 돌 때만 (아이디, IP 거르기를 그 모듈이 합니다).
    const searchApi = getModuleApi("search");
    const searchBy = (by: "nick" | "identity"): (() => void) | undefined => searchApi && (() => {
        close();
        searchApi.searchUserPosts(selected, by);
    });
    // 예전처럼 반고닉은 아이디로, 유동은 IP로 찾습니다. 식별값이 없을 때만 닉네임으로 찾습니다.
    const searchPosts = searchBy(selected.uid || selected.ip ? "identity" : "nick");

    const content = (
        // fixed 창을 섀도 루트에 그립니다(열린 모달 창이 있으면 그 안) - transform이나 clip을 쓰는 문서 흐름과 상관없이 화면에 붙습니다.
        <div ref={popup} data-slot="popover-content"
             style={{left: `${bubble.x}px`, top: `${bubble.y + 4}px`}}
             className="fixed isolate z-50 flex min-w-50 max-w-80 flex-col gap-2 rounded-md bg-base-100 p-2 text-sm text-base-content shadow-md ring-1 ring-base-content/10 outline-none duration-100 animate-in fade-in-0 zoom-in-95">
            {/* 창이 닫힐 때 사라진 버블 대신 연 요소로 돌아오게 먼저 포커스를 옮겨 둡니다. */}
            {selected.dccon ? (
                <>
                    {/* 다른 디시콘을 우클릭해도 새로 받게 코드로 다시 만듭니다. */}
                    <DcconSummary key={selected.dccon} code={selected.dccon} onOpen={() => {
                        focus.returnFocus();
                        close();
                        onDcconInfo(selected.dccon!);
                    }}/>
                    <Separator/>
                    <div className="flex flex-col">
                        <MenuItem danger onClick={() => requestBlock({target: "dccon"})}><Ban/> 이 디시콘 차단</MenuItem>
                        <MenuItem danger title="이 디시콘이 든 패키지를 모두 가립니다."
                                  onClick={() => {
                                      focus.returnFocus();
                                      close();
                                      onBlockPackage(selected);
                                  }}>
                            <Ban/> 전체 차단
                        </MenuItem>
                    </div>
                </>
            ) : (
                <>
                    <div className="flex flex-col">
                    {/* 디시 유저 창(user_data_list)처럼 이름(아이디/IP)을 머리에 놓습니다. */}
                    {(selected.nick || identity) && (
                        <div className="flex flex-col gap-1 px-3 pt-1 pb-0.5">
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-baseline gap-1.5">
                                    {selected.nick ? (
                                        <>
                                            <button type="button" className="flex min-w-0 cursor-pointer items-baseline gap-1.5 text-left" title="클릭하면 닉네임이 복사됩니다."
                                                    onClick={() => copy(selected.nick!)}>
                                                <strong className="truncate">{selected.nick}</strong>
                                                {selected.icon && <img src={selected.icon} alt="" height={12} className="self-center"/>}
                                            </button>
                                            {idOrIp && (
                                                <button type="button" className="min-w-0 cursor-pointer truncate text-left text-xs text-base-content/60"
                                                        title="클릭하면 아이디/IP가 복사됩니다." onClick={() => copy(idOrIp)}>
                                                    ({idOrIp})
                                                </button>
                                            )}
                                        </>
                                    ) : (
                                        <button type="button" className="min-w-0 cursor-pointer text-left" title="클릭하면 복사됩니다."
                                                onClick={() => copy(identity!)}>
                                            <strong className="truncate">{identity}</strong>
                                        </button>
                                    )}
                                </div>
                                {selected.uid && (
                                    <a className="shrink-0 rounded text-base-content/50 hover:text-base-content"
                                       href={`https://gallog.dcinside.com/${selected.uid}`} target="_blank" rel="noreferrer" onClick={close}
                                       title="갤로그">
                                        <ExternalLink className="size-3.5"/>
                                    </a>
                                )}
                            </div>
                            {activity !== undefined && (
                                <p className="flex gap-3 text-xs text-base-content/60">
                                    {activity === "loading" ? (
                                        <span className="skeleton h-3 w-20"/>
                                    ) : activity === "error" ? (
                                        "글/댓글 수를 불러오지 못함"
                                    ) : (
                                        <>
                                            <span>게시물 <strong className="font-semibold">{activity.article.toLocaleString()}</strong></span>
                                            <span>댓글 <strong className="font-semibold">{activity.comment.toLocaleString()}</strong></span>
                                        </>
                                    )}
                                </p>
                            )}
                        </div>
                    )}
                    {ipInfo && <CopyRow label="IP 정보" value={ipInfo.label} onCopy={copy} color={ipColor} valueClassName={cn(!ipColor && "text-blue-600 dark:text-blue-400")}/>}
                    {bans && <CopyRow label="갱차 갤러리" value={bans} onCopy={copy}/>}
                    {memo && <CopyRow label="메모" value={memo.text} onCopy={copy} color={memo.color || undefined}/>}
                </div>
                    <Separator/>
                    <div className="flex flex-col">
                        <MenuItem danger onClick={() => requestBlock({target: "user"})}><Ban/> 유저 차단</MenuItem>
                        {gallery && (
                            <MenuItem danger title={`${gallery} 갤러리에서만 가립니다.`} onClick={() => requestBlock({target: "user", gallery})}>
                                <Ban/> 이 갤러리에서만 차단
                            </MenuItem>
                        )}
                    </div>
                    <Separator/>
                    <div className="flex flex-col">
                        <MenuItem onClick={() => {
                            focus.returnFocus();
                            useUiStore.getState().openMemo(selected);
                        }}>
                            <NotebookPen/> 메모
                        </MenuItem>
                        {searchPosts && (
                            <MenuItem onClick={searchPosts}>
                                <Search/> 작성글 검색
                            </MenuItem>
                        )}
                    </div>
                </>
            )}
            {rules.length > 0 && <BlockRules rules={rules} defaults={defaults}/>}
        </div>
    );
    // 모달 창(native dialog, top layer)이 열려 있으면 그 안에 그립니다 - 밖에 그리면 아무리 z-index를 올려도 창 뒤로 숨습니다.
    // dialog.modal은 fixed 풀스크린이라 그 안의 fixed 좌표도 그대로 화면에 붙습니다. 정보 창은 app 트리의 기능 오버레이 호스트가 그리므로 shadow 루트 전체에서 찾습니다.
    const shadowRoot = overlay.portal?.getRootNode();
    const host = (shadowRoot instanceof ShadowRoot ? shadowRoot.querySelector("dialog[open]") : null) ?? overlay.portal;
    return host ? createPortal(content, host) : content;
};

export const BubbleHost = (actions: BubbleActions) => {
    const bubble = useUiStore((s) => s.bubble);
    const selected = useUiStore((s) => s.selected);
    if (!bubble || !selected) return null;
    // 작성자가 바뀌면 다시 마운트해 useReturnFocus가 연 요소를 새로 잡습니다 (닫을 때 첫 작성자에게 포커스를 돌려주지 않게).
    const key = [selected.nick, selected.uid, selected.ip, selected.dccon, selected.gallery].join("|");
    return <Bubble key={key} bubble={bubble} selected={selected} {...actions}/>;
};


// 유저 버블의 "차단" 처리. 차단 모듈이 꺼져 있어도 차단 목록(stores/blocks.ts)에는 넣으므로 모듈이 아닌 stores에 둡니다.

/** 패키지 전체 차단 방식. bundle: 정규식 한 항목으로 묶음, each: 디시콘마다 한 항목 (따로 풀 수 있음). */
type DcconPackageMode = "bundle" | "each";

// 묶음 차단 정규식. 디시콘 경로는 공통 접두사(패키지 번호)가 길어 DcconRain의 PACKS처럼 접두사를 한 번만 씁니다.
const esc = (path: string) => (/^[0-9a-f]+$/.test(path) ? path : RegExp.escape(path));
const bundledPattern = (paths: string[]): string => {
    const unique = [...new Set(paths)];
    // 빈 목록(패키지에 detail이 없을 때)은 비지 않는 정규식이 됩니다. 단일 항목도 아래 다중 분기와 같은 비포획 묶음으로 감쌉니다.
    if (unique.length < 2) return `^(?:${esc(unique[0] ?? "")})$`;
    let end = unique[0]!.length;
    for (const path of unique) {
        let i = 0;
        while (i < end && i < path.length && path[i] === unique[0]![i]) i++;
        end = i;
    }
    return `^(?:${esc(unique[0]!.slice(0, end))}(?:${unique.map((path) => esc(path.slice(end))).join("|")}))$`;
};

/**
 * 버블의 차단은 그 값을 막습니다. 유형의 기본 모드가 NOT_*(허용 목록)면 모드 없이 넣은 항목이 허용 목록에 들어가므로 일치로 넣습니다.
 * 포함(CONTAIN) 기본값은 사용자가 고른 것이라 그대로 따릅니다.
 */
// core/block.ts에 "가림 방식" 뜻의 blockMode가 있어 이름을 다르게 합니다.
const defaultDetectMode = (type: BlockType) => (useBlocksStore.getState().defaults[type].startsWith("NOT_") ? "SAME" : undefined);

/** 유저 차단. uid > ip > nick 순으로 있는 값 하나를 씁니다. */
const blockUser = async (selected: SelectedUser, gallery?: string): Promise<void> => {
    // 유동은 작성자 칸에 data-uid=""가 붙어 오므로 ??로는 ip로 넘어가지 않습니다.
    const value = selected.uid || selected.ip || selected.nick;
    if (!value) return;

    const type: BlockType = selected.uid ? "ID" : selected.ip ? "IP" : "NICK";
    await useBlocksStore.getState().addEntry(type, {content: value, isRegex: false, extra: selected.nick || value, mode: defaultDetectMode(type), gallery});

    // 유저 정보 모듈만 켜져 있어도 버블이 열립니다. 목록에는 넣었지만 가리지는 않는다는 것을 알립니다.
    const off = runningModuleSettings("block") === undefined ? " 콘텐츠 차단 모듈이 꺼져 있어 지금은 가리지 않습니다." : "";
    const scope = gallery ? ", 이 갤러리만" : "";
    useUiStore.getState().showToast(`차단 목록에 추가했습니다. (${TYPE_NAMES[type]}: ${value}${scope})${off}`);
};

const blockDccon = async (selected: SelectedUser, dcconPackage?: DcconPackageMode): Promise<void> => {
    const code = selected.dccon;
    if (!code) return;

    const response = await getDcconPackage(code);

    const extra = `${response.info.title} [${response.info.package_idx}]`;
    const mode = defaultDetectMode("DCCON");
    // 디시콘이 하나도 없는 패키지는 묶음 규칙이 아무것도 못 잡으니 그 디시콘 하나만 막습니다.
    const packageMode = response.detail.length > 0 ? dcconPackage : undefined;

    if (!packageMode) {
        await useBlocksStore.getState().addEntry("DCCON", {content: code, isRegex: false, extra, mode});
    } else if (packageMode === "bundle") {
        await useBlocksStore.getState().addEntry("DCCON", {content: bundledPattern(response.detail.map((detail) => detail.path)), isRegex: true, extra: `[묶음] ${extra}`, mode});
    } else {
        // 묶지 않고 하나씩 넣되 addEntries로 한 번에 씁니다. 따로 넣으면 저장소 쓰기와 모든 탭의 watch가 디시콘 수만큼 돕니다.
        await useBlocksStore.getState().addEntries("DCCON", response.detail.map(({path}) => ({content: path, isRegex: false, extra, mode})));
    }

    useUiStore.getState().showToast(`디시콘을 차단했습니다. (${extra})`);
};

type BlockRequestOptions = {
    target: "user" | "dccon";
    /** 디시콘이 든 패키지 전체를 차단합니다. 없으면 그 디시콘 하나만. */
    dcconPackage?: DcconPackageMode;
    /** 유저 차단을 이 갤러리 id에서만 겁니다. 없으면 모든 갤러리. */
    gallery?: string;
};

const handleBlockRequest = async (options: BlockRequestOptions, selected: SelectedUser): Promise<void> => {
    try {
        if (options.target === "dccon") await blockDccon(selected, options.dcconPackage);
        else await blockUser(selected, options.gallery);
    } catch (e) {
        reportFailure(e, "Block request failed:", options.target === "dccon" ? "디시콘을 차단하지 못했습니다." : "차단 목록에 저장하지 못했습니다.");
    }
};


