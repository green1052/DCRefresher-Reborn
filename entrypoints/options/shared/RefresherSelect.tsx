interface RefresherSelectProps<T extends string> {
    value: T;
    options: Record<T, string>;
    disabled?: boolean;
    onChange: (value: T) => void;
}

export const RefresherSelect = <T extends string>({value, options, disabled, onChange}: RefresherSelectProps<T>) => (
    <select
        className="select min-w-35"
        disabled={disabled}
        value={value}
        // 목록이 바뀌어 지금 값이 빠지면 브라우저가 첫 항목을 보여 주기만 하고 onChange는 오지 않습니다.
        onChange={(ev) => onChange(ev.currentTarget.value as T)}
    >
        {Object.entries<string>(options).map(([key, label]) => (
            <option key={key} value={key}>{label}</option>
        ))}
    </select>
);
