import {Ban, type LucideIcon, NotebookPen, Puzzle, Settings} from "lucide-preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { type ComponentChild as ReactNode } from "preact";

import {type PageAction, type PageState, sendMessage} from "@/core/messaging/protocol";
import {backupStorage} from "@/core/storage/items";
import features from "@/features/meta";
import {initBlocksStore, useBlocksStore} from "@/stores/blocks";
import {initMemosStore, useMemosStore} from "@/stores/memos";
import {ExtensionPageVars, initModulesStore, useModulesStore} from "@/stores/modules";

const LOGO_URL = browser.runtime.getURL("/icons/48.png");
const VERSION = browser.runtime.getManifest().version;

interface Page {
    tabId: number;
    gallery: string;
    /** 콘텐츠 스크립트가 없는 탭(설치 전에 열린 탭 등)이면 null. */
    state: PageState | null;
}

/** 활성 탭이 디시 갤러리면 탭과 갤러리 id - tabs 권한이 없어 url은 디시 탭에서만 보인다. */
const findPage = async (): Promise<Page | null> => {
    const [tab] = await browser.tabs.query({active: true, currentWindow: true});
    const url = tab?.url ? URL.parse(tab.url) : null;
    const gallery = url?.hostname === "gall.dcinside.com" ? url.searchParams.get("id") : null;
    if (tab?.id === undefined || !gallery) return null;

    const state = await sendMessage("refresher:pageState", undefined, tab.id).catch(() => null);
    return {tabId: tab.id, gallery, state};
};

// openOptionsPage는 이미 열린 옵션 탭이 있으면 그 탭으로 간다.
const openOptions = async (): Promise<void> => {
    await browser.runtime.openOptionsPage();
    window.close();
};

/** 토글 아이콘(컴포넌트)은 메시지로 보낼 수 없어 팝업이 모듈 아이콘(features/<id>/icons.ts의 toggles)에서 찾는다. */
const toggleIcon = ({module, id}: PageAction): LucideIcon =>
    features.find((feature) => feature.id === module)?.icons.toggles?.[id] ?? Puzzle;

/** 토글 이름. 콘텐츠 번들에 두지 않으려고 팝업이 모듈 표시 문구(features/<id>/labels.ts의 toggles)에서 찾는다. */
const toggleLabel = ({module, id}: PageAction): string =>
    features.find((feature) => feature.id === module)?.labels.toggles?.[id] ?? id;

const SectionTitle = ({children, aside}: { children: ReactNode; aside?: ReactNode }) => (
    <div className="mb-2 flex items-center justify-between px-1">
        <span className="text-xs font-bold text-base-content/60">{children}</span>
        {aside}
    </div>
);

const ToggleRow = ({icon: Icon, label, desc, checked, onChange}: {
    icon: LucideIcon;
    label: string;
    desc: string;
    checked: boolean;
    onChange: () => void;
}) => (
    <label className="flex cursor-pointer items-center gap-2.5">
        <span className={`flex size-8 shrink-0 items-center justify-center rounded-selector transition-colors ${checked ? "bg-primary/15 text-primary" : "bg-base-200 text-base-content/70"}`}>
            <Icon size={15}/>
        </span>
        <span className="min-w-0 grow">
            <span className="block text-sm leading-tight font-medium">{label}</span>
            <span className="block text-xs leading-tight text-base-content/60">{desc}</span>
        </span>
        <input type="checkbox" role="switch" className="toggle toggle-sm" checked={checked} onChange={() => onChange()}/>
    </label>
);

/** toggled: 팝업에서 모듈 on/off를 저장한 횟수. 0이면 처음 물은 상태(initial) 그대로다. */
function PageSection({tabId, gallery, state: initial, toggled}: Page & { toggled: number }) {
    const blocks = useBlocksStore((state) => state.entries);
    const memos = useMemosStore((state) => state.memos);
    const [state, setState] = useState(initial);

    // 모듈을 끄면 탭의 모듈도 멈추므로 저장 뒤에 다시 묻는다 - 늦게 온 이전 응답은 버린다.
    useEffect(() => {
        if (toggled === 0) return;
        let current = true;
        sendMessage("refresher:pageState", undefined, tabId).then(
            (next) => {
                if (current) setState(next);
            },
            () => {
                if (current) setState(null);
            }
        );
        return () => {
            current = false;
        };
    }, [tabId, toggled]);

    // 위 효과와 같이 늦게 온 이전 응답은 버린다. 빠르게 두 번 누르면 먼저 보낸 응답이 나중에 올 수 있다.
    const latest = useRef(0);
    const act = (action: PageAction): void => {
        const id = ++latest.current;
        const apply = (next: PageState | null): void => void (latest.current === id && setState(next));
        void sendMessage("refresher:pageAction", action, tabId).then(apply, () => apply(null));
    };

    const visible = (entry: { gallery?: string }): boolean => !entry.gallery || entry.gallery === gallery;
    const blockCount = Object.values(blocks).flat().filter(visible).length;
    const memoCount = Object.values(memos).flatMap((map) => Object.values(map)).filter(visible).length;
    const failed = features.filter((feature) => state?.failed.includes(feature.id)).map((feature) => feature.name);

    return (
        <div>
            <SectionTitle aside={
                <div className="flex gap-1">
                    <span className="badge badge-sm gap-1"><Ban size={12}/> 차단 {blockCount}</span>
                    <span className="badge badge-sm gap-1"><NotebookPen size={12}/> 메모 {memoCount}</span>
                </div>
            }>
                현재 페이지
            </SectionTitle>

            {state === null && <p className="text-center text-xs text-base-content/60">페이지를 새로고침하면 이 페이지 설정이 나옵니다.</p>}
            {/* 켜져 있는데 setup이 던진 모듈. 모듈 타일은 켜짐으로만 보여 왜 안 되는지 알 수 없다. */}
            {failed.length > 0 && (
                <p className="mb-2 text-center text-xs text-error" role="alert">
                    이 페이지에서 시작하지 못한 모듈: {failed.join(", ")}. 페이지를 새로고침해 보세요.
                </p>
            )}
            {state?.toggles.length === 0 && <p className="text-center text-xs text-base-content/60">이 페이지에서 바꿀 수 있는 설정이 없습니다.</p>}
            {state && state.toggles.length > 0 && (
                <div className="card card-border">
                    <div className="card-body gap-3 p-3">
                        {state.toggles.map((toggle) => (
                            <ToggleRow key={`${toggle.module}:${toggle.id}`} icon={toggleIcon(toggle)} label={toggleLabel(toggle)} desc={toggle.desc}
                                       checked={toggle.on} onChange={() => act({module: toggle.module, id: toggle.id})}/>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

function ModulesSection({onToggled}: { onToggled: () => void }) {
    const enables = useModulesStore((state) => state.enables);
    const toggle = useModulesStore((state) => state.toggle);
    const [failed, setFailed] = useState(false);
    const on = features.filter((feature) => enables[feature.id]).length;

    return (
        <div>
            <SectionTitle aside={<span className="text-xs text-base-content/60">{on}/{features.length} 켜짐</span>}>모듈</SectionTitle>
            <div className="grid grid-cols-2 gap-2">
                {features.map((feature) => {
                    const enabled = enables[feature.id] === true;
                    const Icon = feature.icons.module;

                    return (
                        <button key={feature.id} type="button"
                                className={`btn btn-outline btn-sm min-w-0 justify-start font-normal ${enabled ? "btn-active" : ""}`}
                                title={feature.description} aria-pressed={enabled}
                                onClick={() => void toggle(feature.id, !enabled).then(() => {
                                    setFailed(false);
                                    onToggled();
                                }, () => setFailed(true))}>
                            <Icon size={16}/>
                            <span className="grow truncate text-left">{feature.name}</span>
                            <span className={`size-1.5 shrink-0 rounded-full ${enabled ? "bg-primary" : "bg-base-content/30"}`}/>
                        </button>
                    );
                })}
            </div>
            {failed && <p className="mt-2 text-center text-xs text-error" role="alert">저장하지 못했습니다. 팝업을 닫았다가 다시 열어 주세요.</p>}
        </div>
    );
}

export function App() {
    const [loaded, setLoaded] = useState<{ page: Page | null; backupError: string; storeFailed: boolean } | null>(null);
    const [toggled, setToggled] = useState(0);

    // 한 번에 그리기 전 읽기를 시작한다(useEffect는 한 프레임 늦다). 저장소 읽기가 실패하면 빈 목록이 저장된 목록처럼 보이므로 아예 그리지 않는다.
    useLayoutEffect(() => {
        void Promise.all([
            findPage().catch(() => null),
            // 자동 백업 실패는 백업이 성공해야 지워지므로 켜져 있을 때만 한 줄로 알린다.
            Promise.all([backupStorage.auto().getValue(), backupStorage.error().getValue()]).then(([auto, error]) => (auto ? error : "")).catch(() => ""),
            Promise.all([initBlocksStore(), initMemosStore(), initModulesStore()]).then(() => false, (e) => {
                console.error(e);
                return true;
            })
        ]).then(([page, backupError, storeFailed]) => setLoaded({page, backupError, storeFailed}));
    }, []);

    if (!loaded) return null;

    return (
        <div className="flex flex-col">
            <ExtensionPageVars/>
            <div className="flex items-center gap-3 border-b px-4 py-3">
                <img src={LOGO_URL} alt="" width={32} height={32} className="rounded-md"/>
                <div className="min-w-0 grow">
                    <div className="font-bold">DCRefresher Reborn</div>
                    <div className="text-xs text-base-content/60">v{VERSION}</div>
                </div>
                <button type="button" className="btn btn-ghost btn-sm btn-square text-base-content/60" aria-label="설정" title="설정" onClick={() => void openOptions()}>
                    <Settings size={18}/>
                </button>
            </div>

            <div className="flex flex-col gap-4 p-3">
                {loaded.storeFailed ? (
                    <p className="text-center text-xs text-error" role="alert">저장된 데이터를 읽지 못했습니다. 팝업을 닫았다가 다시 열어 주세요.</p>
                ) : (
                    <>
                        {loaded.backupError && (
                            <p className="text-center text-xs text-error">클라우드에 백업하지 못했습니다. 설정의 데이터 탭에서 확인해 주세요.</p>
                        )}
                        {loaded.page ? (
                            <PageSection {...loaded.page} toggled={toggled}/>
                        ) : (
                            <p className="text-center text-xs text-base-content/60">디시인사이드 갤러리에서 열면 이 페이지 설정이 나옵니다.</p>
                        )}
                        <ModulesSection onToggled={() => setToggled((count) => count + 1)}/>
                    </>
                )}
            </div>
        </div>
    );
}
