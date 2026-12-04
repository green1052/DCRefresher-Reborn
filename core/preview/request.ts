import {ajax, formBody, http} from "@/core/http/client";
import {csrfBody} from "@/core/http/cookie";
import {galleryPath, galltypeOf, managerAjaxUrl, urls} from "@/core/http/urls";
import type {CommentRcKey} from "@/core/messaging/protocol";
import {isRecord} from "@/utils/misc";
import {decodeD} from "./dcinside-js";
import {fcmToken} from "./fcm";
import {parsePostInfo} from "./parser";
import {dcBody, resultMessage, submitResult, type SubmitResult} from "./response";
import type {BlockDay, BlockReason, CommentListResponse, DcinsideComment, DcinsideDccon, GalleryPreData, PostInfo} from "./types";

export {TXTCON_BACKGROUNDS, TXTCON_COLORS, normalizeTxtcon, submitTxtcon} from "./txtcon";
export {addDcconPackage, dcconPackages, fetchDcconList, fetchDcconPackage, getDcconPackage} from "./dccon";
export {type SubmitResult, resultMessage} from "./response";

/** 게시글, 댓글 받기와 추천. 나머지 디시 요청은 각 파일(manage, submit, txtcon, dccon)로 나뉘어 있고 여기서 다시 내보낸다. */

export const viewUrl = (link: string, gallery: string, id: string): string => `${urls.base}${galleryPath(link)}board/view/?id=${gallery}&no=${id}`;

/** 게시글을 받아 PostInfo로 푼다. 삭제된 글은 디시가 404를 주고, 그 밖에 글이 없는 페이지면 Error를 던진다. */
export const fetchPost = async (preData: GalleryPreData, signal: AbortSignal): Promise<PostInfo> => {
    const response = await http.get(viewUrl(preData.link, preData.gallery, preData.id), {signal}).text();

    const postInfo = parsePostInfo(response);
    if (!postInfo) throw new Error("게시글 페이지가 아닙니다.");

    return postInfo;
};

// 번호로 묶어 정렬하므로 번호가 문자열인 항목만 댓글로 받는다. memo는 비어 올 수 있어 comments.ts에서 문자열로 바꾼다.
const isComment = (value: unknown): value is DcinsideComment => isRecord(value) && typeof value.no === "string";

/** 댓글 목록. 한 쪽에 100개씩이라 여러 쪽을 받아 합친다. */
export async function fetchComments(preData: GalleryPreData, postInfo: Pick<PostInfo, "commentId" | "commentNo" | "esno">, signal: AbortSignal): Promise<CommentListResponse>;
/** skipIfUnchangedFrom(가장 최근 댓글 번호)보다 새 댓글이 없으면 1쪽만 받고 undefined를 돌려준다. 자동 새로고침용. */
export async function fetchComments(preData: GalleryPreData, postInfo: Pick<PostInfo, "commentId" | "commentNo" | "esno">, signal: AbortSignal, skipIfUnchangedFrom: string): Promise<CommentListResponse | undefined>;
export async function fetchComments(preData: GalleryPreData, postInfo: Pick<PostInfo, "commentId" | "commentNo" | "esno">, signal: AbortSignal, skipIfUnchangedFrom?: string): Promise<CommentListResponse | undefined> {
    const body = await dcBody(preData.link, {
        id: preData.gallery,
        no: preData.id,
        cmt_id: postInfo.commentId ?? preData.gallery,
        cmt_no: postInfo.commentNo ?? preData.id,
        e_s_n_o: postInfo.esno ?? ""
    });

    // 어느 쪽이든 실패하면(갱신 차단 등) 함께 보낸 다른 쪽 요청도 끊는다. 막힌 서버에 요청을 더 보내지 않는다.
    // 끊긴 쪽은 AbortError로 실패하는데, 그대로 던지면 사용자가 취소한 것으로 보여 실제 원인이 묻힌다. 처음 실패를 던진다.
    const pageAbort = new AbortController();
    let failure: unknown;
    const pageSignal = AbortSignal.any([signal, pageAbort.signal]);
    const fetchPage = (page: number) => {
        const pageBody = new URLSearchParams(body);
        pageBody.set("comment_page", String(page));
        return ajax.post(urls.comments, {body: pageBody, signal: pageSignal}).json<unknown>().then((parsed) => {
            // 다른 모양(실패 응답 등)이면 쪽 나눔을 읽다 깨지므로 실패로 넘긴다 (dccon.ts의 fetchPage와 같다).
            if (!isRecord(parsed)) throw new Error("댓글 목록이 아닙니다.");
            const {comments, pagination, allow_reply} = parsed;
            if (comments !== null && !Array.isArray(comments)) throw new Error("댓글 목록이 아닙니다.");
            // 디시 comment.js처럼 0일 때만 막는다 (멤버만 댓글).
            return {comments: comments?.filter(isComment) ?? [], pagination: typeof pagination === "string" ? pagination : null, allowReply: String(allow_reply) !== "0"};
        }).catch((e: unknown) => {
            failure ??= e;
            pageAbort.abort();
            throw failure;
        });
    };

    const lastPageOf = (first: {pagination: string | null}): number => Math.max(1, ...Array.from(first.pagination?.matchAll(/viewComments\((\d+)/g) ?? [], (match) => Number(match[1])));
    // 쪽 사이에 같은 댓글이 겹쳐 올 수 있어 번호로 하나만 남기고 번호(등록)순으로 맞춘다. 1쪽이 가장 최근 댓글이다.
    const merge = (first: {comments: DcinsideComment[]; pagination: string | null; allowReply: boolean}, rest: {comments: DcinsideComment[]}[]): CommentListResponse => {
        const byNo = new Map<string, DcinsideComment>();
        for (const response of [first, ...rest]) {
            for (const comment of response.comments) byNo.set(comment.no, comment);
        }
        return {list: [...byNo.values()].sort((a, b) => Number(a.no) - Number(b.no)), allowReply: first.allowReply, truncated: lastPageOf(first) > 10};
    };

    if (skipIfUnchangedFrom !== undefined) {
        // 1쪽만 먼저 받아 최신 댓글 번호가 그대로면 나머지 쪽은 받지 않는다. 1쪽이 비었으면(전부 지워졌으면) 나머지도 받는다.
        const first = await fetchPage(1);
        const newest = first.comments.reduce((max, comment) => Math.max(max, Number(comment.no) || 0), 0);
        if (first.comments.length > 0 && newest <= (Number(skipIfUnchangedFrom) || 0)) return undefined;
        const rest = await Promise.all(Array.from({length: Math.max(0, Math.min(10, lastPageOf(first)) - 1)}, (_, index) => fetchPage(index + 2)));
        return merge(first, rest);
    }

    // 목록의 댓글 수로 쪽 수를 어림해 1쪽과 함께 받는다. 1쪽을 받은 뒤에 요청하면 댓글이 많은 글은 수백 ms 늦게 뜬다.
    // 목록의 수는 삭제된 댓글을 빼고 세어 모자랄 수 있으므로, 1쪽의 쪽 나눔(viewComments(n, ...))에서 마지막 쪽 번호를 읽어 남은 쪽을 마저 받는다.
    // 1쪽을 먼저 요청해야 요청 제한 모듈에 막혀도 쪽 나눔을 먼저 받는다. 1쪽이 실패하면 어림한 쪽의 실패는 버린다.
    // 10쪽(1000개)까지만 받는다. 더 많은 글은 드물고, 자동 갱신 때마다 전부 다시 받기 때문이다.
    const guessed = Math.min(10, Math.max(1, Math.ceil(preData.commentCount / 100)));
    const firstPage = fetchPage(1);
    const early = Promise.all(Array.from({length: guessed - 1}, (_, index) => fetchPage(index + 2)));
    early.catch(() => {});

    const first = await firstPage;
    const rest = Promise.all(Array.from({length: Math.max(0, Math.min(10, lastPageOf(first)) - guessed)}, (_, index) => fetchPage(guessed + index + 1)));
    const [earlyPages, restPages] = await Promise.all([early, rest]);
    return merge(first, [...earlyPages, ...restPages]);
};

interface VoteResult {
    success: boolean;
    counts?: string;
    fixedCounts?: string;
    /** 실패 이유 (디시가 준 문구). */
    message?: string;
}

export const vote = async (preData: GalleryPreData, postInfo: PostInfo, mode: "U" | "D", code?: string): Promise<VoteResult> => {
    await cookieStore.set({
        name: `${preData.gallery}${preData.id}_Firstcheck${mode === "U" ? "" : "_down"}`,
        value: "Y",
        expires: Date.now() + 3 * 3600_000,
        path: "/",
        domain: "dcinside.com"
    });

    const body = await dcBody(preData.link, {
        id: preData.gallery,
        no: preData.id,
        mode,
        code_recommend: code ?? postInfo.recommendCode ?? "",
        link_id: preData.gallery,
        v_cur_t: postInfo.v_cur_t || undefined,
        ...(postInfo.randomParam && {[postInfo.randomParam.name]: postInfo.randomParam.value})
    });

    // 성공이면 'true||추천 수||고정닉 추천 수'다.
    const response = submitResult(await ajax.post(urls.vote, {body}).text());
    return response.result === "true"
        ? {success: true, counts: response.message, fixedCounts: response.detail}
        : {success: false, message: resultMessage(response)};
};


/** 관리 요청 결과. 디시 관리 API는 {"result": "success" | "fail", "msg": "..."}를 돌려준다. */
export interface ManageResult {
    success: boolean;
    /** 디시가 준 안내 문구 (없을 수 있음). */
    message?: string;
}

// 성공이라고 밝힌 응답만 성공으로 본다. 세션이 끊겨 온 HTML이나 "정상적인 접근이 아닙니다." 같은 응답에 성공 알림을 띄우지 않게.
const isSuccess = (result: unknown): boolean => result === "success" || result === "true" || result === true;

type ManageAction = "update_bump" | "delete_list" | "delete_comment" | "update_avoid_list" | "set_notice" | "set_recommend";

/**
 * 관리 요청. 관리 API 접두사는 갤러리 종류를 따른다 (일반, 마이너 minor_, 미니 mini_, 인물 person_).
 * 필드는 공통 필드(ci_t, _GALLTYPE_) 뒤에 준 순서대로 붙는다. 배열은 같은 이름으로 여러 번 붙인다 (jQuery가 보내는 nos[]=1&nos[]=2).
 */
const manage = async (target: Pick<GalleryPreData, "link">, action: ManageAction, fields: Record<string, string | string[]>): Promise<ManageResult> => {
    const body = await dcBody(target.link, {});
    for (const [key, value] of Object.entries(fields)) for (const item of [value].flat()) body.append(key, item);

    const url = managerAjaxUrl(target.link, action);
    const text = (await ajax.post(url, {body}).text()).trim();

    try {
        const parsed: unknown = JSON.parse(text);
        if (isRecord(parsed)) {
            const {result, msg} = parsed;
            return {success: isSuccess(result), message: typeof msg === "string" && msg ? msg : undefined};
        }
    } catch {
        // 아래 텍스트 분기로.
    }

    // JSON 객체가 아니면 "false||메시지" 같은 텍스트다. 맨 'true', 'false'도 JSON.parse가 원시값으로 읽어 여기로 온다.
    const response = submitResult(text);
    return {success: isSuccess(response.result), message: resultMessage(response)};
};

/** 끌올. */
export const bump = (preData: GalleryPreData): Promise<ManageResult> => manage(preData, "update_bump", {id: preData.gallery, "nos[]": preData.id});

/** 게시글 삭제. manage 모듈의 Ctrl+클릭은 목록 행에서 얻은 갤러리, 글 번호, 주소만 있어 GalleryPreData 전체를 받지 않는다. */
export const deletePost = (target: Pick<GalleryPreData, "gallery" | "id" | "link">): Promise<ManageResult> =>
    manage(target, "delete_list", {id: target.gallery, "nos[]": target.id});

export interface BlockOptions {
    avoidHour: BlockDay;
    avoidReason: BlockReason;
    avoidReasonTxt: string;
    /** 선택한 글도 삭제. */
    delChk: boolean;
    /** 식별 코드 차단 시 IP 동시 차단. */
    userTypeChk: boolean;
}

/**
 * 차단 요청. nos는 차단할 글(parent 빈 값) 또는 댓글(parent에 글 번호) 번호다.
 * 디시 댓글 차단 창(avoid_pop_cmt)은 avoid_submit에 글 번호와 댓글인지를 넘긴다.
 */
const avoid = (preData: GalleryPreData, nos: string | string[], parent: string, options: BlockOptions): Promise<ManageResult> => manage(preData, "update_avoid_list", {
    id: preData.gallery,
    "nos[]": nos,
    parent,
    avoid_hour: options.avoidHour,
    avoid_reason: options.avoidReason,
    avoid_reason_txt: options.avoidReasonTxt,
    del_chk: options.delChk ? "1" : "0",
    avoid_type_chk: options.userTypeChk ? "1" : "0"
});

/** 유저 차단 (관리 팝업/프리셋). */
export const blockUser = (preData: GalleryPreData, options: BlockOptions): Promise<ManageResult> => avoid(preData, preData.id, "", options);

/** 고른 댓글 작성자를 차단한다 (디시 댓글 목록의 차단 버튼). delChk면 그 댓글도 지운다. */
export const blockCommenters = (preData: GalleryPreData, commentIds: string[], options: BlockOptions): Promise<ManageResult> =>
    avoid(preData, commentIds, preData.id, options);

/** 공지 등록/해제. */
export const setNotice = (preData: GalleryPreData, notice: boolean): Promise<ManageResult> =>
    manage(preData, "set_notice", {mode: notice ? "SET" : "REL", id: preData.gallery, no: preData.id});

/** 개념글 등록/해제. */
export const setRecommend = (preData: GalleryPreData, recommend: boolean): Promise<ManageResult> =>
    manage(preData, "set_recommend", {mode: recommend ? "SET" : "REL", id: preData.gallery, "nos[]": preData.id});

export const captchaImage = (preData: GalleryPreData, type: "comment" | "recommend"): string =>
    `${urls.base}kcaptcha/image_v3/?gall_id=${preData.gallery}&kcaptcha_type=${type}&time=${Date.now()}&_GALLTYPE_=${galltypeOf(preData.link)}`;

/** 관리자 댓글 삭제. 여러 개를 한 번에 지운다 (디시 del_comment_manager). */
export const adminDeleteComments = (preData: GalleryPreData, commentIds: string[]): Promise<ManageResult> =>
    manage(preData, "delete_comment", {id: preData.gallery, pno: preData.id, "cmt_nos[]": commentIds});

/**
 * 유저 댓글 삭제. 댓글 목록, 작성과 같이 글의 댓글 갤러리(comment_id)로 보낸다. no는 디시처럼 글 번호 그대로다.
 * 디시 comment.js처럼 reCAPTCHA 키 쌍(rc_key)을 보내고, 'false||captcha||v3'의 재전송에는 그 쌍으로 받은 토큰을 붙인다.
 * 응답은 JSON이 아닌 'true' 또는 'false||메시지' 텍스트다.
 */
export const userDeleteComment = async (
    preData: GalleryPreData,
    postInfo: Pick<PostInfo, "commentId" | "v_cur_t" | "commentDeleteFields">,
    commentId: string,
    password: string,
    rcKey: CommentRcKey,
    grecaptchaToken?: string
): Promise<SubmitResult> => {
    const body = await dcBody(preData.link, {
        id: postInfo.commentId ?? preData.gallery,
        no: preData.id,
        re_no: commentId,
        mode: "del",
        re_password: password || undefined,
        // 비밀번호 삭제 폼만 보낸다 (디시 comment.js의 비밀번호 확인 버튼).
        v_cur_t: (password && postInfo.v_cur_t) || undefined,
        "g-recaptcha-response": "",
        "g-recaptcha-token": grecaptchaToken || undefined,
        rc_key: rcKey,
        c_k_v: "dzc"
    });
    // 디시 comment.js의 비밀번호 삭제는 #_cmt_del_form_의 숨은 값도 함께 보낸다. 회원 삭제는 보내지 않는다.
    if (password) for (const [name, value] of postInfo.commentDeleteFields ?? []) body.append(name, value);

    return submitResult(await ajax.post(urls.comment_remove, {body}).text());
};


/** 댓글 폼의 service_code - dValue로 계산한 값으로 끝 10자리를 갈아 끼운다. 못 만들면 null. */
const serviceCodeOf = (form: PostInfo["commentForm"]): string | null => {
    try {
        if (!form.dValue) return null;

        const decoded = decodeD(form.dValue);
        if (!decoded) return null;

        const fi = parseInt(decoded.slice(0, 1));
        const values = decoded.replace(/^./, String(fi > 5 ? fi - 5 : fi + 4)).split(",").map(Number);
        // 디시가 형식을 바꿔 숫자가 아니면 NaN이 "NaN", "\0"으로 섞여 들어가 던지지 않고 틀린 코드가 된다.
        if (Number.isNaN(fi) || values.some(Number.isNaN)) return null;
        const computed = values.map((value, index) => String.fromCharCode((2 * (value - index - 1)) / (13 - index - 1))).join("");

        // computed에 $ 문자가 섞이면 교체 문자열 문법으로 읽히므로 함수로 넘긴다.
        return form.serviceCode.replace(/(.{10})$/, () => computed);
    } catch {
        return null;
    }
};

/** 댓글/디시콘 작성. 첫 전송은 디시처럼 grecaptchaToken 없이 보낸다. */
export const submitComment = async (
    preData: GalleryPreData,
    postInfo: PostInfo,
    {user, memo, commentNo, replyNo, bigDccon, captcha, rcKey, grecaptchaToken, turnstile}: {
        user: { name: string; pw?: string };
        memo: string | DcinsideDccon[];
        commentNo: string | null;
        replyNo: string | null;
        bigDccon: boolean;
        captcha?: string;
        rcKey?: CommentRcKey;
        grecaptchaToken?: string;
        /** 디시 ts_cmt_fields처럼 끝에 붙이는 Turnstile 칸. */
        turnstile?: Record<string, string>;
    }
): Promise<SubmitResult> => {
    const form = postInfo.commentForm;

    const code = serviceCodeOf(form);
    // service_code를 못 만든 채 보내면 서버가 모호한 오류만 주므로 보내지 않고 알린다.
    if (!code) return {result: "false", message: "댓글 폼을 읽지 못했습니다. 원문에서 작성해 주세요."};

    // 글이 정한 comment_id/no를 쓴다. 없으면 이 글이다.
    const gallery = postInfo.commentId ?? preData.gallery;
    const no = postInfo.commentNo ?? preData.id;
    // 같은 이름 폼 필드는 아래 값으로 바뀐다. 디시콘 댓글만 CSRF 토큰도 보낸다.
    const params = await (typeof memo === "string" ? formBody : csrfBody)({
        t_vch2: "",
        t_vch2_chk: "",
        ...Object.fromEntries(form.fields.filter(([name]) => !["service_code", "gallery_no", "clickbutton"].includes(name))),
        service_code: code,
        c_gall_id: gallery,
        c_gall_no: no,
        id: gallery,
        no,
        c_no: commentNo || undefined,
        reply_no: replyNo || undefined,
        name: user.name,
        password: user.pw || undefined,
        use_gall_nick: "N",
        code: captcha || undefined,
        "g-recaptcha-response": "",
        "g-recaptcha-token": grecaptchaToken || undefined,
        bigdccon: bigDccon && "1",
        ...(typeof memo === "string"
            ? {memo, rc_key: rcKey}
            : {
                input_type: "comment",
                double_con_chk: memo.length > 1 && "1",
                package_idx: memo.map((dccon) => dccon.package_idx).join(","),
                detail_idx: memo.map((dccon) => dccon.detail_idx).join(",")
            }),
        ...turnstile
    });

    return submitResult(await ajax.post(typeof memo === "string" ? urls.comments_submit : urls.dccon_comments_submit, {body: params, headers: {fcmToken: await fcmToken()}}).text());
};


/** 댓글 수정 (디시 comment_edit.js의 com_modify). 작성과 같은 주소로 mode, comment_no, 내용을 보낸다. 디시가 수정에는 ci_t도 보내므로 csrfBody다. */
export const modifyComment = async (
    preData: GalleryPreData,
    postInfo: PostInfo,
    {commentNo, memo, rcKey, grecaptchaToken, turnstile}: {
        commentNo: string;
        memo: string;
        rcKey: CommentRcKey;
        grecaptchaToken?: string;
        /** 디시 ts_cmt_fields처럼 끝에 붙이는 Turnstile 칸. */
        turnstile?: Record<string, string>;
    }
): Promise<SubmitResult> => {
    const code = serviceCodeOf(postInfo.commentForm);
    if (!code) return {result: "false", message: "댓글 폼을 읽지 못했습니다. 원문에서 수정해 주세요."};

    const gallery = postInfo.commentId ?? preData.gallery;
    const no = postInfo.commentNo ?? preData.id;
    const body = await csrfBody({
        t_vch2: "",
        t_vch2_chk: "",
        ...Object.fromEntries(postInfo.commentForm.fields.filter(([name]) => !["service_code", "gallery_no", "clickbutton"].includes(name))),
        service_code: code,
        c_gall_id: gallery,
        c_gall_no: no,
        id: gallery,
        no,
        mode: "com_modify",
        comment_no: commentNo,
        memo,
        rc_key: rcKey,
        // bwa는 디시가 앞선 실패 응답으로 주는 값이라 처음엔 비었다.
        bwa: "",
        "g-recaptcha-response": "",
        "g-recaptcha-token": grecaptchaToken || undefined,
        ...turnstile
    });
    return submitResult(await ajax.post(urls.comments_submit, {body, headers: {fcmToken: await fcmToken()}}).text());
};
