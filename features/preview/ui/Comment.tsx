import {Check, ChevronDown, PenLine, Reply as ReplyIcon, SquarePen, X} from "lucide-preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { memo } from "@/utils/store";

import {ConfirmDialog, DialogActions, DialogHeader, DialogTitle, ModalDialog, SubmitForm} from "@/components/dialogs";
import type {ProcessedComment} from "@/core/preview/comments";
import type {CommentForm, GalleryPreData, User} from "@/core/preview/types";
import {adminDeleteComments, type ManageResult} from "@/core/preview/request";
import {notifyManage} from "@/stores/notify";
import {cn} from "cn";

import {deleteOwnComment} from "../comment-submit";
import {savedNonmember} from "../nonmember";
import {markPressable, pressContents} from "./contentsClick";
import {openDcconInfo} from "./DcconInfoPopup";
import {fitTxtconNearView} from "./fitTxtcon";
import {watchGifVideos} from "./gifVideos";
import {NO_REPLY, parseDate, refreshCommentsOf, toggled, usePreviewStore} from "./previewStore";
import {TimeStamp} from "./TimeStamp";
import {UserCard} from "./UserCard";

// 댓글마다 되풀이되는 조그만 ghost 버튼 모양.
const ICON_BUTTON = "btn btn-ghost btn-square btn-xs [&_svg:not([class*='size-'])]:size-3";

// 닉콘의 src - 댓글마다 DOMParser를 돌리지 않게 정규식으로 읽는다.
const extractIcon = (html: string | undefined): string | undefined => html?.match(/writer_nikcon[^>]*>\s*<img\b[^>]*?\ssrc=["']?([^"'\s>]+)/)?.[1];

const extractIp = (html: string | undefined): string | undefined => html?.match(/class=["']?ip["']?[^>]*>\s*\(([^)]+)\)/)?.[1];

/** 유튜브식 답글 트리 - 선은 칸 안에 그려 content-visibility에 잘리지 않고, 이중 칠을 피해 불투명 색을 쓴다. */
// Tailwind가 소스에서 클래스 이름을 읽어 CSS를 만들므로 이어 붙이지 않고 다 적는다.
/** 부모: 본문 아래 여백만큼 세로선 (본문이 여러 줄이어도 글자를 가로지르지 않게) → 첫 답글의 ㄴ으로 이어진다. */
const THREAD_OPEN = "after:pointer-events-none after:absolute after:bottom-0 after:left-11 after:h-2 after:border-l-2 after:border-zinc-300 after:content-[''] dark:after:border-zinc-700";
/** 답글: 위에서 내려와 이름 높이에서 오른쪽으로 꺾이는 ㄴ. */
const REPLY = "ml-8 before:pointer-events-none before:absolute before:top-0 before:left-3 before:h-4.5 before:w-3.5 before:rounded-bl-[10px] before:border-b-2 before:border-l-2 before:border-zinc-300 before:content-[''] dark:before:border-zinc-700";
/** 마지막 답글이 아니면 다음 답글까지 세로선을 잇는다. */
const REPLY_CONTINUES = "after:pointer-events-none after:absolute after:inset-y-0 after:left-3 after:border-l-2 after:border-zinc-300 after:content-[''] dark:after:border-zinc-700";

interface CommentProps {
    comment: ProcessedComment;
    depth: number;
    replyCount: number;
    /** 답글이 펼쳐진 부모. 아래로 트리 선을 긋는다. */
    threadOpen?: boolean;
    /** 스레드의 마지막 답글. 트리 선이 여기서 끝난다. */
    lastReply?: boolean;
    /** 갤러리 관리 권한. 문서를 훑어 재므로 목록(CommentList)에서 한 번만 재서 넘긴다. */
    isAdmin: boolean;
}

/** memo - processKeepingUnchanged가 유지한 댓글은 다시 그리지 않는다. */
export const Comment = memo(({comment, depth, replyCount, threadOpen, lastReply, isAdmin}: CommentProps) => {
    // reply 객체째 구독하면 답글 버튼 하나에 모든 댓글이 다시 그려지므로, 이 댓글이 대상인지만 구독한다.
    const replying = usePreviewStore((s) => s.reply.replyNo === comment.no);
    const editing = usePreviewStore((s) => s.editing === comment.no);
    const collapsed = usePreviewStore((s) => s.collapsed.has(comment.no));
    const fresh = usePreviewStore((s) => s.freshComments.has(comment.no));
    const toggleCollapse = usePreviewStore((s) => s.toggleCollapse);
    const selected = usePreviewStore((s) => s.selectedComments.has(comment.no));
    const toggleSelected = usePreviewStore((s) => s.toggleSelected);
    // 글 작성자 아이디만 구독한다. 글 객체째 구독하면 추천, 새로고침마다 모든 댓글이 다시 그려진다.
    const authorId = usePreviewStore((s) => s.post?.user?.id);
    const allowReply = usePreviewStore((s) => s.allowReply);

    const user: User = {
        nick: comment.name,
        id: comment.user_id,
        ip: comment.ip || extractIp(comment.gallog_icon) || extractIp(comment.nickname),
        image: extractIcon(comment.gallog_icon)
    };
    // 회원 아이디가 같을 때만 글쓴이로 본다. 유동은 닉과 IP 앞자리가 같아도 다른 사람일 수 있다.
    const isOp = Boolean(user.id) && user.id === authorId;

    const isDeleted = comment.is_delete === "1";
    // 멤버만 댓글이면 답글도 막고 reply_w가 막힌 댓글엔 버튼을 두지 않는다(음성은 예외).
    const canReply = !isDeleted && allowReply && (comment.depth > 0 || comment.voice !== undefined || comment.reply_w !== "N");
    const canDelete =
        !isDeleted && (comment.del_btn === "Y" || comment.my_cmt === "Y" || isAdmin || (!comment.user_id && Boolean(comment.ip)));

    // 요청 중에는 X를 막는다 - 다시 누르면 같은 삭제가 또 나간다.
    const deleting = usePreviewStore((s) => s.deletingComments.has(comment.no));

    // 디시콘(img/video)과 글자콘. 답글이면 앞에 멘션이 붙어 오므로 ^로 고정하지 않고 찾는다.
    const isDccon = /<(img|video) class=|<div class="coment_dccon_txt/.test(comment.memo);
    // 정화한 HTML을 그대로 넣는다 - 고치면 다른 트리로 읽힐 수 있어 줄바꿈은 CSS로 보인다.
    const html = comment.memo;

    return (
        // 화면 밖 댓글은 레이아웃 계산을 건너뛴다 - 그리지 않은 댓글은 한 줄 댓글 높이(48px)로 어림한다.
        <div className={cn("relative px-8 py-2 [contain-intrinsic-size:auto_48px] [content-visibility:auto] hover:bg-base-200/50",
                           // 자동 새로고침으로 새로 들어온 댓글 (previewStore의 freshComments). 강조색으로 깔았다가 걷는다.
                           fresh && "animate-fresh-comment",
                           // 지운 댓글은 행 전체를 흐리게 해 눈에 띈다. 배경 색은 마우스를 올릴 때와 겹쳐 헷갈린다.
                           isDeleted && "opacity-60",
                           threadOpen && THREAD_OPEN, depth === 1 && REPLY, depth === 1 && !lastReply && REPLY_CONTINUES)}
             data-no={comment.no}
             data-deleted={isDeleted || undefined} data-blocked={comment.blocked} data-low-activity={comment.lowActivity} data-duplicate={comment.duplicates === 0 || undefined} data-fresh={fresh || undefined}>
            <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1">
                    {/* 디시 댓글 목록처럼 관리자는 댓글을 골라 한 번에 지우거나 차단한다 (CommentList의 도구 줄). 지운 댓글은 고를 수 없다. */}
                    {isAdmin && !isDeleted && <input type="checkbox" className="checkbox mr-1" checked={selected} onChange={() => toggleSelected(comment.no)}/>}
                    <UserCard user={user} op={isOp}/>
                    {comment.duplicates ? <span className="text-xs whitespace-nowrap text-base-content/60">같은 댓글 ×{comment.duplicates}</span> : null}
                    {/* 툴팁은 브라우저 기본(title)을 쓴다. 스레드마다 툴팁 부품을 달면 댓글이 많은 글을 열 때 느려진다. */}
                    {/* 되풀이되는 버튼은 리스너 여럿 달기 아까워 모양만 갖춘 기본 button을 쓴다. */}
                    {depth === 0 && replyCount > 1 && (
                        <button type="button" className={cn(ICON_BUTTON, "aria-expanded:not-hover:bg-transparent")}
                                aria-expanded={!collapsed}
                                title={collapsed ? "답글 펼치기" : "답글 접기"} onClick={() => toggleCollapse(comment.no)}>
                            <ChevronDown className={cn("transition-transform motion-reduce:transition-none", collapsed && "-rotate-90")}/>
                        </button>
                    )}
                </div>

                <div className="flex shrink-0 items-center gap-3">
                    {canReply && (
                        <button
                            type="button"
                            className={cn(ICON_BUTTON, replying && "text-link")}
                            aria-pressed={replying}
                            onClick={() =>
                                // 같은 댓글을 다시 누르면 취소한다. 답글의 부모는 스레드 첫 댓글(c_no)이고, 첫 댓글이면 자기 자신이다. 입력칸은 한 번에 하나만 받으므로 수정 중이면 푼다.
                                usePreviewStore.setState({
                                    editing: null,
                                    reply: replying ? NO_REPLY : {commentNo: comment.depth > 0 ? comment.c_no : comment.no, replyNo: comment.no}
                                })
                            }
                        >
                            {replying ? <Check/> : <ReplyIcon/>}
                        </button>
                    )}
                    {canDelete && (
                        <button type="button" className={ICON_BUTTON} disabled={deleting}
                                onClick={() => usePreviewStore.setState({deletePrompt: {no: comment.no, kind: isAdmin || comment.user_id ? "confirm" : "password"}})}>
                            <X/>
                        </button>
                    )}
                    {/* 디시는 작성 후 15분 동안만 고칠 수 있게 한다(modify_remain, 초). 더보기 메뉴 대신 펜 단추로 입력칸을 연다. */}
                    {!isDeleted && (comment.modify_remain ?? 0) > 0 && (
                        <button type="button" className={cn(ICON_BUTTON, editing && "text-link")} title="댓글 수정" aria-pressed={editing}
                                onClick={() => usePreviewStore.setState({editing: editing ? null : comment.no, reply: NO_REPLY})}>
                            <SquarePen/>
                        </button>
                    )}
                    {/* 디시가 수정한 댓글에 시각 앞에 "수정됨" 대신 수정 펜 아이콘과 세로 줄을 단다. 지운 댓글에는 달지 않는다. */}
                    {!isDeleted && comment.is_modified && (
                        <>
                            <span role="img" aria-label="수정됨" title="수정됨" className="text-base-content/60"><PenLine className="size-3"/></span>
                            <span aria-hidden className="h-3 w-px bg-base-content/20"/>
                        </>
                    )}
                    <TimeStamp date={String(comment.reg_date ?? comment.date_time ?? "")}/>
                </div>
            </div>

            {comment.voice && (
                <div className="mt-1">
                    {comment.voice.iframe ? (
                        <iframe src={comment.voice.src} width={280} height={54} className="block border-0" title="음성 댓글"/>
                    ) : (
                        <audio controls src={comment.voice.src} className="block"/>
                    )}
                </div>
            )}
            <CommentBody html={html} isDccon={isDccon} isDeleted={isDeleted}/>
        </div>
    );
});

/** 댓글 본문 - 글자콘 크기 재기, 깨진 움짤 변환, 디시콘 정보 창 열기를 함께 단다. */
const CommentBody = ({html, isDccon, isDeleted}: { html: string; isDccon: boolean; isDeleted?: boolean }) => {
    const body = useRef<HTMLDivElement>(null);
    // html이 바뀌면 내용을 새로 넣으므로 다시 단다 - 글자콘 크기는 화면 근처에 오면 재고(fitTxtconNearView), 깨진 디시콘 mp4는 gif로 바꾸고, 정보 창을 키보드로도 연다.
    useLayoutEffect(() => {
        if (!isDccon) return;
        const box = body.current;
        if (!box) return;
        const stops = Array.from(box.querySelectorAll<HTMLElement>(".coment_dccon_txt"), (el) => fitTxtconNearView(el));
        const unwatch = watchGifVideos(box);
        markPressable(box, false);
        return () => {
            for (const stop of stops) stop();
            unwatch();
        };
    }, [html, isDccon]);
    // 지운 댓글은 읽을 수 있게 본문용 회색을 쓴다.
    return <div ref={body} className={cn("refresher-html refresher-comment-html mt-1", !isDccon && "whitespace-pre-line", isDeleted && "text-base-content/60")} data-dccon={isDccon || undefined}
                onClick={isDccon ? openDcconInfo : undefined}
                onKeyDown={isDccon ? pressContents : undefined}
                dangerouslySetInnerHTML={{__html: html}}/>;
};

const setDeleting = (no: string, deleting: boolean): void =>
    usePreviewStore.setState((s) => ({deletingComments: toggled(s.deletingComments, no, deleting)}));

const removeComment = async (no: string, isAdmin: boolean, password: string): Promise<void> => {
    usePreviewStore.setState({deletePrompt: null});
    const st = usePreviewStore.getState();
    if (!st.preData || !st.post) return;
    const signal = st.signalId;

    setDeleting(no, true);
    await notifyDeleted(st.preData, isAdmin ? adminDeleteComments(st.preData, [no]) : deleteOwnComment(st.preData, st.post, no, password));
    // 그새 다른 글로 넘어갔으면 그 글의 상태는 건드리지 않는다 (글을 열면 freshPost가 비운다).
    if (usePreviewStore.getState().signalId === signal) setDeleting(no, false);
};

/** 댓글 삭제 결과를 알리고, 지웠으면 그 글의 댓글을 새로 받는다. 지웠는지 돌려준다. 고른 댓글 삭제(CommentList.tsx)도 쓴다. */
export const notifyDeleted = async (preData: GalleryPreData, request: Promise<ManageResult>): Promise<boolean> => {
    const deleted = await notifyManage(request, "댓글을 삭제했습니다.", "댓글을 삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    if (deleted) refreshCommentsOf(preData);
    return deleted;
};

/** 디시 댓삭튀 차단 - 켠 갤러리에선 5분 안에 지운 댓글 작성자가 매니저 이름으로 차단된다. */
const noticeDeleteWarning = (fields: CommentForm["fields"], date: string): string | undefined => {
    const field = (key: string): string | undefined => fields.find(([name]) => name === key)?.[1];
    if (field("notice_comment_del_avoid") !== "1" || !date || Date.now() - parseDate(date).getTime() >= 5 * 60_000) return undefined;

    return `공지글에 작성한 댓글을 5분 내 삭제 시 매니저에 의해 [${field("notice_comment_del_avoid_msg") ?? ""}] 사유로 차단됩니다.`;
};

/** 삭제 확인 창 - CommentList가 한 번만 그린다(댓글 안에 두면 답글 이동에 새로 마운트되어 창이 닫힌다). */
export const CommentDeletePrompt = ({comments, isAdmin}: { comments: ProcessedComment[]; isAdmin: boolean }) => {
    const prompt = usePreviewStore((s) => s.deletePrompt);
    const fields = usePreviewStore((s) => s.post?.commentForm.fields);
    const target = prompt ? comments.find((comment) => comment.no === prompt.no && comment.is_delete !== "1") : undefined;
    // 새로고침으로 대상이 사라졌거나 이미 지워졌으면 창을 닫는다. 두면 같은 번호가 다시 보일 때 창이 저절로 뜬다.
    const gone = prompt !== null && !target;
    useEffect(() => {
        if (gone) usePreviewStore.setState({deletePrompt: null});
    }, [gone]);
    if (!prompt || !target) return null;

    const close = (): void => usePreviewStore.setState({deletePrompt: null});
    // 관리자 삭제는 남의 댓글을 지우는 것이라 차단 대상이 아니다.
    const warning = isAdmin || !fields ? undefined : noticeDeleteWarning(fields, String(target.reg_date ?? target.date_time ?? ""));
    return prompt.kind === "confirm" ? (
        <ConfirmDialog title={warning ? `${warning} 댓글을 삭제할까요?` : "댓글을 삭제할까요?"} confirmLabel="삭제" danger
                       onConfirm={() => void removeComment(target.no, isAdmin, "")} onClose={close}/>
    ) : (
        <PasswordDialog warning={warning} onSubmit={(password) => void removeComment(target.no, isAdmin, password)} onClose={close}/>
    );
};

/** 유동 댓글 삭제 비밀번호 - 저장해 둔 비밀번호를 항상 보이게 채워 둔다. */
const PasswordDialog = ({warning, onSubmit, onClose}: { warning?: string; onSubmit: (password: string) => void; onClose: () => void }) => {
    const [saved] = useState(() => savedNonmember().pw);
    const [password, setPassword] = useState("");
    const [edited, setEdited] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    const value = edited ? password : (saved ?? "");

    return (
        <ModalDialog onClose={onClose} className="sm:max-w-80" focusOnOpen={input}>
            <DialogHeader>
                <DialogTitle>댓글 비밀번호</DialogTitle>
                {warning && <p className="text-sm text-error">{warning}</p>}
            </DialogHeader>
            <SubmitForm onSubmit={() => value && onSubmit(value)}>
                <div className="relative">
                    <input
                        ref={input}
                        className="input w-full pr-20"
                        type="text"
                        value={value}
                        placeholder="비밀번호"
                        onInput={(ev) => {
                            setEdited(true);
                            setPassword(ev.currentTarget.value);
                        }}
                    />
                    {!edited && saved && (
                        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-base-content/40">(저장됨)</span>
                    )}
                </div>
                <DialogActions>
                    <button type="submit" className="btn btn-error btn-soft" disabled={!value}>삭제</button>
                </DialogActions>
            </SubmitForm>
        </ModalDialog>
    );
};
