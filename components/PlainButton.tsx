import { cn } from "cn";
import { type JSX } from "preact";

/** 수천 번 그리는 자리(목록 줄, 댓글, 디시콘 칸)에 쓰는 밋밋한 단추: 포커스 링과 type만 정하고 속성은 그대로 흘려보냅니다. */
export function PlainButton({ className, ...props }: JSX.IntrinsicElements["button"]) {
    return (
        <button type="button" {...props}
                className={cn("cursor-pointer rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50", className)}/>
    );
}
