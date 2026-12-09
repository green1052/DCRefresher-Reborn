import {Archive, ArrowUp, CircleAlert, Clock, ExternalLink, Eye, MessageSquare, RotateCw} from "lucide-preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import {Fragment, type RefObject} from "preact";

import {TooltipButton, WithTooltip} from "@/components/WithTooltip";
import {focusedElement} from "@/components/useReturnFocus";
import {BLOCKED_TEXT} from "@/core/block";
import {useContentModuleSettings, useRunningModuleSettings} from "@/core/module/useModuleSettings";
import {postKey as keyOfPost} from "@/core/preview/cache";
import {useUiStore} from "@/stores/ui";
import {hasModifier, isTyping, smoothScroll} from "@/utils/dom";
import {cn} from "cn";

import {adjacentPreData} from "../rows";
import {TimeStamp, useTick} from "./TimeStamp";
import {UserCard} from "./UserCard";
import {CommentList, CommentOrder, CommentSummary, threadParents} from "./CommentList";
import {clickContents, markMedia, markPressable, pressContents} from "./contentsClick";
import {AdminPanel} from "./Popups";
import {type ErrorState, parseDate, postTitle, usePreviewStore} from "./previewStore";
import {PreviewDialogRoot} from "./PreviewDialogRoot";
import {usePreviewMedia} from "./usePreviewMedia";
import {useWheelGesture} from "./useWheelGesture";
import {Votes} from "./Votes";
import {WriteComment} from "./WriteComment";

/** 목록에서 앞(-1)/뒤(1) 글로 넘어갑니다 - 방향을 넘겨 다음 글을 미리 받게 합니다. */
const goToAdjacent = (dir: number): void => {
    const st = usePreviewStore.getState();
    const next = st.preData && adjacentPreData(st.preData, dir);
    if (next) st.requestOpen(next, false, dir);
};

/** 그 방향에 넘어갈 글이 있는지. 목록 처음, 끝 글에서는 스크롤 끝 넘기기를 안내하지 않습니다. */
const hasAdjacent = (dir: number): boolean => {
    const {preData} = usePreviewStore.getState();
    return preData !== null && adjacentPreData(preData, dir) !== null;
};

/** run이 끝날 때까지 로딩으로 돌며, 그동안은 다시 누를 수 없습니다. */
const RefreshButton = ({label, run}: { label: string; run: () => Promise<void> }) => {
    const [busy, setBusy] = useState(false);

    return (
        <TooltipButton tip={label} size="icon-xs" variant="ghost" disabled={busy} onClick={() => {
            setBusy(true);
            void run().finally(() => setBusy(false));
        }}>
            {busy ? <span className="loading loading-spinner"/> : <RotateCw/>}
        </TooltipButton>
    );
};

const Separator = () => <div className="divider m-0"/>;

/* ui/alert의 모양을 그대로 옮긴 것(ErrorBlock과 같음). */
const ALERT = "alert w-full";

/** 스크롤 끝에서 한 번 더 굴리면 넘어간다는 안내 - 누르거나 굴리는 것은 막지 않습니다.
 *  pointer-events는 인라인으로 끕니다: 이 칸은 #portal의 직계 자식이라 overlay.css의 `#portal > *`(레이어 밖)가 pointer-events-none 유틸리티(@layer 안)를 이겨, 안내가 아래 클릭을 삼킵니다. */
const SkipHint = ({dir}: { dir: number }) => (
    <div style={{pointerEvents: "none"}}
         className={cn("fixed inset-x-0 flex h-[40%] items-center justify-center text-white motion-reduce:animate-none",
                       dir < 0
                           ? "top-0 animate-skip-hint-top bg-linear-to-b from-[rgb(12_23_53/0.7)] via-[rgb(32_42_72/0.3)] to-transparent"
                           : "bottom-0 animate-skip-hint-bottom bg-linear-to-t from-[rgb(12_23_53/0.7)] via-[rgb(32_42_72/0.3)] to-transparent")}>
        <p className={cn("relative text-2xl font-bold tracking-[-1.66px]", dir < 0 ? "-top-[20%]" : "top-[20%]")}>
            한 번 더 스크롤하면 {dir < 0 ? "다음" : "이전"} 게시글로 넘어갑니다.
        </p>
    </div>
);

const Remaining = ({expire}: { expire: Date }) => {
    // 1시간 미만이면 초까지 보여 주므로 1초마다 다시 그립니다.
    useTick(1000);

    const diff = expire.getTime() - Date.now();
    const h = Math.floor(diff / 3_600_000);
    const m = Math.floor((diff % 3_600_000) / 60000);
    const s = Math.floor((diff % 60000) / 1000);

    return (
        <WithTooltip tip="자동 삭제까지 남은 시간" trigger={<span className="badge bg-amber-500/15 text-amber-700 dark:text-amber-400"/>}>
            <Clock/>
            {diff <= 0 ? "만료됨" : h > 0 ? `${h}시간 ${m}분` : `${m}분 ${s}초`}
        </WithTooltip>
    );
};

/** 자동 삭제까지 남은 시간. 만료 시각이 있는 글에서만 Remaining을 그립니다. 대부분의 글엔 없으니 1초 타이머를 돌리지 않습니다. */
const CountDown = () => {
    const expire = usePreviewStore((s) => s.post?.expire);
    const date = expire ? parseDate(expire) : undefined;
    return date && !Number.isNaN(date.getTime()) ? <Remaining expire={date}/> : null;
};

/** 글을 받지 못했을 때 본문 자리에 두는 안내. */
const ErrorBlock = ({error}: { error: ErrorState }) => {
    const preData = usePreviewStore((s) => s.preData);
    const {detail, status, adult, secret} = error;
    // 성인 인증, 비밀글 비밀번호는 원문 페이지에서만 됩니다. 원문에서 푼 뒤 다시 시도하면 미리보기로 볼 수 있습니다.
    const original = adult || secret;
    // 삭제된 글은 다시 받아도 같습니다.
    const deleted = status === 404;
    const limited = status === 403 || status === 429;

    let text: string;
    // 원문 열기 버튼. 원문에서만 풀 수 있는 글과, 원문에서 확인하라고 안내하는 읽지 못한 글(로그인이 필요한 글, 옮긴 글 등)에 둡니다.
    let showOriginal = original;
    if (adult) text = "성인 인증이 필요한 글입니다. 원문에서 확인해 주세요.";
    else if (secret) text = "비밀글입니다. 원문에서 비밀번호를 입력해 주세요.";
    else if (deleted) text = "게시글이 삭제되었거나 존재하지 않습니다.";
    else if (limited) text = "요청이 많아 디시인사이드가 잠시 접속을 막았습니다. 잠시 기다린 뒤 다시 시도해 주세요.";
    else if (status && status >= 500) text = "디시인사이드 서버가 불안정합니다. 잠시 후 다시 시도해 주세요.";
    else if (/fetch|network|timed out|시간 초과/i.test(detail)) text = "디시인사이드에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.";
    else {
        text = "게시글을 읽지 못했습니다. 다시 시도하거나 원문에서 확인해 주세요.";
        showOriginal = true;
    }

    return (
        <div className={cn(
            "alert my-4 w-full",
            original ? "alert-warning alert-soft" : "alert-error alert-soft"
        )}>
            <CircleAlert/>
            <div data-slot="alert-description">
                {text}
                <div className="mt-2 flex gap-2">
                    {showOriginal && (
                        <a className="btn btn-sm" href={preData?.link ?? location.href} target="_blank" rel="noreferrer">
                            <ExternalLink className="size-4"/>
                            원문 열기
                        </a>
                    )}
                    {!deleted && (
                        <button
                            type="button"
                            className={cn("btn btn-sm", original ? "" : "btn-error btn-soft")}
                            // 같은 글을 다시 열면 컨트롤러가 제자리에서 다시 받습니다.
                            onClick={() => preData && usePreviewStore.getState().requestOpen(preData, usePreviewStore.getState().commentsOnly)}
                        >
                            다시 시도
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
};

/** 창이 떠 있는 동안 페이지 스크롤을 잠급니다. 뒤 페이지의 inert 잠금은 PreviewDialogRoot가 합니다 - 페이드아웃까지 덮습니다.
 *  키보드로 열었을 때만 연 요소를 돌려줍니다 - 마우스로 연 창까지 돌리면 새로고침 모듈이 갱신을 멈춥니다.
 *  연 요소는 inert가 풀린 뒤여야 포커스를 받으므로 PreviewDialogRoot(restoreFocus)가 돌려줍니다. */
const useScrollLock = (active: boolean): RefObject<HTMLElement | null> => {
    const opener = useRef<HTMLElement | null>(null);
    useEffect(() => {
        if (!active) return;

        const focused = focusedElement();
        opener.current = focused?.matches(":focus-visible") ? focused : null;
        const html = document.documentElement;
        const previous = {overflow: html.style.overflow, gutter: html.style.scrollbarGutter};
        // 스크롤바 칸까지 회수해 미리보기가 창 끝까지 차지하게 합니다. 칸을 남기면 fixed 배경이 그 영역에 닿지 못해
        // 페이지 배경색이 하얀 띠로 비치고 스크롤바도 한 칸 안쪽에 뜹니다. 칸이 사라지며 뒤 페이지가 칸 폭만큼
        // 옆으로 밀리지만 어두운 배경 아래라 보이지 않습니다.
        html.style.overflow = "hidden";
        html.style.scrollbarGutter = "auto";

        return () => {
            html.style.overflow = previous.overflow;
            html.style.scrollbarGutter = previous.gutter;
        };
    }, [active]);
    return opener;
};

/** 본문 칸 - 글마다 새로 마운트되므로 HTML이 바뀔 때만 다시 보면 됩니다. */
const PostContents = () => {
    const post = usePreviewStore((s) => s.post);
    const imageBlocked = usePreviewStore((s) => s.imageBlocked);
    const gallery = usePreviewStore((s) => s.preData?.gallery);
    const {imageViewer} = useContentModuleSettings("preview");
    const revealed = useUiStore((s) => s.blockRevealed);
    const contentsBox = useRef<HTMLDivElement>(null);
    // 숨김 차단된 본문은 안내 문구로 바꾸고, '가린 내용 보기' 동안만 원문을 흐리게 보입니다 (features/preview/overlay.css의 data-blocked).
    const hideText = post?.textBlocked === "hide" && !revealed;
    const html = hideText ? BLOCKED_TEXT : post?.contents ?? "";

    // 본문이 새로 들어오면 다시 봅니다. hideText가 풀려도 동영상, 이미지가 새로 들어옵니다.
    usePreviewMedia(contentsBox, html, gallery);
    // 이미지 크게 보기와 디시콘 정보 창을 키보드로도 엽니다 (pressContents).
    useEffect(() => {
        if (contentsBox.current) markPressable(contentsBox.current, imageViewer);
    }, [html, imageViewer]);

    return (
        // 차단 표시는 감싼 상자에 답니다. 본문 상자는 다크 모드에서 반전 필터를 쓰므로 흐림 필터와 한 요소에 두면 하나가 덮입니다 (Comment.tsx와 같음).
        <div className="grow" data-blocked={hideText ? undefined : post?.textBlocked}>
            <div
                ref={contentsBox}
                className={cn("refresher-html refresher-preview-contents", imageBlocked && "refresher-preview-block-media")}
                onClick={(ev) => clickContents(ev, imageViewer)}
                onKeyDown={pressContents}
                // 이미지가 깨지면 그 이미지의 크게 보기 버튼 표시만 다시 맞춥니다. 이미지의 error는 버블링되지 않아 캡처로 받습니다.
                onErrorCapture={(ev) => ev.target instanceof HTMLImageElement && markMedia(ev.target, imageViewer)}
                dangerouslySetInnerHTML={{__html: html}}
            />
        </div>
    );
};

export const Frame = () => {
    const visible = usePreviewStore((s) => s.visible);
    const fading = usePreviewStore((s) => s.fading);
    const adminVisible = usePreviewStore((s) => s.adminVisible);
    const post = usePreviewStore((s) => s.post);
    const error = usePreviewStore((s) => s.error);
    const archived = usePreviewStore((s) => s.archived);
    const comments = usePreviewStore((s) => s.comments);
    const commentsFailed = usePreviewStore((s) => s.commentsFailed);
    const allowReply = usePreviewStore((s) => s.allowReply);
    const commentsOnly = usePreviewStore((s) => s.commentsOnly);
    const {previewWidth: frameWidth, toggleBackgroundBlur: backgroundBlur, scrollToSkip} = useContentModuleSettings("preview");
    const block = useRunningModuleSettings("block");
    const revealed = useUiStore((s) => s.blockRevealed);
    const postKey = usePreviewStore((s) => (s.preData ? keyOfPost(s.preData) : ""));
    const listTitle = usePreviewStore((s) => s.preData?.title);
    // 스레드 수는 댓글이 바뀔 때만 잽니다(굴림 안내 같은 다시 그림마다 세지 않게).
    const multipleThreads = useMemo(() => comments !== undefined && threadParents(comments).length > 1, [comments]);
    const scroller = useRef<HTMLDivElement>(null);
    const commentsSection = useRef<HTMLDivElement>(null);
    const opener = useScrollLock(visible);

    // 열거나 글을 바꾸면 스크롤 칸에 포커스를 줘 방향키, 스페이스로 바로 스크롤되게 합니다.
    useEffect(() => {
        if (visible) scroller.current?.focus({preventScroll: true});
    }, [visible, postKey]);

    // 글을 바꾸면 맨 위에서 - 캐시 hit이면 앞 글의 스크롤 위치가 남습니다. 페이드아웃 중엔 튀지 않게 글 주소로 겁니다.
    useLayoutEffect(() => {
        if (scroller.current) scroller.current.scrollTop = 0;
    }, [postKey]);

    // 창이 그려진 뒤에 걸면 뜨자마자 누른 PageDown을 놓칩니다. 그리기 전에 겁니다.
    useLayoutEffect(() => {
        if (!visible) return;

        const onKey = (ev: KeyboardEvent): void => {
            // Ctrl+PageUp/Down(탭 전환) 같은 조합키는 브라우저에 맡깁니다.
            if (hasModifier(ev) || isTyping(ev)) return;
            // 디시콘 정보 창, 크게 보기가 떠 있으면 그 창이 키를 받습니다. 옆 글로 넘어가면 창이 닫힙니다.
            if (usePreviewStore.getState().dcconInfo || usePreviewStore.getState().viewer) return;
            // 누른 버튼이 로딩으로 막히거나 사라져 포커스가 body로 빠졌으면 스크롤 칸으로 되돌립니다 (Tab은 브라우저의 이어가기 위치에 맡깁니다).
            if (ev.key !== "Tab" && focusedElement() === document.body) scroller.current?.focus({preventScroll: true});

            // key로 봅니다. NumLock을 끈 숫자패드 9, 3은 code가 Numpad9, Numpad3입니다.
            if (ev.key === "PageUp" || ev.key === "PageDown") {
                ev.preventDefault();
                // 누르고 있을 때의 반복 입력으로는 넘기지 않습니다. 지나가는 글마다 본문 요청이 나가 임시 차단됩니다.
                if (!ev.repeat) goToAdjacent(ev.key === "PageUp" ? -1 : 1);
            }
        };

        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [visible]);

    // 끝에 닿은 상태와 안내는 연 창마다 새로 겁니다. 글 주소로 걸면 닫았다 같은 글을 다시 열 때 앞서 띄운 안내가 그대로 남습니다.
    const signalId = usePreviewStore((s) => s.signalId);
    const {onWheel, hint} = useWheelGesture(String(signalId), goToAdjacent, hasAdjacent, scrollToSkip);
    const hintDir = visible && !fading && hint.key === String(signalId) ? hint.dir : 0;

    if (!visible && !fading) return null;

    const busy = !error && !post;
    // 본문이 오면 댓글 칸을 둡니다. 댓글을 받는 중이거나 받지 못해도 칸과 새로고침 버튼은 남깁니다. 닫는 페이드 동안에는 비운 댓글 칸을 빼냅니다.
    const hasComments = comments !== undefined || (post !== undefined && visible);

    return (
        <PreviewDialogRoot
            fading={fading}
            blur={backgroundBlur}
            onWheel={onWheel}
            scroller={scroller}
            restoreFocus={opener}
            after={hintDir !== 0 ? <SkipHint dir={hintDir}/> : undefined}
        >
                {/* 너비는 설정을 쓰되 90%까지, 관리 패널 폭을 비웁니다 - sticky 버튼을 위해 clip입니다. */}
                <div
                    className="refresher-frame m-auto flex min-h-[min(800px,90vh)] flex-col overflow-clip rounded-2xl bg-base-100 text-sm shadow-2xl ring-1 ring-base-content/10"
                    data-blur-reveal={block?.blurReveal || undefined}
                    data-block-revealed={revealed || undefined}
                    style={{width: adminVisible ? `min(${frameWidth}px, 90vw, max(480px, calc(100vw - 2 * (150px + 12px))))` : `min(${frameWidth}px, 90vw)`}}
                >
                    {/* 글마다 새로 마운트합니다. 안 그러면 캐시 hit일 때 한 번에 렌더돼 쓰던 댓글이 다음 글로 넘어갑니다. */}
                    <Fragment key={postKey}>
                    <div className="px-8 pt-6 pb-3">
                        {/* 본문을 못 받았으면(삭제된 글 등) 목록의 제목이라도 보입니다. */}
                        <h2 className="text-2xl font-bold">{post ? postTitle(post) : listTitle ?? ""}</h2>

                        {post && (
                            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                                <UserCard user={post.user ?? {}} fetchRatio/>
                                <div className="flex items-center gap-3">
                                    <CountDown/>
                                    {post.date && <TimeStamp date={post.date} size="2"/>}
                                    <span className="flex items-center gap-1 text-sm text-base-content/60">
                                        <Eye className="size-3.5"/>
                                        {post.views}
                                    </span>
                                    <RefreshButton label="새로고침" run={() => usePreviewStore.getState().requestReload()}/>
                                </div>
                            </div>
                        )}
                    </div>

                    <Separator/>

                    {/* 최소 높이로 남는 공간은 본문 글이 채워 추천 버튼이 댓글 바로 위에 붙습니다. 비워 두면 댓글 입력칸 아래에 빈 칸이 생깁니다. */}
                    <div className="flex grow flex-col px-8 pt-6">
                        {/* 보존본은 삭제되었거나 바뀐 글일 수 있으니 지금 글이 아니라고 알립니다. */}
                        {archived && (
                            <div className={cn(ALERT, "alert-warning alert-soft mb-4")}>
                                <Archive/>
                                <p data-slot="alert-description">불러오지 못해 저장해 둔 내용을 보여 줍니다.</p>
                            </div>
                        )}
                        {/* 오류를 먼저 봅니다. 댓글만 보기여도 본문을 못 받았으면 알립니다. */}
                        {error ? (
                            <ErrorBlock error={error}/>
                        ) : busy ? (
                            <div className="flex grow items-center justify-center py-8">
                                <span className="loading loading-spinner size-6"/>
                            </div>
                        ) : commentsOnly ? (
                            <button type="button" className="btn mb-6 w-full" onClick={() => usePreviewStore.setState({commentsOnly: false})}>
                                댓글만 표시 중입니다. 눌러서 본문 보기
                            </button>
                        ) : (
                            <>
                                <PostContents/>
                                {post && <Votes post={post}/>}
                            </>
                        )}
                    </div>

                    {hasComments && (
                        <div ref={commentsSection}>
                            <Separator/>
                            <div className="flex items-center justify-between gap-3 px-8 pt-3">
                                {comments && <CommentSummary comments={comments}/>}
                                <div className="flex items-center gap-2">
                                    {comments && multipleThreads && <CommentOrder/>}
                                    <RefreshButton label="댓글 새로고침" run={() => usePreviewStore.getState().requestRefresh(true)}/>
                                </div>
                            </div>
                            {comments === undefined ? (commentsFailed ? (
                                <div className={cn(ALERT, "alert-error alert-soft mx-8 my-4 w-auto")}>
                                    <CircleAlert/>
                                    <div data-slot="alert-description">
                                        댓글을 불러오지 못했습니다.
                                        <div className="mt-2">
                                            {/* 안내가 곧 알림이라 실패를 토스트로 다시 알리지 않습니다. */}
                                            <button type="button" className="btn btn-sm btn-error btn-soft" onClick={() => void usePreviewStore.getState().requestRefresh()}>
                                                다시 시도
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <div className="flex justify-center py-8">
                                    <span className="loading loading-spinner size-6"/>
                                </div>
                            )) : comments.length === 0 ? (
                                <p className="py-8 text-center text-base-content/60">댓글이 없습니다.</p>
                            ) : (
                                <CommentList comments={comments}/>
                            )}
                        </div>
                    )}

                    {/* 아카이브 글은 서버가 이미 없는 글이므로 댓글을 받지 않습니다. */}
                    {post && !archived && (allowReply ? <WriteComment/> : (
                        <p className="px-8 pt-3 pb-6 text-base-content/60">멤버만 댓글을 쓸 수 있습니다.</p>
                    ))}
                    </Fragment>

                </div>
                {/* 맨 위로 / 댓글로 - 화면 오른쪽 아래(창 밖). 창 안에 두면 본문을 가립니다. 스크롤 칸(fade) 안에 두면 닫힘 페이드도 함께 탑니다. */}
                <div className="fixed right-4 bottom-4 z-10 flex flex-col gap-2">
                    <TooltipButton tip="맨 위로" side="left" variant="secondary" size="icon" className="rounded-full"
                                   onClick={() => scroller.current?.scrollTo({top: 0, behavior: smoothScroll()})}>
                        <ArrowUp/>
                    </TooltipButton>
                    {hasComments && (
                        <TooltipButton tip="댓글로" side="left" variant="secondary" size="icon" className="rounded-full"
                                       onClick={() => commentsSection.current?.scrollIntoView({behavior: smoothScroll(), block: "start"})}>
                            <MessageSquare/>
                        </TooltipButton>
                    )}
                </div>
                {visible && adminVisible && <AdminPanel/>}
        </PreviewDialogRoot>
    );
};
