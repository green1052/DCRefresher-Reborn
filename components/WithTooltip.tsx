import { cloneElement, type ComponentProps, type VNode as ReactElement, type ComponentChild as ReactNode } from "preact";

import {cn} from "cn";

const SIDE = {top: "", left: "tooltip-left"} as const;

// 수천 개를 그리는 목록 줄, 댓글에는 느려지므로 브라우저 기본(title)을 씁니다.
export const WithTooltip = ({tip, side = "top", trigger, children}: {
    tip: string;
    side?: keyof typeof SIDE;
    trigger: ReactElement;
    children: ReactNode;
}) => (
    // inline-flex: inline-block이면 안의 단추 아래로 줄 간격(strut)이 붙어 제목 줄 높이가 커집니다.
    <span className={cn("tooltip inline-flex", SIDE[side])} data-tip={tip}>
        {cloneElement(trigger, undefined, children)}
    </span>
);

const VARIANT = {
    default: "btn-primary",
    destructive: "btn-error btn-soft",
    secondary: "",
    ghost: "btn-ghost",
} as const;

const SIZE = {
    default: "",
    icon: "btn-square",
    "icon-xs": "btn-square btn-xs",
} as const;

export const TooltipButton = ({tip, side, variant = "default", size = "default", className, children, ...props}: Omit<ComponentProps<"button">, "children"> & {
    tip: string;
    side?: keyof typeof SIDE;
    variant?: keyof typeof VARIANT;
    size?: keyof typeof SIZE;
    children?: ReactNode;
}) => (
    <WithTooltip tip={tip} side={side} trigger={
        <button type="button" className={cn("btn", VARIANT[variant], SIZE[size], className)} {...props}/>
    }>
        {children}
    </WithTooltip>
);
