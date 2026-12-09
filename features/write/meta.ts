import {defineModuleMeta} from "@/core/module/define";
import {WRITE_PAGE} from "@/core/pages";

// 글쓰기의 이미지 버튼이 여는 이미지 올리기 팝업.
const UPLOAD_POPUP = /\/upload\/image/;

export default defineModuleMeta({
    id: "write",
    urls: [WRITE_PAGE, UPLOAD_POPUP],
    defaultEnable: false,

    settings: {
        // 모듈을 켜면 바로 동작하게 기본값을 켭니다. 아래 이미지 설정은 올리는 파일이 바뀌므로 직접 켜게 둡니다.
        preventExit: {type: "check", default: true},
        webpConvert: {type: "check", default: false},
        webpQuality: {type: "range", default: 80, min: 10, max: 100, step: 5, unit: "%"},
        obfuscateName: {type: "check", default: false}
    }
});
