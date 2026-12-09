import { useCallback, useState } from "preact/hooks";

import {Info} from "lucide-preact";

import {TooltipButton} from "@/components/WithTooltip";
import {pinDefaultMode} from "@/core/settings-transfer";
import {BLOCK_TYPES, DETECT_MODE_NAMES, TYPE_NAMES} from "@/core/storage/items";
import type {BlockEntry, BlockType} from "@/core/storage/types";
import {type BlockInputFields, blockKey, composeExtra, normalizeBlockList, normalizeDefaults} from "@/core/block-list";
import {blockLabel, useBlocksStore} from "@/stores/blocks";
import {SAVE_FAILED} from "@/utils/error";

import {BlockDialog, DETECT_MODE_DESCRIPTIONS} from "./BlockDialog";

import {ListRow, ListTabs} from "../lists/ListTabs";
import {notify} from "../optionsStore";
import {RefresherSelect} from "../shared/RefresherSelect";

// 묶음 정규식("^(a|b...)$", 접두사를 묶은 "^(?:앞부분(?:a|b...))$")이면 첫 코드의 이미지를 씁니다. escape의 \xhh는 되돌립니다.
const dcconImage = (entry: BlockEntry): string => {
    const unhex = (code: string) => code.replace(/^\\x([0-9a-f]{2})/, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    let code = entry.content;
    if (entry.isRegex) {
        const plain = entry.content.match(/^\^\(((?:\\x[0-9a-f]{2})?\w+)[|)]/);
        const factored = entry.content.match(/^\^\(\?:((?:\\x[0-9a-f]{2})?\w+)\(\?:((?:\\x[0-9a-f]{2})?\w+)\|/);
        const first = plain?.[1] ?? (factored ? unhex(factored[1]!) + unhex(factored[2]!) : undefined);
        if (first !== undefined) code = unhex(first);
    }
    return `https://image.dcinside.com/dccon.php?no=${code}`;
};

const entryInfo = (entry: BlockEntry): string => [composeExtra(entry), entry.extra].filter(Boolean).join(", ") || "-";

export function BlockTab() {
    const entries = useBlocksStore((state) => state.entries);
    const defaults = useBlocksStore((state) => state.defaults);
    const addEntry = useBlocksStore((state) => state.addEntry);
    const updateEntry = useBlocksStore((state) => state.updateEntry);
    const updateEntries = useBlocksStore((state) => state.updateEntries);
    const setDefault = useBlocksStore((state) => state.setDefault);
    const addEntries = useBlocksStore((state) => state.addEntries);

    // ListTabs의 거르기 메모는 이 셋의 참조가 바뀔 때만 다시 합니다 (인라인이면 다른 다시 그림에도 수천 항목을 다시 훑습니다).
    const items = useCallback((type: BlockType): readonly BlockEntry[] => entries[type], [entries]);
    const searchText = useCallback((entry: BlockEntry): (string | undefined)[] => [entry.content, entry.gallery, entry.extra], []);
    const galleryOf = useCallback((entry: BlockEntry): string | undefined => entry.gallery, []);

    const [dialog, setDialog] = useState<{ type: BlockType; initial: BlockEntry | null } | null>(null);

    const importBlocks = async (parsed: Record<string, unknown>): Promise<{ valid: number; added: number }> => {
        // '기본값' 모드 항목은 내보낸 기기의 기본 모드로 검사됐습니다 - 다르면 그 모드를 적어 방식을 지킵니다.
        const source = normalizeDefaults(parsed.defaults);
        let valid = 0;
        let added = 0;
        for (const type of BLOCK_TYPES) {
            const list = normalizeBlockList(parsed[type]);
            if (list.length === 0) continue;
            // 이미 있는 항목은 값을 바꾸기만 하므로 새로 들어가는 것만 셉니다.
            const existing = new Set(useBlocksStore.getState().entries[type].map((entry) => blockKey(entry)));
            added += list.filter((fields) => !existing.has(blockKey(fields))).length;
            await addEntries(type, pinDefaultMode(list, source[type], defaults[type]));
            valid += list.length;
        }
        return {valid, added};
    };

    const handleSubmit = async (fields: BlockInputFields): Promise<void> => {
        if (!dialog) return;

        if (dialog.initial) await updateEntry(dialog.type, dialog.initial.id, fields);
        else await addEntry(dialog.type, fields);

        setDialog(null);
    };

    return (
        <>
            <ListTabs
                types={BLOCK_TYPES}
                names={TYPE_NAMES}
                label="차단 목록"
                columns={["항목", "정보"]}
                emptyText={(type) => `차단된 ${TYPE_NAMES[type]} 없음`}
                exportData={() => ({...entries, defaults})}
                importData={importBlocks}
                onClear={(type) => updateEntries(type, () => [])}
                onAdd={(type) => setDialog({type, initial: null})}
                toolbar={(type) => (
                    <div className="flex items-center gap-2">
                        <span className="text-base-content/60 whitespace-nowrap">기본 모드</span>
                        <RefresherSelect
                            value={defaults[type]}
                            onChange={(next) => void setDefault(type, next).catch(() => notify(SAVE_FAILED))}
                            options={DETECT_MODE_NAMES}
                        />
                        {/* 모드를 '기본값'으로 둔 항목이 따르는 모드라, 불일치, 불포함으로 바꾸면 그 항목들이 곧바로 허용 목록이 됩니다. */}
                        <TooltipButton tip={DETECT_MODE_DESCRIPTIONS[defaults[type]]} variant="ghost" size="icon-xs">
                            <Info className="size-3.5"/>
                        </TooltipButton>
                    </div>
                )}
                items={items}
                // 디시콘은 content가 코드라 이름(extra)으로도 찾을 수 있게 넣습니다.
                searchText={searchText}
                galleryOf={galleryOf}
                onRemoveMany={(type, removed) => {
                    const removedIds = new Set(removed.map((entry) => entry.id));
                    return updateEntries(type, (current) => current.filter((entry) => !removedIds.has(entry.id)));
                }}
                // 같은 content+gallery는 한 항목이라, 지운 뒤 같은 것을 다시 추가했으면 되돌리기가 겹쳐 넣지 않습니다.
                itemKey={blockKey}
                onRestore={updateEntries}
                row={(type, entry, remove) => (
                    <ListRow
                        key={entry.id}
                        head={type === "DCCON" ? (
                            <img src={dcconImage(entry)} alt={entry.extra || entry.content} loading="lazy" decoding="async"
                                 className="block h-10"/>
                        ) : (
                            <span className="font-medium">{entry.content}</span>
                        )}
                        label={blockLabel(entry)}
                        info={<span className="text-base-content/60">{entryInfo(entry)}</span>}
                        onEdit={() => setDialog({type, initial: entry})}
                        onRemove={remove}
                    />
                )}
            />

            {dialog && (
                <BlockDialog
                    type={dialog.type}
                    initial={dialog.initial}
                    onClose={() => setDialog(null)}
                    onSubmit={handleSubmit}
                />
            )}
        </>
    );
}
