# 56일차 — 출발지·위치 공개

- 이전: [55일차](day-55.md) / 다음: [57일차](day-57.md)
- 상태: 완료 (2026-12-07)
- 근거: [현재 코드와 Talkgo 기획 차이](../11-talkgo-expansion.md)

## 작업

- 참석자 출발역/지역·교통수단 입력과 비공개 기본값·당일 수정.
- 기존 업무용 동작·데이터 접근 범위를 확인하며 해당 기능의 서버 검증과 화면 상태를 함께 갱신한다.

## 구현 기록

- 모임 화면의 `내 출발 정보`에서 역·동네 단위의 기본 출발 지역과 이동 수단, 모임 당일 대체 값을 저장할 수 있다.
- 설정은 `meetupPrivatePreferences/{uid}`에 보관하고 `getMyMeetupOriginPreferences`·`updateMyMeetupOriginPreferences` callable에서 로그인 사용자의 UID만 사용한다. Firestore Rules 직접 접근은 차단했다.
- 임의의 정밀 주소 대신 대략적인 지역 입력을 안내하고, 당일 값은 기본값을 덮지 않고 별도 필드에 저장한다.
- `npm run typecheck` 및 `git diff --check` 통과. Emulator에서 다른 계정 접근 차단 검증은 실행하지 않았다.

## 완료 기준

- 다른 계정은 callable을 통해 이 설정을 읽을 수 없으며 Firestore 직접 접근도 차단된다.
- 장소 추천 계산에 연결하는 작업은 58일차에서 수행한다. Emulator 보안 검증은 배포 전 추가 확인이 필요하다.
