import ky, {type KyInstance} from "ky";

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** 파이어폭스 콘텐츠 스크립트의 fetch는 Origin/Referer가 빠지므로(#67) 페이지의 content.fetch를 씁니다. */
const pageWindow = (globalThis as { content?: { fetch: Fetch } }).content;
const baseFetch: Fetch = pageWindow
    ? (input, init) => new Promise((resolve, reject) => {
        pageWindow.fetch(input, init).then(resolve, reject);
    })
    : globalThis.fetch.bind(globalThis);

/** 요청 하나의 기본 제한. 멈춘 요청은 대기·캐시(갤로그 비율, DB 갱신)를 함께 멈추니 기본으로 둡니다. 더 걸리는 받기(DB)는 호출에서 늘립니다. */
export const REQUEST_TIMEOUT = 30_000;

export const http: KyInstance = ky.create({
    timeout: REQUEST_TIMEOUT,
    fetch: baseFetch,
    retry: 0
});

/** null, undefined, false 필드는 뺍니다 (URLSearchParams는 undefined를 글자로 넣습니다). */
export const formBody = (fields: Record<string, string | null | undefined | false>): URLSearchParams =>
    new URLSearchParams(Object.entries(fields).filter((entry): entry is [string, string] => typeof entry[1] === "string"));

export const ajax: KyInstance = http.extend({headers: {"X-Requested-With": "XMLHttpRequest"}});
