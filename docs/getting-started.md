# 시작하기

## 스택

| 항목 | 사용 |
|------|------|
| 확장 프레임워크 | [WXT](https://wxt.dev) |
| UI | [Preact](https://preactjs.com) 11, [daisyUI](https://daisyui.com) 5, [Tailwind CSS](https://tailwindcss.com) v4 |
| 상태 | Zustand |
| 저장소 | WXT Storage |
| HTTP | ky |
| HTML 정화 | DOMPurify (`utils/sanitize.ts`) |
| 메시징 | @webext-core/messaging |
| 패키지 관리, 실행 | Bun 1.4 + |

## 명령

```sh
bun install            # 의존성 설치 (postinstall의 wxt prepare가 .wxt 타입을 만듭니다)
bun run dev            # Chrome 개발 모드 (dev:firefox는 Firefox)
bun run compile        # 타입 검사 (tsc --noEmit)
bun run test           # 유닛 테스트 (vitest)
bun run build          # .output/chrome-mv3 (build:firefox는 .output/firefox-mv3)
bun run zip            # 배포용 zip (zip:firefox는 Firefox zip + 소스 zip)
```

커밋 전에 `bun run compile`, `bun run test`, `bun run build`가 통과해야 합니다.

[구조](architecture.md)를 보고, 기능을 더할 거라면 [모듈](modules.md)의 [새 모듈 만들기](modules.md#새-모듈-만들기-차례대로)로 갑니다.
