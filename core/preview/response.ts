import {csrfBody} from "@/core/http/cookie";
import {galltypeOf} from "@/core/http/urls";

/** 모든 요청에 붙는 CSRF 토큰, 갤러리 종류 뒤에 fields를 붙입니다 (formBody 규칙). */
export const dcBody = (link: string, fields: Parameters<typeof csrfBody>[0]): Promise<URLSearchParams> =>
    csrfBody({_GALLTYPE_: galltypeOf(link), ...fields});

/** 'result||message||detail' 텍스트 응답. 댓글 작성, 삭제, 추천, JSON이 아닌 관리 응답이 이 모양입니다. */
export interface SubmitResult {
    result: string;
    message?: string;
    /** 'false||captcha||v3'의 v3, 'false||nomember||메시지'의 메시지. */
    detail?: string;
}

export const submitResult = (response: string): SubmitResult => {
    const text = response.trim();
    // 로그인이 풀렸거나 오류 페이지면 HTML이 옵니다. 인라인 스크립트의 ||로 나누면 조각이 안내 문구가 됩니다.
    if (text.startsWith("<")) return {result: text};
    const [result, message, detail] = text.split("||");

    return {result: result ?? "", message, detail};
};

/** 'false||nomember||메시지'면 문구는 세 번째 칸입니다. */
export const resultMessage = ({message, detail}: SubmitResult): string | undefined => (message === "nomember" ? detail : message) || undefined;
