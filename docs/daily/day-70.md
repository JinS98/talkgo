# 70일차 — 반응형·접근성·PWA

- 이전: [69일차](day-69.md) / 다음: [71일차](day-71.md)
- 상태: 부분 완료 (브라우저 에뮬레이션, 2026-12-07)
- 근거: [현재 코드와 Talkgo 기획 차이](../11-talkgo-expansion.md)

## 작업

- 모임 흐름 모바일 탭, 키보드, 스크린리더, 푸시/PWA 검증.
- 기존 업무용 동작·데이터 접근 범위를 확인하며 해당 기능의 서버 검증과 화면 상태를 함께 갱신한다.
- 설치 manifest와 앱 셸 오프라인 fallback을 제공하고, Firebase 메시징 worker는 별도 하위 scope에 둔다.
- 전역 키보드 포커스 표시와 reduced-motion 지원을 추가하고, 모바일 모임 폼·투표의 터치 영역과 입력 크기를 보정한다.
- `npm run test:responsive-pwa`로 production build를 390px·320px Chrome viewport에서 확인한다.

## 완료 기준

- 390px 화면과 주요 폼/투표 접근성 점검.
- 관련 권한·오류·재시도 경로를 검증하고 결과를 이 문서에 기록한다.

## 검증 결과

- `npm run test:responsive-pwa` 통과: production manifest, root 앱 셸 worker 등록, 390px·320px 가로 넘침, 키보드 탭 이동과 포커스 표시, reduced-motion 설정을 확인했다.
- 모임 제안·반복·외부 투표 폼의 이름 있는 fieldset/legend, dialog 제목, 모바일 최소 터치 높이, Firebase 메시징 worker의 분리된 scope를 검사했다.
- `npm run typecheck`, 변경한 TS/TSX 파일의 ESLint, `git diff --check` 통과. 전체 `npm run lint`는 기존 `UnifiedCalendarPanel.tsx`, `WorkspaceHome.tsx` 등 변경하지 않은 파일의 lint 오류 11건으로 실패했다.
- 실제 iOS/Android 기기, 스크린리더 음성 탐색, Firebase FCM 실발송·설치 후 오프라인 실행은 검증하지 않았다.
