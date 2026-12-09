import tailwindcss from "@tailwindcss/vite";
import {defineConfig} from "wxt";
import {ViteMinifyPlugin} from "vite-plugin-minify";

import {CONTENT_EXCLUDE_MATCHES, CONTENT_MATCHES} from "./core/pages";

export default defineConfig({
    manifestVersion: 3,
    modules: ["@wxt-dev/auto-icons"],
    vite: () => ({
        plugins: [
            // Tailwind 최적화는 대상이 고정이라 끄고 Vite 압축(lightningcss)이 cssTarget에 맞추게 합니다.
            tailwindcss({optimize: false}),
            ViteMinifyPlugin()
        ],
        build: {
            cssTarget: ["chrome140", "firefox144"],
            // 최소 버전(Chrome 140, Firefox 144)은 modulepreload를 지원해 Vite의 polyfill이 필요 없습니다.
            modulePreload: {polyfill: false}
        }
    }),
    hooks: {
        // 제네릭 타입 인자를 export로 잘못 읽어 경고만 내니 직접 import합니다 - dirs는 기본값과 합쳐지므로 비웁니다.
        "config:resolved": (wxt) => {
            if (wxt.config.imports) wxt.config.imports.dirs = [];
        },
        "vite:build:extendConfig": (_entrypoints, viteConfig) => {
            const output = viteConfig.build?.rollupOptions?.output;
            if (!output || Array.isArray(output)) return;
            if (typeof output.chunkFileNames === "string") output.chunkFileNames = output.chunkFileNames.replace("-[hash]", "");
            if (typeof output.assetFileNames === "string") output.assetFileNames = output.assetFileNames.replace("-[hash]", "");
            const {entryFileNames} = output;
            if (typeof entryFileNames === "function") output.entryFileNames = (chunk) => entryFileNames(chunk).replace("-[hash]", "");
        }
    },
    zip: {
        // 파이어폭스 심사용 소스 zip. DB 빌드 결과와 번들 분석 결과(.gitignore에 있는 것)는 소스가 아니라 뺍니다.
        excludeSources: ["db/**", "stats.html"]
    },
    dev: {
        reloadCommand: "Alt+Shift+R"
    },
    manifest: ({browser}) => {
        const firefox = browser === "firefox";
        return {
            name: "DCRefresher Reborn",
            // 코드가 쓰는 API 중 가장 늦은 것에 맞춥니다 - Chrome 140(Uint8Array toBase64), Firefox 144(getBytesInUse).
            ...(
                firefox ? {
                        browser_specific_settings: {
                            gecko: {
                                id: "dcrefresher-reborn@green1052",
                                strict_min_version: "144.0",
                                data_collection_permissions: {
                                    required: ["none"]
                                }
                            }
                        }
                    }
                    : {minimum_chrome_version: "140"}
            ),
            permissions: ["alarms", "contextMenus", "storage", "scripting", "unlimitedStorage"],
            host_permissions: ["https://*.dcinside.com/*"],
            content_scripts: [
                {
                    matches: CONTENT_MATCHES,
                    exclude_matches: CONTENT_EXCLUDE_MATCHES,
                    css: ["content-scripts/page.css"],
                    run_at: "document_start"
                }
            ],
            // 오버레이 CSS - 웹 페이지에서 접근할 수 있으니 DC 페이지에만 엽니다.
            web_accessible_resources: [{matches: CONTENT_MATCHES, resources: ["content-scripts/content.css"]}]
        };
    }
});
