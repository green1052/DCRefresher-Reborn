import {ClipboardCopy, Smartphone} from "lucide-preact";
import { useCallback, useId, useMemo, useRef, useState } from "preact/hooks";

import {ColorInput} from "@/components/ColorInput";
import {DialogActions, DialogHeader, DialogTitle, ModalDialog, SubmitForm} from "@/components/dialogs";
import {MEMO_TYPE_NAMES, MEMO_TYPES} from "@/core/storage/items";

import type {MemoEntry, MemoType} from "@/core/storage/types";
import {normalizeMemoMap, ownMemo, randomColor, useMemosStore} from "@/stores/memos";
import {SAVE_FAILED} from "@/utils/error";

import {ImportDialog} from "../shared/ImportDialog";
import {ListRow, ListTabs} from "../lists/ListTabs";
import {notify} from "../optionsStore";
import {copyText} from "@/stores/ui";
import {RefresherSelect} from "../shared/RefresherSelect";
import {TextField} from "../shared/TextField";

/** 공앱(디시인사이드 모바일 앱) 메모 한 줄: "아이디-메모". 아이디 자리가 앞 두 자리 IP(123.45)면 IP 메모입니다. */
const APP_IP = /^\d{1,3}\.\d{1,3}$/;

type AppMemos = Record<"UID" | "IP", Record<string, string>>;

/** 공앱 메모 글 → 대상별 메모 글. 형식이 아닌 줄(빈 줄, "-"가 없거나 대상, 메모가 빈 줄)은 세어 돌려줍니다. */
const parseAppMemos = (text: string): {memos: AppMemos; skipped: number} => {
    // 아이디가 __proto__면 보통 객체에는 넣어도 조용히 사라집니다 (stores/memos.ts의 ownMemo와 같은 이유).
    const memos: AppMemos = {UID: Object.create(null) as Record<string, string>, IP: Object.create(null) as Record<string, string>};
    let skipped = 0;

    for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        // 메모에 "-"가 들어 있을 수 있어 첫 "-"에서만 나눕니다 (디시 아이디에는 "-"가 없습니다).
        const at = line.indexOf("-");
        const target = at < 0 ? "" : line.slice(0, at).trim();
        const memo = at < 0 ? "" : line.slice(at + 1).trim();
        if (!target || !memo) {
            skipped++;
            continue;
        }
        memos[APP_IP.test(target) ? "IP" : "UID"][target] = memo;
    }

    return {memos, skipped};
};

/** 리프레셔 메모 → 공앱 메모 글. 공앱은 아이디, IP 메모만 있어 닉네임 메모는 빼고 그 개수를 돌려줍니다. */
const formatAppMemos = (memos: Record<MemoType, Record<string, MemoEntry>>): {text: string; count: number; skipped: number} => {
    const lines = (["UID", "IP"] as const).flatMap((type) =>
        // 공앱은 한 줄에 메모 하나라 줄바꿈은 공백으로 바꿉니다.
        Object.entries(memos[type]).map(([target, entry]) => `${target}-${entry.text.replace(/\s*\n\s*/g, " ")}`));
    return {text: lines.join("\n"), count: lines.length, skipped: Object.keys(memos.NICK).length};
};

interface MemoFormState {
    type: MemoType;
    user: string;
    text: string;
    color: string;
    /** 비우면 모든 갤러리. */
    gallery: string;
}

const MemoFormDialog = ({
                            initial,
                            onClose,
                            onSubmit
                        }: {
    initial: MemoFormState;
    onClose: () => void;
    onSubmit: (state: MemoFormState) => Promise<void>;
}) => {
    const [state, setState] = useState<MemoFormState>(initial);
    const set = (patch: Partial<MemoFormState>): void => setState((prev) => ({...prev, ...patch}));
    const [error, setError] = useState("");
    const id = useId();
    const userInput = useRef<HTMLInputElement>(null);
    const textInput = useRef<HTMLInputElement>(null);

    const editing = Boolean(initial.user);

    const submit = async (): Promise<void> => {
        if (!state.user.trim()) {
            setError("메모 대상을 입력해 주세요.");
            return;
        }
        // 빈 메모를 저장하면 빈 "[]" 배지만 붙습니다.
        if (!state.text.trim()) {
            setError("메모를 입력해 주세요.");
            return;
        }
        // 추가로 기존 메모를 덮어쓰지 않게 합니다. 고치려면 목록에서 수정합니다.
        if (!editing && Object.hasOwn(useMemosStore.getState().memos[state.type], state.user.trim())) {
            setError("이미 메모가 있습니다.");
            return;
        }

        // 수정할 때는 기존 키를 그대로 씁니다. 앞뒤 공백이 있는 기존 키를 trim하면 새 항목으로 갈라집니다.
        try {
            await onSubmit(editing ? state : {...state, user: state.user.trim()});
        } catch {
            setError(SAVE_FAILED);
            return;
        }
        onClose();
    };

    return (
        // 추가할 때는 비어 있는 대상부터, 고칠 때는(대상이 막혀 있습니다) 메모부터 입력합니다.
        <ModalDialog onClose={onClose} focusOnOpen={editing ? textInput : userInput} className="sm:max-w-120">
            <DialogHeader>
                <DialogTitle>메모 {editing ? "수정" : "추가"}</DialogTitle>
            </DialogHeader>

            <SubmitForm onSubmit={submit}>
                <div className="flex w-full flex-col gap-7">
                    <div className="flex items-center justify-between">
                        <span className="text-sm font-medium leading-snug">종류</span>
                        <RefresherSelect
                            value={state.type}
                            disabled={editing}
                            onChange={(type) => set({type})}
                            options={MEMO_TYPE_NAMES}
                        />
                    </div>

                    {/* 입력 중에 trim하면 닉네임 가운데 공백을 칠 수 없으므로 저장할 때 trim합니다. */}
                    <TextField id={`${id}-user`} label="대상" placeholder="아이디, 닉네임 또는 IP" value={state.user}
                               inputRef={userInput} disabled={editing} onInput={(user) => set({user})}/>

                    <TextField id={`${id}-text`} label="메모" placeholder="메모를 입력해 주세요 (160자 제한)" value={state.text}
                               maxLength={160} inputRef={textInput} onInput={(text) => set({text})}/>

                    <TextField id={`${id}-gallery`} label="갤러리" placeholder="갤러리 ID (비우면 모든 갤러리)" value={state.gallery}
                               onInput={(gallery) => set({gallery: gallery.trim()})}/>

                    <div className="flex items-center justify-between">
                        <span className="text-sm font-medium leading-snug">색상</span>
                        <div className="flex items-center gap-2">
                            <ColorInput
                                value={state.color}
                                onInput={(ev) => set({color: ev.currentTarget.value})}
                            />
                            <button type="button" className="btn" onClick={() => set({color: randomColor()})}>
                                랜덤
                            </button>
                        </div>
                    </div>

                    {error && <p className="text-sm text-error">{error}</p>}
                </div>

                <DialogActions>
                    <button type="submit" className="btn btn-primary">{editing ? "수정" : "추가"}</button>
                </DialogActions>
            </SubmitForm>
        </ModalDialog>
    );
};

// 크롬 저장소는 객체 키를 정렬해 돌려주므로 추가 시각(added)으로 순서를 세웁니다.
const byAdded = (map: Record<string, MemoEntry>): [string, MemoEntry][] => Object.entries(map).sort(([, a], [, b]) => (a.added ?? 0) - (b.added ?? 0));

export function MemoTab() {
    const memos = useMemosStore((state) => state.memos);
    const setMemo = useMemosStore((state) => state.setMemo);
    const updateMemos = useMemosStore((state) => state.updateMemos);
    const sorted = useMemo(() => ({UID: byAdded(memos.UID), NICK: byAdded(memos.NICK), IP: byAdded(memos.IP)}), [memos]);

    // ListTabs의 거르기 메모는 이 셋의 참조가 바뀔 때만 다시 합니다 (BlockTab의 같은 자리 참고).
    const items = useCallback((type: MemoType): readonly [string, MemoEntry][] => sorted[type], [sorted]);
    const searchText = useCallback((item: [string, MemoEntry]): (string | undefined)[] => [item[0], item[1].text, item[1].gallery], []);
    const galleryOf = useCallback((item: [string, MemoEntry]): string | undefined => item[1].gallery, []);

    const [form, setForm] = useState<MemoFormState | null>(null);
    const [appImport, setAppImport] = useState(false);

    /** 공앱 메모를 합칩니다. 이미 있는 대상은 글만 바꾸고 색, 갤러리는 그대로 둡니다. */
    const importAppMemos = async (text: string): Promise<string | undefined> => {
        const {memos: parsed, skipped} = parseAppMemos(text);
        const count = Object.keys(parsed.UID).length + Object.keys(parsed.IP).length;
        if (count === 0) {
            notify("공앱 메모가 없습니다. 한 줄에 하나씩 아이디-메모 형식으로 붙여 넣어 주세요.");
            return;
        }
        try {
            for (const type of ["UID", "IP"] as const) {
                // 새 메모의 색은 밖에서 정합니다. updateMemos의 change는 두 번(스토어, 저장소 값) 불려, 안에서 고르면 저장 뒤 색이 한 번 바뀝니다.
                const incoming = Object.entries(parsed[type]).map(([target, text]) => [target, text, randomColor()] as const);
                const added = Date.now();
                await updateMemos(type, (current) => {
                    // 보통 객체면 대상이 __proto__인 메모가 대입에서 조용히 사라집니다 (parseAppMemos가 살려 온 값).
                    const merged = Object.assign(Object.create(null) as typeof current, current);
                    for (const [target, text, color] of incoming) {
                        merged[target] = {...(ownMemo(merged, target) ?? {color, added}), text};
                    }
                    return merged;
                });
            }
        } catch {
            notify(SAVE_FAILED);
            return;
        }
        return `공앱 메모 ${count}개를 가져왔습니다.${skipped ? ` (형식이 맞지 않는 ${skipped}줄은 건너뛰었습니다.)` : ""}`;
    };

    const copyAppMemos = async (): Promise<void> => {
        const {text, count, skipped} = formatAppMemos(memos);
        if (count === 0) {
            notify("공앱으로 옮길 아이디, IP 메모가 없습니다.");
            return;
        }
        await copyText(text, `공앱 형식으로 메모 ${count}개를 복사했습니다.${skipped ? ` 닉네임 메모 ${skipped}개는 공앱에 없는 종류라 뺐습니다.` : ""}`, "복사하지 못했습니다.");
    };

    const importMemos = async (parsed: Record<string, unknown>): Promise<{ valid: number; added: number }> => {
        // 유효한 메모 수를 셉니다. 차단 내보내기의 NICK/IP(배열)나 틀린 메모까지 세면 다른 데이터인데도 성공으로 알립니다.
        let valid = 0;
        let added = 0;
        for (const type of MEMO_TYPES) {
            const imported = normalizeMemoMap(parsed[type]);
            const size = Object.keys(imported).length;
            if (size === 0) continue;
            // 이미 있는 대상은 값을 덮기만 하므로 새로 들어가는 것만 셉니다.
            added += Object.keys(imported).filter((user) => ownMemo(useMemosStore.getState().memos[type], user) === undefined).length;
            await updateMemos(type, (current) => ({...current, ...imported}));
            valid += size;
        }
        return {valid, added};
    };

    return (
        <>
            <ListTabs
                types={MEMO_TYPES}
                names={MEMO_TYPE_NAMES}
                label="메모"
                columns={["대상", "메모"]}
                emptyText={(type) => `${MEMO_TYPE_NAMES[type]} 메모 없음`}
                exportData={() => memos}
                importData={importMemos}
                onClear={(type) => updateMemos(type, () => ({}))}
                onAdd={(type) => setForm({type, user: "", text: "", color: randomColor(), gallery: ""})}
                toolbar={() => (
                    <div className="flex flex-wrap gap-2">
                        <button type="button" className="btn" onClick={() => setAppImport(true)}>
                            <Smartphone className="size-4"/> 공앱 메모 가져오기
                        </button>
                        <button type="button" className="btn" onClick={() => void copyAppMemos()}>
                            <ClipboardCopy className="size-4"/> 공앱 형식으로 복사
                        </button>
                    </div>
                )}
                items={items}
                searchText={searchText}
                galleryOf={galleryOf}
                onRemoveMany={(type, removed) => {
                    const users = new Set(removed.map(([user]) => user));
                    return updateMemos(type, (current) => Object.fromEntries(Object.entries(current).filter(([user]) => !users.has(user))));
                }}
                itemKey={([user]) => user}
                onRestore={(type, restore) => updateMemos(type, (current) => Object.fromEntries(restore(Object.entries(current))))}
                row={(type, [user, entry], remove) => (
                    <ListRow
                        key={user}
                        head={
                            // 편집 버튼 안에 들어가므로 div 대신 span으로 그립니다.
                            <span className="flex items-center gap-2">
                                {/* background 축약은 가져온 메모의 url(...)을 배경 이미지로 불러옵니다. 색 속성만 씁니다. */}
                                <span className="size-2.5 shrink-0 rounded-full" style={{backgroundColor: entry.color}}/>
                                <span className="font-medium">{user}</span>
                                {entry.gallery && <span className="badge">{entry.gallery}</span>}
                            </span>
                        }
                        label={user}
                        info={<span className="text-base-content/60">{entry.text}</span>}
                        onEdit={() => setForm({type, user, text: entry.text, color: entry.color, gallery: entry.gallery ?? ""})}
                        onRemove={remove}
                    />
                )}
            />

            {appImport && (
                <ImportDialog
                    title="공앱 메모 가져오기"
                    desc={<>공앱에서 복사한 메모를 붙여 넣어 주세요. 한 줄에 하나씩 <code>아이디-메모</code> 형식이고, 아이디 자리가 IP(예: <code>123.45</code>)면 IP 메모로 넣습니다.</>}
                    placeholder="아이디-메모"
                    fromFile={false}
                    onClose={() => setAppImport(false)}
                    onSubmit={importAppMemos}
                />
            )}

            {form && (
                <MemoFormDialog
                    initial={form}
                    onClose={() => setForm(null)}
                    onSubmit={(next) => setMemo(next.type, next.user, {text: next.text.trim(), color: next.color, gallery: next.gallery || undefined})}
                />
            )}
        </>
    );
}
