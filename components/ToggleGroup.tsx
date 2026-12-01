import { cn } from "cn";

/** 누른 항목을 진하게 표시하는 한 줄 고르기 단추 묶음(join). */
export function ToggleGroup<T extends string>({label, values, names, value, onSelect, className}: {
    label: string;
    values: readonly T[];
    names: Record<T, string>;
    value: T;
    onSelect: (value: T) => void;
    className?: string;
}) {
    return (
        <div role="group" aria-label={label} className="join">
            {values.map((item) => (
                <button key={item} type="button" aria-pressed={value === item}
                        className={cn("btn btn-outline join-item", className, value === item && "btn-active")}
                        onClick={() => onSelect(item)}>
                    {names[item]}
                </button>
            ))}
        </div>
    );
}
