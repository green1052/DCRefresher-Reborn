import {existsSync, readdirSync} from "node:fs";
import {resolve} from "node:path";

import {defineWxtModule} from "wxt/modules";

import type {AnyModuleLabels, AnyModuleMeta} from "../core/module/types";

/** file(index.ts, meta.ts, page.css 등)이 있는 기능 모듈 폴더 이름 (features/<폴더>), 이름순. */
const featureFolders = (root: string, file: string): string[] => {
    const dir = resolve(root, "features");
    return readdirSync(dir, {withFileTypes: true})
        .filter((entry) => entry.isDirectory() && existsSync(resolve(dir, entry.name, file)))
        .map((entry) => entry.name)
        .sort();
};

/** features/<id>/의 page.ts·page.css·meta.ts·labels.ts를 빌드에 연결합니다: 엔트리포인트, 타입, manifest commands. */
export default defineWxtModule((wxt) => {
    // features/<id>/page.ts는 모듈이 탭의 페이지(MAIN world)에 넣는 스크립트입니다. page.css처럼 glob이 모아 엔트리포인트로 등록합니다.
    wxt.hook("entrypoints:found", (_, entries) => {
        for (const folder of featureFolders(wxt.config.root, "page.ts")) {
            entries.push({inputPath: resolve(wxt.config.root, "features", folder, "page.ts"), name: `${folder}-page`, type: "unlisted-script"});
        }
    });

    wxt.hook("prepare:types", (_, entries) => {
        // features/<id>/page.css를 모은 page-styles.css (@import는 목록 파일이 필요합니다).
        const pageStyles = featureFolders(wxt.config.root, "page.css");
        entries.push({
            path: "page-styles.css",
            text: `${pageStyles.map((folder) => `@import "../features/${folder}/page.css";`).join("\n")}\n`
        });

        // 기능 모듈 타입(.wxt/types/modules.d.ts)과 id 목록(.wxt/module-ids.ts).
        const metaFolders = featureFolders(wxt.config.root, "meta.ts");
        const modules = featureFolders(wxt.config.root, "index.ts").map((folder) => `typeof import("@/features/${folder}/index").default`).join(" | ");
        const metas = metaFolders.map((folder) => `typeof import("@/features/${folder}/meta").default`).join(" | ");
        entries.push({
            path: "types/modules.d.ts",
            text: `import type {ModuleApiMap, ModuleSettingsMap} from "@/core/module/types";\n\ndeclare module "@/core/module/types" {\n` +
                `    interface ModuleApis extends ModuleApiMap<${modules}> {}\n` +
                `    interface ModuleSettings extends ModuleSettingsMap<${metas}> {}\n}\n`,
            tsReference: true
        }, {
            path: "module-ids.ts",
            text: `export default ${JSON.stringify(metaFolders)};\n`
        });
    });

    // 모듈 메타의 commands를 모아 manifest commands로 넣습니다. 설명은 labels.ts의 "모듈 이름: 명령 설명".
    wxt.hook("build:manifestGenerated", async (wxt, manifest) => {
        const folders = featureFolders(wxt.config.root, "meta.ts");
        const files = (file: string) => folders.map((folder) => resolve(wxt.config.root, "features", folder, file));

        const commands: Record<string, { description: string; suggested_key?: { default: string } }> = {};
        // 한 번에 불러옵니다. 파일마다 부르면 불러오는 환경을 그때마다 새로 만듭니다. 메타와 표시 문구는 같은 순서(폴더순)로 옵니다.
        const loaded = await wxt.builder.importEntrypoints([...files("meta.ts"), ...files("labels.ts")]);
        const metas = loaded.slice(0, folders.length) as unknown as AnyModuleMeta[];
        const labels = loaded.slice(folders.length) as unknown as AnyModuleLabels[];
        for (const [index, meta] of metas.entries()) {
            for (const [name, {key}] of Object.entries(meta.commands ?? {})) {
                if (name in commands) throw new Error(`단축키 이름이 겹칩니다: ${name} (${meta.id})`);
                const label = labels[index];
                // 없으면 브라우저 단축키 설정에 "undefined: undefined"가 보입니다.
                const description = label?.commands?.[name];
                if (label?.name === undefined || description === undefined) throw new Error(`단축키 설명이 labels.ts에 없습니다: ${name} (${meta.id})`);
                commands[name] = {description: `${label.name}: ${description}`, ...(key ? {suggested_key: {default: key}} : {})};
            }
        }
        // dev는 확장 다시 불러오기 명령(dev.reloadCommand)을 이미 넣어 두었으므로 덮지 않고 더합니다.
        if (Object.keys(commands).length === 0) return;
        manifest.commands = {...manifest.commands, ...commands};
        // 크롬은 기본 키(suggested_key)가 있는 명령이 4개를 넘으면 확장을 불러오지 않습니다. dev 다시 불러오기 명령도 한 자리를 차지합니다.
        const keyed = Object.values(manifest.commands).filter((command) => command.suggested_key).length;
        if (keyed > 4) throw new Error(`크롬은 기본 단축키를 4개까지만 받습니다 (지금 ${keyed}개)`);
    });
});
