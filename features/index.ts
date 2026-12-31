import type {AnyModule, AnyModuleMeta} from "@/core/module/types";

// 콘텐츠 스크립트용 가벼운 메타 목록. 구현은 켜진 모듈만 늦게 평가합니다(IIFE 단일 파일로 묶이므로 내려받기는 항상 전체).
export const metas: AnyModuleMeta[] = Object.values(
    import.meta.glob<AnyModuleMeta>("./*/meta.ts", {eager: true, import: "default"}),
);

// glob 키 "./block/index.ts" → 모듈 id "block"
const loaders: Record<string, () => Promise<AnyModule>> = Object.fromEntries(
    Object.entries(import.meta.glob<AnyModule>("./*/index.ts", {import: "default"})).map(([path, load]) => [path.slice(2, -"/index.ts".length), load]),
);

export default loaders;
