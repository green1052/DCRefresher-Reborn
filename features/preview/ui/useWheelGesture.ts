import { useRef, useState } from "preact/hooks";
import { type TargetedWheelEvent as WheelEvent } from "preact";

/** 휠 이벤트 사이가 이보다 벌어지면 새 동작으로 봅니다(ms). 관성 스크롤은 이보다 촘촘하게 이어집니다. */
const WHEEL_GESTURE_GAP = 250;

/** 스크롤 칸이 그 방향(1 아래, -1 위)으로 더 굴러가는지. 아래쪽은 배율에 따른 소수점 오차로 2px 여유를 둡니다. */
const canScroll = (el: Element, dir: number): boolean => (dir > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 2 : el.scrollTop > 0);

/**
 * 스크롤 끝에서 새로 한 번 더 굴리면 이전/다음 글로 넘어갑니다 (Frame의 스크롤 칸) - 끝에 닿은 그 동작으로 넘기면 트랙패드 관성에 글이 연달아 넘어갑니다.
 * 끝에 닿으면 안내를 띄웁니다. hint.key가 지금 연 창(signalId)일 때만 보이고, canGo가 그 방향에 넘어갈 글이 없다고 하면(목록 처음, 끝) 띄우지 않습니다.
 */
export const useWheelGesture = (key: string, goToAdjacent: (dir: number) => void, canGo: (dir: number) => boolean, enabled: boolean) => {
    const wheel = useRef({last: 0, armed: 0, key: "", settling: false, missed: 0});
    const [hint, setHint] = useState({dir: 0, key: ""});

    const skipOnWheel = (dir: number, timeStamp: number, atEdge: boolean): void => {
        const state = wheel.current;
        // 앞서 연 창(다른 글이거나, 닫았다 다시 연 같은 글)에서 끝에 닿아 둔 상태는 버립니다.
        if (state.key !== key) {
            state.key = key;
            state.armed = 0;
            state.missed = 0;
        }
        const newGesture = timeStamp - state.last > WHEEL_GESTURE_GAP;
        state.last = timeStamp;
        // 새 동작에서는 목록이 바뀌었을 수 있으니 넘어갈 글이 없던 방향을 다시 봅니다.
        if (newGesture) state.missed = 0;

        // 넘기게 한 동작(관성 포함)이 새 글에서 이어지면 무시합니다. 새 글은 맨 위에서 열려, 위로 넘기면 곧바로 끝에 닿은 것으로 잡힙니다.
        if (state.settling) {
            if (!newGesture) return;
            state.settling = false;
        }

        let armed = 0;
        if (atEdge && newGesture && state.armed === dir) {
            state.settling = true;
            goToAdjacent(dir);
        }
        // 끝에 닿은 방향을 기억해 두고 다음 동작을 기다립니다. 넘어갈 글이 없으면 기다리지 않습니다.
        // canGo는 목록 행 전체를 훑으므로 동작마다, 그 방향에 글이 있다고 볼 때까지 한 번만 봅니다. 관성 틱마다 다시 보면 초당
        // 수십 번 훑습니다. 그사이 목록이 바뀌어 글이 없어져도 안내만 남을 뿐 넘어가지 않습니다(goToAdjacent가 알아서 걸릅니다).
        else if (atEdge) {
            if (state.armed === dir) armed = dir;
            else if (state.missed !== dir) {
                if (canGo(dir)) armed = dir;
                else state.missed = dir;
            }
        }

        if (armed !== state.armed) setHint({dir: armed, key});
        state.armed = armed;
    };

    const onWheel = (ev: WheelEvent<HTMLDivElement>): void => {
        if (!enabled || ev.deltaY === 0 || ev.ctrlKey || ev.shiftKey) return;

        const box = ev.currentTarget;
        const target = ev.target;
        // 스크롤 칸 DOM 안에서 난 휠만 봅니다. preact는 포털로 뜬 창(디시콘 등)의 이벤트도 컴포넌트 트리로 올리므로 이 검사로 걸러 냅니다.
        if (!(target instanceof Element) || !box.contains(target)) return;

        const dir = ev.deltaY > 0 ? 1 : -1;
        // 창이 아직 굴러가면 끝이 아닙니다. 끝일 때만 안쪽 스크롤 칸(댓글 입력칸 등)을 보아, 그쪽이 굴러가면 끝으로 치지 않습니다.
        // 읽는 동안 휠마다 조상을 getComputedStyle로 훑지 않으려는 순서입니다.
        let atEdge = !canScroll(box, dir);
        for (let el: Element | null = target; atEdge && el && el !== box; el = el.parentElement) {
            if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY) && canScroll(el, dir)) atEdge = false;
        }
        skipOnWheel(dir, ev.timeStamp, atEdge);
    };

    return {onWheel, hint};
};
