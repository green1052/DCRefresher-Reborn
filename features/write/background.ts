import {onMessage} from "@/core/messaging/protocol";
import {defineBackgroundModule, hasTab, runFileInPage} from "@/core/module/background";

import meta from "./meta";

/** 글쓰기: 탭이 요청하면 그 페이지(MAIN world)에 올리는 이미지를 바꾸는 리스너(page.ts)를 넣습니다. */
export default defineBackgroundModule(meta, {
    listen() {
        onMessage("refresher:hookUploads", async ({sender}) => {
            if (!hasTab(sender)) return;

            // 실패를 그대로 던집니다. 콘텐츠 스크립트가 거절을 받아야 다음 설정 바뀜 때 다시 요청합니다 (page.ts와 같은 규칙).
            await runFileInPage(sender, "/write-page.js");
        });
    }
});
