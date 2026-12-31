// 기능별 오버레이 스타일 (features/<id>/overlay.css). entrypoints/content.tsx가 공용 스타일 다음에 불러옵니다.
import.meta.glob("../../features/*/overlay.css", {eager: true});
