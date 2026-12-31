import {storage} from "wxt/utils/storage";

import {isBackupTarget, runBackup} from "@/core/backup";
import {normalizeBlockList} from "@/core/block-list";
import {updateDatabase} from "@/core/database";
import {IP_FORMAT} from "@/core/ipdb";
import {LIST_REPLACED_EVENT, onMessage, sendMessage} from "@/core/messaging/protocol";
import {type BackgroundModule, hasTab, runInPage, startBackgroundModules} from "@/core/module/background";
import {CONTENT_EXCLUDE_MATCHES, CONTENT_MATCHES} from "@/core/pages";
import {BLOCK_TYPES, backupStorage, blockListKey, dbMetaStorage} from "@/core/storage/items";
import {LOCK_PORT} from "@/core/storage/sync";
import {friendlyMessage} from "@/utils/error";
import {isRecord} from "@/utils/misc";

/** 모듈별 배경 코드(features/<id>/background.ts). 필요한 모듈만 이 파일을 둡니다. */
const backgroundModules = Object.values(import.meta.glob<{ default: BackgroundModule }>("../features/*/background.ts", {eager: true}))
    .map((module) => module.default);

// 브라우저 내장 URLPattern을 써 wxt MatchPattern 번들을 피합니다 - "*.dcinside.com"은 본 도메인도 맞으니 {*.}?로 선택으로 둡니다.
const toUrlPattern = (pattern: string): URLPattern => new URLPattern(pattern.replace("//*.", "//{*.}?"));
const CONTENT = CONTENT_MATCHES.map(toUrlPattern);
const EXCLUDED = CONTENT_EXCLUDE_MATCHES.map(toUrlPattern);
const hasContentScript = (url: string): boolean =>
    CONTENT.some((pattern) => pattern.test(url)) && !EXCLUDED.some((pattern) => pattern.test(url));

declare global {
    interface Window {
        /** 디시 페이지 함수: 자체 차단(block-disable)을 겁니다. */
        chk_user_block?: (id: string) => void;
        /** 디시 이용자 메모. */
        UserMemo?: { renderWriterMemoBadges?: (wrapper: null) => void };
        /** 목록 다리를 이미 걸었습니다. 파이어폭스는 업데이트하면 콘텐츠 스크립트를 다시 넣어 다시 걸어 달라고 합니다. */
        refresherListBridge?: true;
    }
}

// 페이지 컨텍스트에서 목록 교체 이벤트를 받아 디시 스크립트를 다시 겁니다 - 디시는 처음 그릴 때만 차단/메모 배지를 적용합니다.
const installListBridge = (eventName: string): void => {
    if (window.refresherListBridge) return;
    window.refresherListBridge = true;

    document.addEventListener(eventName, (ev) => {
        if (!(ev instanceof CustomEvent) || typeof ev.detail !== "string") return;
        const gallery = ev.detail;

        // 디시가 페이지를 열 때 넘긴 값을 그대로 씁니다(미니 갤에서는 목록과 글 페이지 값이 다릅니다) - 찾으면 멈춥니다.
        const loaded = Iterator.from(document.scripts).map((script) => /chk_user_block\('([^']*)'\)/.exec(script.textContent ?? "")?.[1]).find((id) => id !== undefined);
        if (typeof window.chk_user_block === "function") window.chk_user_block(loaded ?? gallery);
        // null이면 디시가 처음 그릴 때 등록한 범위(목록, 글 머리)를 다시 그립니다.
        if (typeof window.UserMemo?.renderWriterMemoBadges === "function") window.UserMemo.renderWriterMemoBadges(null);
    });
};

// id 없는 v5 항목에 id를 붙여 고정 - 안 하면 읽을 때마다 새 id가 붙어 삭제가 빗나갑니다 (preact 번들 때문에 stores/blocks는 안 씁니다).
const fillMissingBlockIds = async (): Promise<void> => {
    for (const type of BLOCK_TYPES) {
        const stored = await storage.getItem<unknown>(blockListKey(type));
        if (!Array.isArray(stored) || stored.every((entry) => !isRecord(entry) || typeof entry.id === "string")) continue;
        await storage.setItem(blockListKey(type), normalizeBlockList(stored));
    }
};

const DATABASE_UPDATE_INTERVAL = 604_800_000; // 7일
// 하루에 한 번 meta만 확인해 워커를 덜 깨웁니다.
const DATABASE_ALARM = "refresher:dbCheck";
const DATABASE_ALARM_PERIOD = 24 * 60;

// 주기 갱신을 걸고 지금 받는 함수를 돌려줍니다 - 진행 중이면 같이 기다리고 force는 새로 받아 실패를 던집니다.
const startDatabaseUpdates = (): ((force?: boolean) => Promise<void>) => {
    let updating: Promise<void> | null = null;
    const update = (force = false): Promise<void> => {
        let current = updating;
        if (!current || force) {
            const next = Promise.allSettled([current]).then(() => updateDatabase(force));
            updating = current = next;
            void Promise.allSettled([next]).then(() => {
                if (updating === next) updating = null;
            });
        }
        return force ? current : current.catch(console.error);
    };

    // 워커가 멈출 수 있어 알람으로 확인합니다 - 없을 때만 만들어 주기가 다시 세어지지 않게 합니다.
    if (import.meta.env.PROD) {
        void browser.alarms.get(DATABASE_ALARM).then((alarm) => {
            if (alarm?.periodInMinutes !== DATABASE_ALARM_PERIOD) void browser.alarms.create(DATABASE_ALARM, {delayInMinutes: 1, periodInMinutes: DATABASE_ALARM_PERIOD});
        });
    }

    browser.alarms.onAlarm.addListener((alarm) => {
        if (alarm.name !== DATABASE_ALARM) return;
        // 시계가 앞서 있을 때 저장된 lastUpdate는 미래라 차이가 음수로 남습니다. 그때도 받아 지금 시계로 다시 적습니다.
        void dbMetaStorage().getValue().then(({lastUpdate, format}) =>
            (format !== IP_FORMAT || lastUpdate > Date.now() || Date.now() - lastUpdate > DATABASE_UPDATE_INTERVAL ? update() : undefined));
    });

    return update;
};

const AUTO_BACKUP_ALARM = "refresher:autoBackup";

// 설정이 바뀌면 1분 뒤 백업 - 워커가 잠들 수 있어 setTimeout 대신 alarms로 기다립니다.
const startAutoBackup = (): void => {
    const arm = () => browser.alarms.create(AUTO_BACKUP_ALARM, {delayInMinutes: 1});
    // 백업 대상이 바뀐 횟수. 알람이 울려 백업하는 사이 또 바뀌었는지 봅니다.
    let edits = 0;

    browser.storage.local.onChanged.addListener((changes) => {
        if (!Object.keys(changes).some(isBackupTarget)) return;
        edits++;

        void backupStorage.auto().getValue().then((auto) => {
            if (!auto) return;
            void arm().catch(console.error);
            void backupStorage.pending().setValue(true);
        });
    });

    // 알람은 사라질 수 있어 시작 때 다시 겁니다 - 깰 때마다 하면 크롬은 방금 울린 알람을 또 걸어 백업이 두 번 돕니다.
    const rearm = (): void => void Promise.all([backupStorage.pending().getValue(), browser.alarms.get(AUTO_BACKUP_ALARM)])
        .then(([pending, alarm]) => (pending && !alarm ? arm() : undefined))
        .catch(console.error);
    // 파이어폭스는 배경이 다시 뜰 때 알람이 지워져 있고 상주 페이지라 이중 걸 일이 없어 뜰 때마다 다시 겁니다.
    if (import.meta.env.BROWSER === "firefox") {
        rearm();
    } else {
        browser.runtime.onStartup.addListener(rearm);
        browser.runtime.onInstalled.addListener(rearm);
    }

    browser.alarms.onAlarm.addListener((alarm) => {
        if (alarm.name !== AUTO_BACKUP_ALARM) return;
        // 끈 직후 남은 알람에 대비해 설정을 다시 보고, 대기 표시는 그사이 변경이 없을 때만 지웁니다.
        const seen = edits;
        void backupStorage.auto().getValue()
            .then(async (auto) => {
                if (auto) await runBackup("auto");
                if (edits === seen) await backupStorage.pending().setValue(false);
            })
            .catch(() => {});
    });
};

// 크롬은 서비스 워커, 파이어폭스는 이벤트 페이지 - 언제든 멈추니 리스너는 동기로 걸고 상태는 저장소에 둡니다.
export default defineBackground({type: "module", main: () => {
    // ===== 모듈의 배경 쪽 (이미지 검색 메뉴 등) =====
    // 크롬은 메뉴 같은 상태를 유지하므로 설치, 브라우저 시작, 설정 변경 때만 다시 맞춥니다.
    const applyBackgroundModules = startBackgroundModules(backgroundModules);
    // 파이어폭스는 배경이 다시 뜰 때마다(시작 포함) 맞춥니다 - onStartup도 여기서 덮으니 크롬만 겁니다.
    if (import.meta.env.BROWSER === "firefox") void applyBackgroundModules();
    else browser.runtime.onStartup.addListener(() => void applyBackgroundModules());

    // ===== Commands: 단축키 → 활성 탭에만 전송 =====
    // 단축키 기능은 '이번 페이지' 단위라 모든 탭에 보내면 탭마다 토글, 토스트, 목록 요청이 한꺼번에 일어납니다.
    browser.commands.onCommand.addListener(async (command, tab) => {
        // tabs 권한이 없어 url은 디시 탭에서만 보입니다 - 받는 쪽 없는 탭에 보내면 크롬이 "Unchecked runtime.lastError"를 남겨 먼저 거릅니다.
        if (!tab?.id || !tab.url || !hasContentScript(tab.url)) return;
        await sendMessage("refresher:executeShortcut", command, {tabId: tab.id}).catch(() => {});
    });

    // ===== 페이지(MAIN world) 다리 =====
    // 콘텐츠 스크립트가 요청하면 그 탭의 페이지(MAIN world)에서 대신 실행합니다.
    onMessage("refresher:installListBridge", async ({sender}) => {
        if (!hasTab(sender)) return;

        // 실패하면 콘텐츠 스크립트가 다음 목록 교체 때 다시 요청하도록 던집니다.
        await runInPage(sender, installListBridge, [LIST_REPLACED_EVENT]);
    });

    // ===== 목록 잠금 대행 =====
    // 디시 탭은 확장 출처의 Web Locks에 닿지 못합니다. 배경이 제 이름으로 잡고 포트가 열려 있는 동안만 쥡니다 - 탭이 닫히거나 무효화되면 포트가 끊겨 저절로 놓습니다.
    browser.runtime.onConnect.addListener((port) => {
        if (!port.name.startsWith(LOCK_PORT)) return;
        const waiting = new AbortController();
        let gone = false;
        port.onDisconnect.addListener(() => {
            gone = true;
            waiting.abort();
        });
        void navigator.locks.request(port.name.slice(LOCK_PORT.length), {signal: waiting.signal}, async () => {
            if (gone) return;
            port.postMessage("held");
            await new Promise<void>((resolve) => port.onDisconnect.addListener(() => resolve()));
        }).catch(() => port.disconnect());
    });

    // ===== IP DB =====
    const updateDatabase = startDatabaseUpdates();
    // 옵션의 "갱신". ky 오류는 메시지로 건너가면 종류(상태 코드 등)를 잃으므로 여기서 안내 문구로 바꿔 던집니다.
    onMessage("refresher:updateDatabase", () => updateDatabase(true).catch((e: unknown) => {
        console.error(e);
        throw new Error(friendlyMessage(e));
    }));

    browser.runtime.onInstalled.addListener(async () => {
        // 파이어폭스는 설치, 업데이트 때도 배경이 새로 떠 위에서 이미 맞췄습니다.
        if (import.meta.env.BROWSER !== "firefox") await applyBackgroundModules();
        await fillMissingBlockIds();

        // 개발 빌드는 DB가 없을 때만 받습니다.
        if (import.meta.env.PROD || !(await dbMetaStorage().getValue()).version) {
            await updateDatabase();
        }
    });

    // ===== 자동 백업 =====
    startAutoBackup();
}});
