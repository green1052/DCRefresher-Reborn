import {Component, createElement} from "preact";
import type {ComponentChild, ComponentType} from "preact";
import {useLayoutEffect, useState} from "preact/hooks";
import {createStore} from "zustand/vanilla";
import type {StoreApi} from "zustand/vanilla";

/**
 * preact/hooks에는 없는 useSyncExternalStore. react 판과 같은 의미로 - 저장한 값과 알림에 다시 읽은 값이 다를 때만 다시 그립니다.
 * 값 비교가 있으므로 관련 없는 스토어 변경이 이 컴포넌트를 다시 그리지 않고, 선택자가 새 객체를 돌려줘도 루프에 빠지지 않습니다.
 * 렌더링 중 값은 다시 읽지 않습니다 - 마운트 때의 선택자가 알림마다 계속 쓰이므로 선택자는 props를 잡으면 안 됩니다.
 */
export function useSyncExternalStore<T>(subscribe: (onStoreChange: () => void) => () => void, getSnapshot: () => T): T {
    const [snapshot, setSnapshot] = useState(getSnapshot);
    // paint 뒤에 구독하는 useEffect 대신 레이아웃 시점에 걸어 첫 화면이 옛 값을 그리지 않습니다.
    useLayoutEffect(() => {
        const notify = (): void => setSnapshot((previous) => {
            const next = getSnapshot();
            return Object.is(previous, next) ? previous : next;
        });
        // 렌더링과 이펙트 사이에 스토어가 바뀌었을 수 있으니 마운트 때도 한 번 잽니다.
        notify();
        return subscribe(notify);
    }, [subscribe]);
    return snapshot;
}

/** zustand의 react 바인딩(useSyncExternalStore 사용)을 preact용으로 대신한 useStore. vanilla 스토어를 직접 받습니다. */
export function useStore<T>(store: StoreApi<T>): T;
export function useStore<T, U>(store: StoreApi<T>, selector: (state: T) => U): U;
export function useStore<T, U>(store: StoreApi<T>, selector?: (state: T) => U): U {
    const select = (selector ?? ((state: T) => state)) as (state: T) => U;
    return useSyncExternalStore(store.subscribe, () => select(store.getState()));
}

interface StoreHook<T> extends StoreApi<T> {
    (): T;
    <U>(selector: (state: T) => U): U;
}

/** zustand create의 preact 판 - 돌려진 훅에 getState/setState/subscribe가 붙어 명령형 호출부가 그대로 작동합니다. */
export const create = <T>(initializer: (set: StoreApi<T>["setState"], get: StoreApi<T>["getState"], api: StoreApi<T>) => T): StoreHook<T> => {
    const store = createStore(initializer);
    const hook = (<U,>(selector?: (state: T) => U): U => useStore(store, selector as (state: T) => U)) as StoreHook<T>;
    hook.getState = store.getState;
    hook.setState = store.setState;
    hook.subscribe = store.subscribe;
    hook.getInitialState = store.getInitialState;
    return hook;
};

const shallowDiffers = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => {
    for (const key in a) if (!(key in b)) return true;
    for (const key in b) if (a[key] !== b[key]) return true;
    return false;
};

/** preact 코어에는 memo가 없어 preact/compat의 구현을 가져왔습니다 - props가 얕게 같으면 다시 그리지 않습니다. */
export function memo<P>(component: (props: P) => ComponentChild, comparer?: (prev: P, next: P) => boolean): ComponentType<P> {
    class Memoed extends Component<P> {
        static override displayName = `memo(${(component as {name?: string}).name ?? "anonymous"})`;
        override shouldComponentUpdate(nextProps: P): boolean {
            return comparer ? !comparer(this.props, nextProps) : shallowDiffers(this.props as Record<string, unknown>, nextProps as Record<string, unknown>);
        }

        override render(): ComponentChild {
            return createElement(component, this.props);
        }
    }
    return Memoed as ComponentType<P>;
}
