/** 배열이 아닌 객체인지. 저장값, JSON처럼 모양을 모르는 값의 속성을 unknown으로 읽게 좁힌다. */
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

// 타입이 붙은 Object, Array 도우미. 내장 함수는 키를 string으로 넓히거나 includes가 타입을 좁히지 않는다.

/** 객체의 문자열 키 (심볼 제외, 숫자 키는 문자열로). */
type ObjectKeys<T extends object> = `${Exclude<keyof T, symbol>}`;

/** 키를 넓히지 않는 Object.keys. */
export const objectKeys = <T extends object>(value: T): ObjectKeys<T>[] => Object.keys(value) as ObjectKeys<T>[];

/** 키, 값 타입을 지키는 Object.entries. 선택 속성의 값은 undefined일 수 있다 (값이 undefined인 키도 entries에 나온다). */
export const objectEntries = <T extends object>(value: T): [ObjectKeys<T>, T[Extract<keyof T, string | number>]][] =>
    Object.entries(value) as [ObjectKeys<T>, T[Extract<keyof T, string | number>]][];

/** 키 타입을 지키는 Object.fromEntries. 개수를 모르는 배열에서 만들면 빠진 키가 있을 수 있어 선택 속성이다. */
export const objectFromEntries = <K extends PropertyKey, V>(entries: Iterable<readonly [K, V]>): Partial<Record<K, V>> =>
    Object.fromEntries(entries) as Partial<Record<K, V>>;

/** 배열에 있으면 그 원소 타입으로 좁히는 Array#includes. */
export const arrayIncludes = <T extends U, U>(array: readonly T[], item: U): item is T => array.includes(item as T);

/** 비동기 초기화를 한 번만 실행. 실패하면 비워 다시 시도한다. */
export const once = <A extends unknown[], T>(run: (...args: A) => Promise<T>): ((...args: A) => Promise<T>) => {
    let pending: Promise<T> | null = null;
    return (...args) => (pending ??= run(...args).catch((e: unknown) => {
        pending = null;
        throw e;
    }));
};

/** SHA-256 (16진수 소문자). 클라우드 백업의 무결성 확인과 목록 변경 검사가 쓴다. */
export const sha256 = async (data: BufferSource): Promise<string> =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", data)).toHex();

/** 빠른 53비트 해시(cyrb53). 암호용 아님 - 동기 비교용. */
export const hash53 = (text: string): number => {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let index = 0; index < text.length; index++) {
        const code = text.charCodeAt(index);
        h1 = Math.imul(h1 ^ code, 2654435761);
        h2 = Math.imul(h2 ^ code, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
};

/** 두 번 누르기 확인. 같은 key를 창(ms) 안에 다시 부르면 true이고 처음부터 다시 센다(다른 key는 이전 것을 무효로 한다). */
export const createDoublePress = (windowMs: number) => {
    let armed: { key: string; at: number } | null = null;

    return (key: string): boolean => {
        const now = Date.now();
        if (armed?.key === key && now - armed.at < windowMs) {
            armed = null;
            return true;
        }
        armed = {key, at: now};
        return false;
    };
};
