import {Send, Smile, Type, X} from "lucide-preact";
import QuickLRU from "quick-lru";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import {TooltipButton, WithTooltip} from "@/components/WithTooltip";
import {rovingKeyDown} from "@/components/roving";
import {captchaImage, normalizeTxtcon, TXTCON_BACKGROUNDS, TXTCON_COLORS} from "@/core/preview/request";
import {postKey} from "@/core/preview/cache";
import type {DcinsideDccon} from "@/core/preview/types";
import {useUiStore} from "@/stores/ui";
import {isTimeoutError} from "@/utils/error";
import {loggedInUserId} from "@/utils/user";
import {cn} from "cn";

import {editComment, postComment, prefetchTurnstile, turnstileFields} from "../comment-submit";
import {saveNonmember, savedNonmember} from "../nonmember";
import {DcconPopup} from "./DcconPopup";
import {NO_REPLY, refreshCommentsOf, usePreviewStore} from "./previewStore";

/** 비회원 댓글 비밀번호 (영문 소문자, 숫자 8자). */
const randomPassword = (): string => Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => (byte % 36).toString(36)).join("");

const Swatch = ({color, pressed, onClick}: { color: string; pressed: boolean; onClick: () => void }) => (
    // 고른 색은 한 칸 띄운 테두리(outline)로 보인다. 키보드 포커스 링(box-shadow)은 그 틈을 채워 고른 색에 포커스가 있어도 구분된다.
    <button
        type="button"
        aria-pressed={pressed}
        tabIndex={pressed ? 0 : -1}
        className="size-4.5 min-w-0 cursor-pointer rounded-full border border-base-content/25 p-0 aria-pressed:outline-2 aria-pressed:outline-offset-2 aria-pressed:outline-solid aria-pressed:outline-primary"
        style={{background: `#${color}`}}
        onClick={onClick}
    />
);

const NO_DCCON: { list: DcinsideDccon[]; big: boolean } = {list: [], big: false};

/** 글마다 쓰던 댓글을 전역에 둔다 - 다시 열면 되살린다(페이지가 살아 있는 동안만). */
const drafts = new QuickLRU<string, string>({maxSize: 10});
/** 댓글을 보내는 중인 글. 보내는 사이 폼이 다시 마운트돼도(다른 글에 갔다 돌아옴) 같은 댓글을 또 보내지 않게 모듈 전역에 둔다. */
const sendingKeys = new Set<string>();

export const WriteComment = () => {
    const reply = usePreviewStore((s) => s.reply);
    // 입력칸 위에 보일 답글 대상의 이름 (Comment의 UserCard가 보여 주는 닉네임).
    const replyName = usePreviewStore((s) => s.comments?.find((comment) => comment.no === s.reply.replyNo)?.name);
    // 수정 단추를 누른 댓글. 입력칸이 그 댓글의 글을 싣고, 디시 수정 창처럼 글자만 보낸다.
    const editing = usePreviewStore((s) => s.editing);
    const editName = usePreviewStore((s) => (s.editing === null ? undefined : s.comments?.find((comment) => comment.no === s.editing)?.name));
    // 디시 수정 창의 길이 제한 (#cmt_max_length, 없으면 400).
    const editMaxLength = usePreviewStore((s) => Number(s.post?.commentForm.fields.find(([name]) => name === "cmt_max_length")?.[1]) || 400);
    // 쓰던 댓글을 되살리되 보내는 중이라면 비운다 - 올라간 댓글이 남아 한 번 더 보내진다.
    const [draftKey] = useState(() => {
        const preData = usePreviewStore.getState().preData;
        return preData ? postKey(preData) : "";
    });
    const [initialText] = useState(() => (sendingKeys.has(draftKey) ? "" : (drafts.get(draftKey) ?? "")));
    // 입력칸을 바꾸는 곳마다 이 글의 초안으로 적어 둔다. 비우면 지워 자리를 차지하지 않게 한다.
    const saveDraft = (text: string): void => {
        if (text) drafts.set(draftKey, text);
        else drafts.delete(draftKey);
    };
    const [login] = useState(() => Boolean(document.querySelector("#login_box .user_info .nickname > em")));
    const [accountId] = useState(loggedInUserId);
    const nonmember = !login;
    const [saved] = useState(savedNonmember);
    const [nick, setNick] = useState(saved.nick || "ㅇㅇ");
    // 기억한 비밀번호가 없으면 하나 만든다. 쓸 때 저장되므로 이후 같은 비밀번호로 자기 댓글을 지울 수 있다.
    const [password, setPassword] = useState(() => saved.pw || randomPassword());
    const pwSaved = Boolean(saved.pw);
    // 비밀번호는 입력칸에 항상 보인다. 오버레이 섀도 루트가 open이라 페이지 스크립트가 값을 읽을 수 있지만, 사용자가 직접 확인하는 것을 우선한다.
    const [passwordEdited, setPasswordEdited] = useState(false);
    // 보내는 중인 디시콘(더블콘이면 둘)과 대왕콘 여부. 보내는 동안만 담겨 있다가 끝나면 비운다(submit의 finally).
    const [{list: dccons, big: bigDccon}, setDccon] = useState(NO_DCCON);
    const [dcconOpen, setDcconOpen] = useState(false);
    const [txtcon, setTxtcon] = useState(false);
    const [txtconColors, setTxtconColors] = useState({bg: "3b4890", txt: "ffffff"});
    const [showInputs, setShowInputs] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    // 닉네임, 비밀번호 칸을 열고 닫기 전 이 영역의 아래 끝 (화면 좌표).
    const bottomBefore = useRef<number | null>(null);

    const toggleInputs = (): void => {
        bottomBefore.current = box.current?.getBoundingClientRect().bottom ?? null;
        setShowInputs((v) => !v);
    };

    // 칸이 늘어나면 아래 끝이 창 밖으로 나가므로 늘어난 만큼 스크롤해 제자리에 둔다.
    useLayoutEffect(() => {
        const before = bottomBefore.current;
        bottomBefore.current = null;
        const element = box.current;
        const scroller = element?.closest(".refresher-frame-scroll");
        if (before === null || !element || !scroller) return;
        scroller.scrollTop += element.getBoundingClientRect().bottom - before;
    }, [showInputs]);
    const [sending, setSending] = useState(false);
    const textarea = useRef<HTMLTextAreaElement>(null);
    // 폼에 처음 들어온 때. 디시 ts_focus_ms처럼 보낼 때 지난 시간을 담고 보낼 때마다 다시 잰다.
    const focusedAt = useRef<number | null>(null);
    // 폼에 들어오면 Turnstile 토큰을 미리 받기 시작한다 (디시 ts_cmt_touch).
    const touchForm = (): void => {
        focusedAt.current ??= performance.now();
        const config = usePreviewStore.getState().post?.commentForm.turnstile;
        if (config) prefetchTurnstile(config);
    };
    const beforeTxtcon = useRef<string | null>(null);

    // 답글 버튼을 누르면 입력칸으로 데려간다. 포커스가 입력칸을 화면 안으로 스크롤한다.
    useEffect(() => {
        if (reply.replyNo) textarea.current?.focus();
    }, [reply.replyNo]);

    // 수정을 시작할 때 쓰던 글을 받아 둔다. 취소하거나 보내면 되살린다.
    const textBeforeEdit = useRef<string | null>(null);
    // 수정 단추를 누르면 입력칸에 그 댓글의 글을 싣는다. 디시 수정 창처럼 글자만 보내므로 디시콘·글자콘은 끈다.
    useEffect(() => {
        const element = textarea.current;
        if (editing === null) {
            if (element && textBeforeEdit.current !== null) element.value = textBeforeEdit.current;
            textBeforeEdit.current = null;
            return;
        }
        const target = usePreviewStore.getState().comments?.find((comment) => comment.no === editing);
        if (!target || !element) return;
        // 글자콘을 켜 두었으면 원문으로 되돌린 뒤 받아 둔다 - 입력칸에는 5자씩 끊은 글이 들어 있다.
        if (txtcon) exitTxtcon();
        // 다른 댓글으로 갈아타면 처음 저장한 글을 지킨다.
        if (textBeforeEdit.current === null) textBeforeEdit.current = element.value;
        element.value = target.modify_text ?? "";
        setDccon(NO_DCCON);
        element.focus();
    }, [editing]);

    /** Turnstile 칸 - 캡차처럼 먼저 받는다. 넘어간 글이면 확인 창을 띄우지 않고 받지 않은 것으로 돌려준다. */
    const getTurnstile = async (signalId: number): Promise<Record<string, string> | undefined> => {
        const config = usePreviewStore.getState().post?.commentForm.turnstile;
        if (!config) return undefined;
        const focused = focusedAt.current;
        focusedAt.current = null;
        const fields = await turnstileFields(
            config,
            () => (focused === null ? 0 : Math.max(1, Math.round(performance.now() - focused))),
            (ask) => (usePreviewStore.getState().signalId === signalId ? usePreviewStore.getState().openTurnstile(ask) : Promise.resolve(undefined))
        );
        // 토큰이 묻지 않고 바로 와도 넘어간 글에는 보내지 않는다.
        return usePreviewStore.getState().signalId === signalId ? fields : undefined;
    };

    /** 댓글 수정 - 디시 수정 창처럼 글자만 보낸다. 디시콘, 그림 캡차, 비밀번호는 없다. */
    const submitEdit = async (): Promise<void> => {
        const st = usePreviewStore.getState();
        const target = st.comments?.find((comment) => comment.no === st.editing);
        const memo = (textarea.current?.value ?? "").trim();
        if (!st.preData || !st.post || !target || sending) return;
        if (!memo) {
            useUiStore.getState().showToast("내용을 입력해 주세요.", "warning");
            return;
        }
        if (memo === target.modify_text?.trim()) {
            useUiStore.getState().showToast("수정된 내용이 없습니다.", "warning");
            return;
        }

        const key = postKey(st.preData);
        if (sendingKeys.has(key)) {
            useUiStore.getState().showToast("앞서 보낸 댓글을 처리하는 중입니다. 잠시 후 다시 시도해 주세요.", "warning");
            return;
        }

        const {preData, post} = st;
        setSending(true);
        sendingKeys.add(key);
        try {
            const turnstile = await getTurnstile(st.signalId);
            if (post.commentForm.turnstile && !turnstile) return;
            const outcome = await editComment(preData, post, target.no, memo, turnstile);
            if (outcome.ok) {
                // 그새 다른 댓글을 고르면 두고, 목록은 고친 댓글부터 다시 받는다.
                usePreviewStore.setState((current) => (current.editing === target.no ? {editing: null} : current));
                refreshCommentsOf(preData);
            } else if (outcome.captcha === "page") {
                useUiStore.getState().showToast(
                    "자동입력 방지 확인이 필요합니다. 원문에서 수정해 주세요.",
                    "warning",
                    8000,
                    {label: "원문 열기", run: () => window.open(preData.link, "_blank", "noopener")}
                );
            } else {
                useUiStore.getState().showToast(outcome.message, "error");
            }
        } catch (e) {
            console.error("Comment edit failed:", e);
            // 끊겨도 서버는 고쳤을 수 있어 목록을 다시 받는다.
            refreshCommentsOf(preData);
            useUiStore.getState().showToast("댓글을 수정하지 못했습니다. 잠시 후 다시 시도해 주세요.", "error");
        } finally {
            sendingKeys.delete(key);
            setSending(false);
        }
    };

    // 팝업에서 고른 디시콘은 상태에 아직 반영되지 않았으니 pick으로 받아 쓴다.
    const submit = async (pick = {list: dccons, big: bigDccon}): Promise<void> => {
        if (usePreviewStore.getState().editing !== null) return submitEdit();
        const st = usePreviewStore.getState();
        const raw = textarea.current?.value ?? "";
        const useDccon = pick.list.length > 0;
        // 팝업에서 디시콘을 골라 바로 보내면 글자콘을 끄기 전 상태(closure)라 둘은 같이 못 쓴다.
        const sendTxtcon = txtcon && !useDccon;
        const text = (sendTxtcon ? normalizeTxtcon(raw) : raw).trim();

        if (!st.preData || !st.post || sending) return;
        if (!useDccon && !text) return;

        const key = postKey(st.preData);
        if (sendingKeys.has(key)) {
            useUiStore.getState().showToast("앞서 보낸 댓글을 처리하는 중입니다. 잠시 후 다시 시도해 주세요.", "warning");
            return;
        }

        if (nonmember && (!nick || !password)) {
            useUiStore.getState().showToast("닉네임과 비밀번호를 입력해 주세요.", "error");
            return;
        }

        // 디시콘은 보내는 동안만 입력칸에 실어 둔다.
        if (useDccon) setDccon(pick);
        setSending(true);
        sendingKeys.add(key);
        const {preData, post, reply: sentReply} = st;
        try {
            let code: string | undefined;
            if (post.requireCommentCaptcha) {
                code = await st.openCaptcha(captchaImage(preData, "comment"));
                if (!code) return;
                // 캡차를 푸는 사이 다른 글로 넘어갔으면 이 글에 보내지 않는다.
                if (usePreviewStore.getState().signalId !== st.signalId) return;
            }

            const user = {name: nonmember ? nick : "", pw: nonmember ? password : undefined};
            // Turnstile은 캡차처럼 먼저 받는다 - 넘어갔으면 확인 창을 띄우지 않는다.
            const turnstile = await getTurnstile(st.signalId);
            if (post.commentForm.turnstile && !turnstile) return;
            const content = {text, dccons: pick.list, bigDccon: pick.big, txtcon: sendTxtcon ? txtconColors : undefined};
            let outcome = await postComment(preData, post, user, content, sentReply, code, turnstile);
            // 비회원 댓글은 서버가 그림 캡차(kcap)를 요구하기도 한다. 미리보기에서 풀고 다시 보낸다.
            while (!outcome.ok && outcome.captcha === "image") {
                const entered = await st.openCaptcha(captchaImage(preData, "comment"));
                if (!entered) return;
                // 캡차를 푸는 사이 다른 글로 넘어갔으면 이 글에 보내지 않는다.
                if (usePreviewStore.getState().signalId !== st.signalId) return;
                // Turnstile 토큰은 한 번만 쓰이므로 다시 받아 보낸다.
                const fresh = await getTurnstile(st.signalId);
                if (post.commentForm.turnstile && !fresh) return;
                outcome = await postComment(preData, post, user, content, sentReply, entered, fresh);
            }

            if (outcome.ok) {
                // 보내는 사이 더 쓴 글은 남긴다. 디시콘만 보냈으면 입력칸의 글은 보내지 않았으니 둔다.
                if (!useDccon) {
                    if (textarea.current?.value === raw) textarea.current.value = "";
                    if (drafts.get(key) === raw) drafts.delete(key);
                }
                // 보내는 사이 켠 글자콘, 답글 대상은 다음 댓글 것이라 보낸 것만 비운다. 디시콘은 finally에서 비운다.
                if (txtcon) setTxtcon(false);
                // 디시처럼 쓴 닉네임, 비밀번호를 기억한다. 만든 비밀번호도 저장해야 나중에 자기 댓글을 지울 수 있다.
                if (nonmember) saveNonmember(nick, password);
                // 답글 버튼은 누를 때마다 새 대상을 넣으므로, 그새 다른 글로 넘어갔거나 다른 댓글을 골랐으면 같지 않다.
                usePreviewStore.setState((current) => (current.reply === sentReply ? {reply: NO_REPLY} : current));
                refreshCommentsOf(preData);
            } else if (outcome.captcha === "page") {
                useUiStore.getState().showToast(
                    "자동입력 방지 확인이 필요합니다. 원문에서 작성해 주세요.",
                    "warning",
                    8000,
                    {label: "원문 열기", run: () => window.open(preData.link, "_blank", "noopener")}
                );
            } else {
                useUiStore.getState().showToast(outcome.message, "error");
            }
        } catch (e) {
            console.error("Comment submit failed:", e);
            // 시간 초과 등으로 끊겨도 서버는 댓글을 올렸을 수 있다. 목록을 새로 받아 올라간 댓글이 보이게 해 다시 보내지 않게 한다. 입력한 글은 둔다.
            refreshCommentsOf(preData);
            const timeout = isTimeoutError(e);
            useUiStore.getState().showToast(
                timeout ? "응답이 없어 작성됐는지 알 수 없습니다. 댓글 목록을 확인해 주세요." : "댓글을 작성하지 못했습니다. 잠시 후 다시 시도해 주세요.",
                "error"
            );
        } finally {
            sendingKeys.delete(key);
            setSending(false);
            // 성공, 실패, 취소 어느 끝이든 실어 둔 디시콘을 비운다. 다시 보내려면 팝업에서 다시 고른다.
            setDccon((current) => (current.list === pick.list ? NO_DCCON : current));
        }
    };

    /** 글자콘 제한을 적용한다 - 값이 바뀔 때만 쓰고 조합이 끝난 뒤 부른다(커서 방지). */
    const applyTxtcon = (): void => {
        const element = textarea.current;
        if (!element) return;

        const next = normalizeTxtcon(element.value);
        if (next !== element.value) element.value = next;
        saveDraft(element.value);
    };

    /** 글자콘을 끈다. 켤 때 잘린 글을 그대로 두었으면 원문으로 되돌린다. 토글 버튼과 디시콘 선택이 같이 쓴다. */
    const exitTxtcon = (): void => {
        const element = textarea.current;
        if (element && beforeTxtcon.current !== null && element.value === normalizeTxtcon(beforeTxtcon.current)) {
            element.value = beforeTxtcon.current;
            saveDraft(element.value);
        }
        beforeTxtcon.current = null;
        setTxtcon(false);
    };

    const mode = reply.replyNo ? "답글" : txtcon ? "글자콘" : dccons.length > 0 ? "디시콘" : "댓글";

    // focus는 버블하지 않으니 focusin으로 받는다.
    return (
        <div ref={box} className="pt-3 pr-14 pb-6 pl-8" onFocusIn={touchForm}>
            {nonmember && showInputs && (
                <div className="mb-2 flex gap-2">
                    <input
                        className="input flex-1"
                        value={nick}
                        placeholder="닉네임"
                        maxLength={20}
                        onInput={(ev) => setNick(ev.currentTarget.value)}
                    />
                    <div className="relative flex-1">
                        <input
                            type="text"
                            className="input w-full pr-20"
                            value={password}
                            placeholder="비밀번호"
                            onInput={(ev) => {
                                setPasswordEdited(true);
                                setPassword(ev.currentTarget.value);
                            }}
                        />
                        {!pwSaved && !passwordEdited && (
                            <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-base-content/40">(자동 생성)</span>
                        )}
                    </div>
                </div>
            )}

            {editing === null && reply.replyNo && (
                <div className="mb-1 flex items-center gap-1 text-xs text-base-content/60">
                    <span className="truncate">{replyName}에게 답글</span>
                    <TooltipButton tip="답글 취소" variant="ghost" size="icon-xs" onClick={() => {
                        usePreviewStore.setState({reply: NO_REPLY});
                        textarea.current?.focus();
                    }}>
                        <X/>
                    </TooltipButton>
                </div>
            )}

            {editing !== null && (
                <div className="mb-1 flex items-center gap-1 text-xs text-base-content/60">
                    <span className="truncate">{editName} 댓글 수정</span>
                    <TooltipButton tip="수정 취소" variant="ghost" size="icon-xs" onClick={() => {
                        usePreviewStore.setState({editing: null});
                        textarea.current?.focus();
                    }}>
                        <X/>
                    </TooltipButton>
                </div>
            )}

            <div className="flex items-end gap-2">
                <textarea
                    ref={textarea}
                    rows={2}
                    defaultValue={initialText}
                    maxLength={editing === null ? undefined : editMaxLength}
                    placeholder={
                        editing !== null ? "댓글 수정... (Shift+Enter 줄바꿈)"
                            : txtcon ? "글자콘 입력... (최대 20자, 4줄, 줄당 5자로 나뉨, Shift+Enter 줄바꿈)"
                            : "댓글 입력... (Shift+Enter 줄바꿈)"
                    }
                    className="textarea field-sizing-content min-h-16 flex-1 resize-y"
                    onInput={(ev) => {
                        if (txtcon && !(ev instanceof InputEvent && ev.isComposing)) applyTxtcon();
                        if (editing === null) saveDraft(ev.currentTarget.value);
                    }}
                    onCompositionEnd={(ev) => {
                        if (txtcon) applyTxtcon();
                        if (editing === null) saveDraft(ev.currentTarget.value);
                    }}
                    onKeyDown={(ev) => {
                        if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
                            ev.preventDefault();
                            void submit();
                        }
                    }}
                />
                <div className="flex flex-col gap-2">
                    <div className={cn("flex gap-2", editing !== null && "invisible")}>
                        <TooltipButton tip="디시콘" variant="secondary" size="icon" className="size-9" onClick={() => setDcconOpen(true)}>
                            <Smile/>
                        </TooltipButton>
                        <WithTooltip tip={txtcon ? "글자콘 취소" : "글자콘"}
                                     trigger={<button type="button" className={cn("btn btn-square size-9", txtcon ? "btn-primary" : "")}
                                                      onClick={() => {
                                                          // 글자콘과 디시콘은 같이 쓸 수 없다.
                                                          setDccon(NO_DCCON);

                                                          if (txtcon) {
                                                              exitTxtcon();
                                                              return;
                                                          }

                                                          // 켜면서 잘리는 원문을 기억해 두었다가, 손대지 않고 끄면 되돌린다.
                                                          beforeTxtcon.current = textarea.current?.value ?? null;
                                                          applyTxtcon();
                                                          setTxtcon(true);
                                                      }}/>}>
                            <Type/>
                        </WithTooltip>
                    </div>
                    <button type="button" className="btn btn-primary w-full" disabled={sending} onClick={() => void submit()}>
                        {sending ? <span className="loading loading-spinner"/> : <Send/>}
                    </button>
                </div>
            </div>

            {txtcon && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-base-content/60">배경</span>
                    {/* 고른 색을 다시 눌러도 그대로 둔다. */}
                    <div className="flex gap-1" onKeyDown={rovingKeyDown}>
                        {TXTCON_BACKGROUNDS.map((bg) => <Swatch key={bg} color={bg} pressed={txtconColors.bg === bg}
                                                                onClick={() => setTxtconColors((prev) => ({...prev, bg}))}/>)}
                    </div>
                    <span className="ml-2 text-xs text-base-content/60">글자</span>
                    <div className="flex gap-1" onKeyDown={rovingKeyDown}>
                        {TXTCON_COLORS.map((txt) => <Swatch key={txt} color={txt} pressed={txtconColors.txt === txt}
                                                            onClick={() => setTxtconColors((prev) => ({...prev, txt}))}/>)}
                    </div>
                </div>
            )}

            <p className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-base-content/60">
                <span>
                    {login ? (accountId ?? "회원 계정") : (
                        // 닉네임을 지워도 버튼이 남아 다시 펼칠 수 있게 빈 닉네임은 할 일로 보인다.
                        <button type="button" className="text-link underline-offset-4 hover:underline" onClick={toggleInputs}>
                            {nick || "닉네임 입력"}
                        </button>
                    )}
                    (으)로 {editing === null ? `${mode} 작성 중` : "댓글 수정 중"}
                </span>
            </p>

            {dcconOpen && (
                <DcconPopup
                    onSelect={(list, big) => {
                        if (txtcon) exitTxtcon();
                        setDcconOpen(false);
                        // 고르자마자 바로 보낸다. 디시콘 상태는 submit이 보내는 동안만 담는다.
                        void submit({list, big});
                    }}
                    onClose={() => setDcconOpen(false)}
                />
            )}
        </div>
    );
};
