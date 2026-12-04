# UI

## 오버레이와 CSS

- 콘텐츠 스크립트는 디시 CSS와 섞이지 않게 `refresher-root` shadow DOM 안에 Preact 루트(`components/overlay/ContentRoot.tsx`)를 띄웁니다. 포털은 `overlay.portal`입니다.
- 오버레이는 그릴 것이 처음 생길 때 뜨고 조건은 `needOverlayWhen(store, (state) => ...)`로 등록합니다(`components/overlay/demands.ts`). 새 UI는 자기 스토어의 조건에 상태를 더하면 됩니다.
- 디시 페이지 자체를 바꾸는 CSS는 기능 폴더의 `page.css`입니다(`modules/build.ts`가 모아 `entrypoints/page.content.css`가 주입). 여러 모듈이 같이 쓰는 가림 규칙만 `assets/styles/content.css`에 있습니다. dev 중 `page.css`를 새로 만들면 dev를 다시 띄웁니다.
- 콘텐츠 스크립트가 import한 CSS는 오버레이를 처음 띄울 때 shadow에 들어갑니다(`cssInjectionMode: "ui"`, `entrypoints/content.tsx`의 `inheritStyles` 주석 참고). 오버레이 안 CSS는 `assets/styles/overlay.css`와 기능 폴더의 `overlay.css`입니다.
- 오버레이의 Tailwind은 `overlay.css`가 `tailwind.css`를 불러 만들며 옵션, 팝업 전용 부품(`@source not` 목록)은 스캔하지 않습니다. 오버레이에서 쓰게 되면 목록에서 빼야 CSS가 붙습니다.
- 페이지, 오버레이는 다른 문서라 같은 규칙은 `assets/styles/shared.css`의 `@utility`로 맞춥니다(`@reference` + `@apply`). `:is()`로 감싸져 명시도가 달라지므로 명시도가 중요한 곳은 규칙을 나눠 씁니다.
- UI는 Tailwind 클래스로 꾸미고 CSS 파일에는 클래스를 못 다는 디시 HTML(미리보기 본문, `.refresher-html`) 규칙만 남깁니다. Tailwind은 적힌 클래스만 만들므로 이어 붙여 만들지 않습니다. 리셋이 들어가고 `.refresher-html`만 `all: revert-layer`로 되돌립니다.
- 테마는 daisyUI 내장 `light`(기본)과 `black`(다크 모드) 둘입니다. 테마를 새로 정의하지 않고 부품은 스톡 모양을 쓰되 치수·배치 유틸리티만 얹습니다.
- `utils/dom.ts`가 루트에 `data-theme`, `.dark` 클래스, `color-scheme`을 함께 답니다 - 옵션·팝업은 `followSystemAppearance`(시스템), 오버레이는 `followDcAppearance`(디시 다크모드 `#css-darkmode` 링크 감시). `dark:` 변형과 미리보기 본문 반전 규칙이 따릅니다.
- 강조색 글자는 `text-link`(`--link`, 디시 링크색)로 칠합니다. 설정값은 `<html>`의 CSS 변수로 넘깁니다(커스텀 속성은 shadow를 넘어 상속, `--refresher-preview-font-size`).

## 부품

- UI는 pure Preact 11입니다(`jsxImportSource`가 preact/jsx-runtime). 부품 라이브러리는 daisyUI 5(Tailwind 플러그인, 순수 CSS 클래스)이고 `components/ui` 폴더 없이 쓰는 자리에서 클래스(`btn`, `input`, `toggle`, `checkbox`, `radio`, `select`, `tabs`, `badge`, `kbd`, `loading`, `card`, `table`, `join`, `tooltip`+`data-tip`, `modal`/`modal-box`, `toast`, `alert`, `skeleton`, `divider`, `collapse`)로 인라인합니다. 위험 단추는 `btn-error btn-soft`, 알림은 `alert alert-soft`입니다. 색은 daisyUI 시맨틱 토큰(`base-100/200/300`, `base-content`, `primary`, `error` 등)으로만 칠합니다.
- 새 창은 연 직후 DOM에 있다고 기대하지 않습니다. 다이얼로그 첫 포커스는 `ModalDialog`의 `focusOnOpen`, 나중에 나타나는 입력칸은 `Popups.tsx`의 `focusOnMount`로 옮깁니다.
- 다이얼로그는 `components/dialogs.tsx`가 daisyUI `modal`/`modal-box`를 쓴 native `<dialog>`+`showModal`로 관리합니다(top-layer, `::backdrop`, Esc, 포커스 가두기는 브라우저 + daisyUI 담당). `close()`는 `el.close()` → `useReturnFocus` 포커스 반환 → `onClose()`를 바로 부릅니다. 닫힘 전환을 기다리면 그 사이 다시 연 창을 옛 타이머가 지울 수 있어 기다리지 않습니다. 부모가 언마운트로 창을 지울 때는 cleanup이 먼저 `close()`합니다 - 모달인 채로 지워지면 포커스 반환(`useReturnFocus`)이 막히므로 그 cleanup을 `useReturnFocus`보다 앞서 둡니다(`ImageViewer.tsx`도 같습니다). 확인 창은 `ConfirmDialog`, 스스로 닫을 때는 `actionsRef.current.close()`를 씁니다.
- native 모달의 shadow DOM 주의점: 오버레이 shadow host가 `pointer-events: none`이라 daisyUI `.modal`의 `dialog[open]` 규칙(`pointer-events: auto`)이 없으면 창 안 버튼이 죽습니다.
- Chromium 모달 Tab 순환은 창 요소의 빈 돌점에서 포커스가 shadow 밖으로 새므로 `keepTabInside`로 가장자리를 돌립니다.
- 모달이 살아 있는 동안은 창 밖 포커스 이동이 막히므로 삭제로 줄이 사라질 때는 줄 언마운트 시점에 포커스를 돌립니다(`ListTabs.tsx`의 `ListRow`).
- 한 묶음에서 Tab 정지점을 하나로 묶는 단추 무리(디시콘 패키지 줄, 글자콘 색)는 `components/roving.ts`의 `rovingKeyDown`을 묶음에 걸고 단추마다 `tabIndex={선택됨 ? 0 : -1}`을 붙입니다. 접기/펼치기는 daisyUI `collapse`+`collapse-open`(안쪽 `collapse-content p-0`)입니다.
- 버블(`components/overlay/UserBubble.tsx`)은 popover 부품 없이 `overlay.portal`에 fixed div(`data-slot=popover-content`)로 그리고 바깥 누름/Esc을 스스로 처리합니다. shadow 안 요소는 window 리스너에서 호스트로 재지정되므로 `ev.composedPath()`로 판정합니다(`utils/dom.ts`의 `eventTarget`). 슬라이더는 native `<input type="range">`(`SettingItem.tsx`).
- 툴팁은 `components/WithTooltip.tsx`(daisyUI `tooltip`+`data-tip`). 수천 줄 목록에는 브라우저 기본 `title`을, 수천 번 그리는 자리(목록 줄, 댓글, 디시콘 칸)에는 속성만 흘려보내는 얇은 `PlainButton`(`components/PlainButton.tsx`, 포커스 링 내장)을 씁니다.
- 페이지에 직접 두는 단추는 preact 없이 그립니다(`features/stealth/index.ts`). 옵션 설정 검색은 CSS Custom Highlight API(`::highlight(refresher-search)`)로 칠합니다(`<mark>` 넣지 않음).
- 단축키: `utils/dom.ts`의 `isTyping`이 모달(`overlay.portal`의 오버레이 선택자 + 열린 `<dialog>`)이 떠 있으면 막고, 미리보기 창의 Esc 전달은 `PreviewDialogRoot`가 열린 모달/버블을 보고 흘려보냅니다. 키보드로 연 요소로의 포커스 반환은 inert가 풀린 뒤 `PreviewDialogRoot`(`restoreFocus`, Frame의 `useScrollLock`이 고른 요소)가 합니다. 배경 요소를 바꾸면 선택자도 맞춥니다.

## 옵션 페이지

- `shared/widgets.tsx`: `SearchInput`, `EmptyList`. `shared/ImportDialog.tsx`: 목록 가져오기 창. 읽기만 하는 `useStorageItem`은 쓰는 `tabs/DataTab.tsx`에 있다.
- `ListTabs.tsx`: 차단 목록, 메모가 같이 쓰는 목록 탭(검색, 거르기, 더 보기, 되돌리기).
- `optionsStore.ts`: 알림은 `notify`, `notifyDone`으로. `copyText`는 `stores/ui.ts`에 있다. `SettingItem.tsx`: 설정 한 줄을 스키마 타입별로 그림. `RefresherSelect.tsx`: 값→문구 선택 상자.

## 접근성

- 마우스 없이 쓸 수 있게 포커스 관리는 지킵니다: `keepTabInside`, `useReturnFocus`, roving tabindex, `focusOnOpen`/`focusOnMount`.
- 스크린 리더용 표지(`aria-label`, `role="alert"`/`"status"`)는 두지 않습니다(디시 자체가 스크린 리더에 적대적임). 아이콘만 있는 버튼은 `title`로 마우스에 이름을 줍니다.
- 모양이 의존하는 daisyUI 상태 속성은 남깁니다: 탭 활성(`aria-selected`), 눌림(`aria-pressed`), 로딩(`aria-busy`), 댓글 접힘(`aria-expanded`).
- 움직임은 `prefers-reduced-motion: reduce`를 따릅니다(`assets/styles/pages.css` 등). 새 애니메이션도 같이 막습니다.
