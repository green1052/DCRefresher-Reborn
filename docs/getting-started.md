# 시작하기

## 스택

| 항목 | 사용 |
|------|------|
| 확장 프레임워크 | [WXT](https://wxt.dev). Chrome, Firefox 모두 MV3. 최소 버전(Chrome 140, Firefox 144)은 코드가 쓰는 가장 늦게 들어온 API에 맞추고, 더 새 API를 쓰면 `wxt.config.ts`에서 올립니다 |
| UI | [Preact](https://preactjs.com) 11, [daisyUI](https://daisyui.com) 5, [Tailwind CSS](https://tailwindcss.com) v4 |
| 상태 | zustand |
| 저장소 | WXT storage (`wxt/utils/storage`) |
| HTTP | ky |
| HTML 정화 | DOMPurify (`utils/sanitize.ts`) |
| 메시징 | @webext-core/messaging |
| 패키지 관리, 실행 | Bun 1.4 이상. `scripts/`는 Bun API, 빌드 모듈(`modules/`)은 Node API를 쓰는데 둘 다 Bun 위에서 돌아간다 |

## 명령

```sh
bun install            # 의존성 설치 (postinstall이 wxt prepare로 .wxt 타입을 만든다)
bun run dev            # Chrome 개발 모드 (dev:firefox는 Firefox)
bun run compile        # 타입 검사 (tsc --noEmit)
bun run test           # 단원 테스트 (vitest)
bun run build          # .output/chrome-mv3 (build:firefox는 .output/firefox-mv3)
bun run zip            # 배포용 zip (zip:firefox는 Firefox zip + 소스 zip)
```

커밋 전에 `bun run compile`, `bun run build`이 통과해야 하고 PR마다 CI(`.github/workflows/ci.yml`)가 타입 검사와 단원 테스트를 돌립니다. 번들은 `bunx wxt build --analyze`의 `stats.html`로 봅니다. 빌드는 HTML을 압축하고(vite-plugin-minify) 출력 파일 이름에 hash를 붙이지 않습니다(`wxt.config.ts`).

[구조](architecture.md)를 보고, 기능을 더할 거라면 [모듈](modules.md)의 [새 모듈 만들기](modules.md#새-모듈-만들기-차례대로)로 갑니다.
