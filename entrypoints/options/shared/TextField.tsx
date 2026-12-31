import type { Ref } from "preact";

/** 이름표가 붙은 한 줄 입력칸 - 추가/수정 창의 필드 모양을 하나로 모읍니다. */
export function TextField({id, label, value, onInput, placeholder, maxLength, disabled, inputRef}: {
    id: string;
    label: string;
    value: string;
    onInput: (value: string) => void;
    placeholder?: string;
    maxLength?: number;
    disabled?: boolean;
    inputRef?: Ref<HTMLInputElement>;
}) {
    return (
        <div className="flex w-full flex-col gap-3">
            <label htmlFor={id} className="text-sm font-medium leading-snug">{label}</label>
            <input id={id} className="input w-full" placeholder={placeholder} value={value} maxLength={maxLength}
                   disabled={disabled} ref={inputRef} onInput={(ev) => onInput(ev.currentTarget.value)}/>
        </div>
    );
}
