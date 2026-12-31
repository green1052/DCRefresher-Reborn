import type {LabelsOf} from "@/core/module/types";

import type meta from "./meta";

export default {
    name: "스텔스 모드",
    description: "페이지에 표시되는 이미지를 숨깁니다.",
    toggles: {reveal: "이미지 잠시 보이기"},
    commands: {stealthPause: "이미지 잠시 보이기"}
} satisfies LabelsOf<typeof meta>;
